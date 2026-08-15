// Prompt-admission override: pasted images are accepted for text-only
// models, saved to a local store, and replaced with a path hint before the
// host's modality gate can reject the turn.

import { saveImage, MEDIA_EXT } from './store.js'

export function installPromptAdmission(ctx, getConfig) {
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['apiProxy'], (apiCtx) => {
    ctx.effect(() => installPromptAdmissionOverride(apiCtx, getConfig))
  })
}

function installPromptAdmissionOverride(ctx, getConfig) {
  const apiProxy = ctx.get('apiProxy')
  if (apiProxy === undefined || apiProxy.sessions === undefined || typeof apiProxy.sessions.prompt !== 'function') {
    return () => {}
  }
  const agents = ctx.get('agents')
  const agentDefaultModel = ctx.get('agentDefaultModel')
  const pickedBySession = new Map()
  const originalPrompt = apiProxy.sessions.prompt.bind(apiProxy.sessions)
  const originalSelectModel = typeof apiProxy.sessions.selectModel === 'function'
    ? apiProxy.sessions.selectModel.bind(apiProxy.sessions)
    : undefined

  if (originalSelectModel !== undefined) {
    apiProxy.sessions.selectModel = async (request) => {
      const result = await originalSelectModel(request)
      if (result?.result?.ok === true) {
        const payload = request?.payload
        if (payload?.provider !== undefined && payload?.model !== undefined && payload?.sessionId !== undefined) {
          pickedBySession.set(payload.sessionId, { provider: payload.provider, model: payload.model })
        }
      }
      return result
    }
  }

  apiProxy.sessions.prompt = async (request) => {
    try {
      const payload = request?.payload
      const content = payload?.content
      if (!Array.isArray(content)) return originalPrompt(request)
      const imageParts = content.filter((part) => part?.type === 'image')
      if (imageParts.length === 0) return originalPrompt(request)

      const route = currentModelOf(agents?.get(payload.sessionId), agentDefaultModel, pickedBySession.get(payload.sessionId))
      const llm = ctx.get('llm')
      if (route === undefined || llm === undefined) return originalPrompt(request)
      let imageCapable = false
      try {
        const info = await llm.resolveModelInfo(route.provider, route.model)
        imageCapable = info?.inputModalities !== undefined && info.inputModalities.includes('image')
      } catch {
        imageCapable = false
      }
      if (imageCapable) return originalPrompt(request)

      const toolName = getConfig().toolName || 'vision'
      const replaced = content.map((part) => {
        if (part?.type !== 'image') return part
        const stored = savePastedImage(part)
        if (stored.ok) {
          return {
            type: 'text',
            text: `${stored.hint}\nThe active model is text-only and cannot view this image directly. Call the \`${toolName}\` tool with the path above to get a description.`,
          }
        }
        return {
          type: 'text',
          text: `[A pasted image could not be read by dsh-vision-any: ${stored.error}. Tell the user.]`,
        }
      })
      return originalPrompt({ ...request, payload: { ...payload, content: replaced } })
    } catch (error) {
      return {
        rpcId: request?.rpcId,
        result: {
          ok: false,
          error: { code: 'attachment-error', message: error instanceof Error ? error.message : String(error) },
        },
      }
    }
  }

  return () => {
    apiProxy.sessions.prompt = originalPrompt
    if (originalSelectModel !== undefined) {
      apiProxy.sessions.selectModel = originalSelectModel
    }
    pickedBySession.clear()
  }
}

function savePastedImage(part) {
  const mediaType = part?.mediaType
  if (typeof part?.data !== 'string' || part.data.length === 0) {
    return { ok: false, error: 'image part carries no data' }
  }
  if (!Object.prototype.hasOwnProperty.call(MEDIA_EXT, mediaType)) {
    return { ok: false, error: `unsupported pasted media type ${mediaType ?? '(none declared)'} (png/jpeg/webp/gif/bmp only)` }
  }
  const buffer = Buffer.from(part.data, 'base64')
  const saved = saveImage(buffer, mediaType)
  if (!saved) {
    return { ok: false, error: `could not store pasted image (${mediaType})` }
  }
  return { ok: true, ...saved }
}

function currentModelOf(agent, agentDefaultModel, picked) {
  if (picked !== undefined && picked.provider !== undefined && picked.model !== undefined) {
    return picked
  }
  const logged = agent?.session?.requestHeader?.()?.config
  if (logged !== undefined && logged.provider !== undefined && logged.model !== undefined) {
    return { provider: logged.provider, model: logged.model }
  }
  const options = agent?.options
  if (options !== undefined && options.provider !== undefined && options.model !== undefined) {
    return { provider: options.provider, model: options.model }
  }
  const selection = agentDefaultModel?.currentSelection?.()
  if (selection !== undefined && selection.provider !== undefined && selection.model !== undefined) {
    return { provider: selection.provider, model: selection.model }
  }
  return undefined
}
