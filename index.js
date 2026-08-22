// dsh-vision-any — paste images into text-only DeepSeek Harness models and
// analyze them with any OpenAI-compatible, Anthropic, or Gemini vision API.
//
// It combines:
//   1. prompt-admission override (pasted images become local path hints)
//   2. a `vision` tool that sends the images to a configurable VLM backend

import { buildBaseConfig, validateConfig, resolveProviderConfig } from './lib/config.js'
import { ensureTmpDir, setMaxImages, TMP_DIR } from './lib/store.js'
import { buildVisionTool } from './lib/tool.js'
import { installPromptAdmission } from './lib/admission.js'

export const name = 'dsh-vision-any'
export const inject = ['tools', 'llm', 'systemPrompt']

export function apply(ctx, rowConfig = {}) {
  const entry = buildBaseConfig(rowConfig)
  validateConfig(entry)
  ensureTmpDir()
  setMaxImages(entry.maxImages)

  // Re-read config file / env on every call so changes apply without restart.
  const getConfig = () => resolveProviderConfig(buildBaseConfig(rowConfig))

  if (entry.systemPrompt !== false) registerSystemPrompt(ctx, getConfig)
  registerVisionTool(ctx, getConfig, entry.toolName)
  installPromptAdmission(ctx, getConfig)
}

function registerSystemPrompt(ctx, getConfig) {
  if (typeof ctx.systemPrompt?.section !== 'function') return
  const toolName = getConfig().toolName || 'vision'
  ctx.systemPrompt.section({
    name: 'dsh-vision-any:instructions',
    order: 110,
    text: [
      // Local fix 2026-08-22: neutral wording. The plugin is MODEL-AWARE
      // (admission.js): image-capable models (vision-exp) get the pasted
      // image delivered directly - official adapter handles it; only
      // text-only models (flash/pro) get the path hint + vision tool.
      // The old unconditional "text-only" wording misled vision-capable
      // models into calling the vision tool instead of seeing the image.
      'Image handling: if the active model supports images, pasted images are delivered to it directly.',
      `If the active model is text-only, the image is saved to ${TMP_DIR} and replaced with a hint like "[Image #N auto-saved to ...]"; then call the \`${toolName}\` tool with that exact path.`,
    ].join('\n'),
  })
}

function registerVisionTool(ctx, getConfig, preferred) {
  const tryRegister = (toolName) => {
    try {
      ctx.tools.register(buildVisionTool(getConfig, toolName))
      return true
    } catch (error) {
      return error
    }
  }
  const first = tryRegister(preferred || 'vision')
  if (first === true) return
  const fallback = 'dsh_vision'
  if ((preferred || 'vision') !== fallback && /already|duplicate/i.test(String(first))) {
    const second = tryRegister(fallback)
    if (second === true) {
      console.error(`[dsh-vision-any] tool name "${preferred}" is taken by the host; registered as "${fallback}" instead`)
      return
    }
  }
  console.error(`[dsh-vision-any] vision tool registration skipped: ${first}`)
}
