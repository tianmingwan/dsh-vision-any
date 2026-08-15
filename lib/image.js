// Resolve image references (local path, http(s) URL, or data URI) into the
// base64 payload and media type a vision provider accepts.

import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

const MIME_BY_EXTENSION = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
}

const SUPPORTED_EXTENSIONS = Object.keys(MIME_BY_EXTENSION).join(', ')
const DATA_URI_RE = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i

export function mimeTypeForExtension(filePath) {
  return MIME_BY_EXTENSION[path.extname(filePath).toLowerCase()]
}

export async function resolveImage(source, { maxBytes, timeoutMs, signal }) {
  const trimmed = String(source).trim()
  if (trimmed.startsWith('data:')) return resolveDataUri(trimmed, maxBytes)
  if (/^https?:\/\//i.test(trimmed)) return resolveUrl(trimmed, { maxBytes, timeoutMs, signal })
  return resolveFilePath(trimmed, maxBytes)
}

function resolveDataUri(uri, maxBytes) {
  const match = DATA_URI_RE.exec(uri)
  if (match === null) {
    throw new Error('invalid data URI: expected data:<media-type>;base64,<payload>')
  }
  const mimeType = match[1].toLowerCase()
  if (!mimeType.startsWith('image/')) {
    throw new Error(`unsupported data-URI media type "${mimeType}"; expected an image/* type`)
  }
  const base64 = match[2].replace(/\s+/g, '')
  const byteLength = Buffer.from(base64, 'base64').byteLength
  assertWithinBudget(byteLength, maxBytes, 'data URI image')
  return { mimeType, base64, byteLength, sourceKind: 'data-uri' }
}

async function resolveFilePath(filePath, maxBytes) {
  const absolute = path.resolve(filePath)
  let info
  try {
    info = await stat(absolute)
  } catch {
    throw new Error(`image file not found: ${absolute}`)
  }
  if (!info.isFile()) throw new Error(`image path is not a file: ${absolute}`)
  const mimeType = mimeTypeForExtension(absolute)
  if (mimeType === undefined) {
    throw new Error(`unsupported image extension in "${absolute}"; supported: ${SUPPORTED_EXTENSIONS}`)
  }
  assertWithinBudget(info.size, maxBytes, `image file "${absolute}"`)
  const bytes = await readFile(absolute)
  return {
    mimeType,
    base64: bytes.toString('base64'),
    byteLength: bytes.byteLength,
    sourceKind: 'path',
  }
}

async function resolveUrl(url, { maxBytes, timeoutMs, signal }) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combined = signal === undefined ? timeoutSignal : AbortSignal.any([timeoutSignal, signal])
  let response
  try {
    response = await fetch(url, { redirect: 'follow', signal: combined })
  } catch (error) {
    if (signal?.aborted) throw error
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error(`image download timed out after ${timeoutMs} ms: ${url}`)
    }
    throw new Error(`failed to download image URL: ${url}`, { cause: error })
  }
  if (!response.ok) {
    throw new Error(`failed to download image URL (HTTP ${response.status}): ${url}`)
  }
  const declaredLength = response.headers.get('content-length')
  if (declaredLength !== null) {
    const length = Number(declaredLength)
    if (Number.isFinite(length)) assertWithinBudget(length, maxBytes, `image URL "${url}"`)
  }
  const mimeType = pickMime(response.headers.get('content-type'), url)
  const bytes = new Uint8Array(await response.arrayBuffer())
  assertWithinBudget(bytes.byteLength, maxBytes, `image URL "${url}"`)
  return {
    mimeType,
    base64: Buffer.from(bytes).toString('base64'),
    byteLength: bytes.byteLength,
    sourceKind: 'url',
  }
}

function pickMime(contentType, url) {
  if (contentType !== null) {
    const first = contentType.split(';')[0]
    if (first !== undefined) {
      const mime = first.trim().toLowerCase()
      if (mime.startsWith('image/')) return mime
    }
  }
  const byExtension = mimeTypeForExtension(url)
  if (byExtension !== undefined) return byExtension
  throw new Error(
    `could not determine the image type of "${url}": non-image content-type and unsupported extension; supported: ${SUPPORTED_EXTENSIONS}`,
  )
}

function assertWithinBudget(byteLength, maxBytes, subject) {
  if (byteLength > maxBytes) {
    throw new Error(`${subject} is ${byteLength} bytes, exceeding the ${maxBytes}-byte limit`)
  }
}
