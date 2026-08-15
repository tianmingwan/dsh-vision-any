// Vision engine: sends one or more images to an OpenAI-compatible,
// Anthropic, or Gemini vision API and returns plain text.

import { resolveImage } from './image.js'
import { postJson } from './http.js'

const MAX_BATCH = 10

function stripTrailingSlash(url) {
  return String(url).replace(/\/+$/, '')
}

function anthropicUrl(baseUrl) {
  const base = stripTrailingSlash(baseUrl)
  if (base.endsWith('/messages')) return base
  if (base.endsWith('/v1')) return `${base}/messages`
  return `${base}/v1/messages`
}

function defaultPrompt(count) {
  if (count <= 1) return 'Please describe this image in detail.'
  return `These are ${count} images. Describe each image in detail, labeling every description with its image number and file name (Image 1, Image 2, ...).`
}

async function loadImages(paths, maxBytes, timeoutMs, signal) {
  const images = []
  const errors = []
  for (const raw of paths) {
    const source = String(raw).trim()
    if (!source) continue
    const label = source.split(/[\\/]/).pop() || source
    try {
      const resolved = await resolveImage(source, { maxBytes, timeoutMs, signal })
      images.push({ ...resolved, label })
    } catch (error) {
      errors.push(`[${label}]: ${error.message}`)
    }
  }
  return { images, errors }
}

function buildOpenAIRequest(config, images, question) {
  const content = [{ type: 'text', text: question || defaultPrompt(images.length) }]
  for (const image of images) {
    content.push({
      type: 'image_url',
      image_url: { url: `data:${image.mimeType};base64,${image.base64}` },
    })
  }
  return {
    url: `${stripTrailingSlash(config.baseUrl)}/chat/completions`,
    headers: { authorization: `Bearer ${config.apiKey}` },
    body: {
      model: config.model,
      max_tokens: config.maxTokens,
      messages: [{ role: 'user', content }],
    },
  }
}

function parseOpenAIResponse(data) {
  const choices = data?.choices
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error('response contained no choices')
  }
  const content = choices[0]?.message?.content
  if (typeof content === 'string') return content || 'No description returned.'
  if (Array.isArray(content)) {
    const text = content
      .filter((part) => part?.type === 'text' || typeof part?.text === 'string')
      .map((part) => part.text)
      .join('')
    return text || 'No description returned.'
  }
  throw new Error('response contained no text content')
}

function buildAnthropicRequest(config, images, question) {
  const content = []
  for (const image of images) {
    content.push({
      type: 'image',
      source: {
        type: 'base64',
        media_type: image.mimeType,
        data: image.base64,
      },
    })
  }
  content.push({ type: 'text', text: question || defaultPrompt(images.length) })
  return {
    url: anthropicUrl(config.baseUrl),
    headers: {
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: {
      model: config.model,
      max_tokens: config.maxTokens,
      messages: [{ role: 'user', content }],
    },
  }
}

function parseAnthropicResponse(data) {
  const content = data?.content
  if (!Array.isArray(content)) {
    throw new Error('response contained no content blocks')
  }
  const text = content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')
  if (text.length === 0) {
    throw new Error('response contained no text content')
  }
  return text
}

function buildGeminiRequest(config, images, question) {
  const parts = []
  for (const image of images) {
    parts.push({
      inline_data: {
        mime_type: image.mimeType,
        data: image.base64,
      },
    })
  }
  parts.push({ text: question || defaultPrompt(images.length) })
  return {
    url: `${stripTrailingSlash(config.baseUrl)}/models/${encodeURIComponent(config.model)}:generateContent`,
    headers: { 'x-goog-api-key': config.apiKey },
    body: {
      contents: [{ role: 'user', parts }],
      generationConfig: { maxOutputTokens: config.maxTokens },
    },
  }
}

function parseGeminiResponse(data) {
  const candidates = data?.candidates
  if (!Array.isArray(candidates) || candidates.length === 0) {
    const reason = data?.promptFeedback?.blockReason
    if (typeof reason === 'string') {
      throw new Error(`request blocked by safety filters: ${reason}`)
    }
    throw new Error('response contained no candidates')
  }
  const parts = candidates[0]?.content?.parts
  if (!Array.isArray(parts)) {
    throw new Error('response candidates[0] contained no content parts')
  }
  const text = parts
    .filter((part) => typeof part.text === 'string')
    .map((part) => part.text)
    .join('')
  if (text.length === 0) {
    throw new Error('response contained no text content')
  }
  return text
}

export async function analyzeImages(config, paths, question, signal) {
  const list = Array.isArray(paths) ? paths.map((p) => String(p).trim()).filter(Boolean) : []
  if (list.length === 0) {
    throw new Error('"paths" must be a non-empty array of image paths or http(s) URLs.')
  }
  if (list.length > MAX_BATCH) {
    throw new Error(`too many images: ${list.length} (max ${MAX_BATCH} per call).`)
  }
  if (!config.ready) {
    throw new Error(
      `No vision backend configured: provider="${config.provider}", apiKey ${config.apiKey ? 'set' : 'MISSING'}, baseUrl ${config.baseUrl ? 'set' : 'MISSING'}, model ${config.model ? 'set' : 'MISSING'}.`,
    )
  }

  const { images, errors } = await loadImages(list, config.maxImageBytes, config.timeoutMs, signal)
  if (images.length === 0) {
    const reasons = errors.length > 0 ? `\n  ${errors.join('\n  ')}` : ''
    return `Error: none of the specified images could be read.${reasons}`
  }

  let result
  if (config.provider === 'anthropic') {
    result = await postJson({ ...buildAnthropicRequest(config, images, question), timeoutMs: config.timeoutMs, signal })
    result = parseAnthropicResponse(result)
  } else if (config.provider === 'gemini') {
    result = await postJson({ ...buildGeminiRequest(config, images, question), timeoutMs: config.timeoutMs, signal })
    result = parseGeminiResponse(result)
  } else {
    result = await postJson({ ...buildOpenAIRequest(config, images, question), timeoutMs: config.timeoutMs, signal })
    result = parseOpenAIResponse(result)
  }

  if (errors.length === 0) return result
  return `${result}\n\n[Could not read ${errors.length} input(s):]\n  ${errors.join('\n  ')}`
}
