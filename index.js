// dsh-vision-any — paste images into ANY DeepSeek Harness model and
// analyze them with any OpenAI-compatible, Anthropic, or Gemini vision API.
//
// It combines:
//   1. prompt-admission override (pasted images become local path hints,
//      works for vision-capable and text-only models alike)
//   2. a `vision` tool that sends the images to a configurable VLM backend

import { buildBaseConfig, validateConfig, resolveProviderConfig } from './lib/config.js'
import { ensureTmpDir, setMaxImages, TMP_DIR } from './lib/store.js'
import { buildVisionTool } from './lib/tool.js'
import { installPromptAdmission } from './lib/admission.js'

export const name = 'dsh-vision-any'
export const inject = ['tools', 'systemPrompt']

export function apply(ctx, rowConfig = {}) {
  const entry = buildBaseConfig(rowConfig)
  validateConfig(entry)
  // 插件总开关: enabled=false 时不拦截图片、不注册 vision 工具
  if (entry.enabled === false) return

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
      `When a user message contains an image, dsh-vision-any saves it under ${TMP_DIR} and replaces the image with a hint like "[Image #N auto-saved to ...]".`,
      `To analyze the image, call the \`${toolName}\` tool with that exact path. Do NOT claim you can see the image directly, and do NOT claim the image failed to load.`,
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
