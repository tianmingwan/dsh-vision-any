// The `vision` tool: raw JSON-Schema definition; reads config through a
// thunk on every call so hot-reloaded config applies immediately.

import { analyzeImages } from './engine.js'
import { resolveProviderConfig } from './config.js'

const MAX_BATCH = 10

export function buildVisionTool(getConfig, toolName) {
  return {
    name: toolName,
    description: [
      'Analyze one or more images through an external vision-language model (VLM) and return a plain-text description.',
      'Use whenever the active model is text-only and cannot see an image directly: pass absolute local file paths or http(s) URLs of screenshots, photos, charts, diagrams, or document scans.',
      `MULTI-IMAGE BATCH: pass several paths in one call — they are analyzed in a single request and the result labels each description (max ${MAX_BATCH}).`,
      'Pasted images are auto-saved and their hint text carries the exact path to pass here.',
      'Backend (provider, model, base URL, API key) is configured via plugin config, VISION_ANY_* env vars, or ~/.config/dsh-vision-any/config.json.',
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: `Absolute local file paths and/or http(s) URLs of the images to analyze (${MAX_BATCH} max per call).`,
        },
        question: {
          type: 'string',
          description: 'Optional specific question about the image(s).',
        },
      },
      required: ['paths'],
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    timeoutMs: resolveProviderConfig(getConfig()).timeoutMs + 30_000,
    isConcurrencySafe: () => true,
    presentCall: (args) => {
      const paths = Array.isArray(args?.paths) ? args.paths : []
      return {
        card: 'generic',
        title: toolName,
        kind: 'read',
        rawInput: args,
        ...(paths.length > 0
          ? { locations: paths.filter((p) => typeof p === 'string' && !/^https?:\/\//i.test(p)).map((path) => ({ path })) }
          : {}),
      }
    },
    async execute(args, exec) {
      const paths = Array.isArray(args?.paths)
        ? args.paths.map((p) => String(p).trim()).filter(Boolean)
        : []
      if (paths.length === 0) {
        throw new Error('"paths" must be a non-empty array of image paths or http(s) URLs.')
      }
      if (paths.length > MAX_BATCH) {
        throw new Error(`too many images: ${paths.length} (max ${MAX_BATCH} per call).`)
      }
      const config = resolveProviderConfig(getConfig())
      return analyzeImages(config, paths, args?.question, exec?.signal)
    },
  }
}
