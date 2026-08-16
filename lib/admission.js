// Prompt-admission override: pasted images are accepted for ALL models,
// saved to a local store, and replaced with a path hint before the host's
// modality gate can reject the turn. The active model (vision-capable or not)
// then calls the `vision` tool to analyze the image.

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
  const originalPrompt = apiProxy.sessions.prompt.bind(apiProxy.sessions)

  apiProxy.sessions.prompt = async (request) => {
    try {
      const payload = request?.payload
      const content = payload?.content
      if (!Array.isArray(content)) return originalPrompt(request)
      const imageParts = content.filter((part) => part?.type === 'image')
      if (imageParts.length === 0) return originalPrompt(request)

      const toolName = getConfig().toolName || 'vision'
      const replaced = content.map((part) => {
        if (part?.type !== 'image') return part
        const stored = savePastedImage(part)
        if (stored.ok) {
          return {
            type: 'text',
            text: `${stored.hint}\nCall the \`${toolName}\` tool with the path above to get a description of the image.`,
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
