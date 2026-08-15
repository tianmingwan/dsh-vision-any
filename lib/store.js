// Image landing store for pasted images: bytes land in the system temp dir
// under dsh-vision-any/image{N}/{hash}.{ext} and a hint text carries the
// path to the `vision` tool. MD5 dedup, stable per-image sequence numbers,
// LRU cap.

import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const TMP_DIR = join(tmpdir(), 'dsh-vision-any')

export const MEDIA_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
}

const registry = new Map() // hash -> seq
const reverseRegistry = new Map() // seq -> hash
let nextSeq = 1
const lruQueue = []
let maxImages = Number(process.env['VISION_ANY_MAX_IMAGES'] || 200)

export function setMaxImages(value) {
  if (Number.isInteger(value) && value > 0) maxImages = value
}

function hintForPath(filePath, seq) {
  return `[Image #${seq} auto-saved to ${filePath}]`
}

function touchLRU(seqDir) {
  const idx = lruQueue.indexOf(seqDir)
  if (idx !== -1) lruQueue.splice(idx, 1)
  lruQueue.push(seqDir)
  while (lruQueue.length > maxImages) {
    const oldest = lruQueue.shift()
    if (!oldest) break
    const match = oldest.match(/image(\d+)$/)
    if (match) {
      const seq = Number(match[1])
      const hash = reverseRegistry.get(seq)
      if (hash) {
        registry.delete(hash)
        reverseRegistry.delete(seq)
      }
    }
    try {
      rmSync(oldest, { recursive: true, force: true })
    } catch {}
  }
}

export function ensureTmpDir() {
  try {
    mkdirSync(TMP_DIR, { recursive: true })
  } catch {}
  sweepStale()
}

const DEFAULT_MAX_AGE_DAYS = 7

function sweepStale() {
  const maxAgeDays = Number(process.env['VISION_ANY_MAX_AGE_DAYS'] || DEFAULT_MAX_AGE_DAYS)
  if (!Number.isFinite(maxAgeDays) || maxAgeDays <= 0) return
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000
  let entries
  try {
    entries = readdirSync(TMP_DIR, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^image\d+$/.test(entry.name)) continue
    const dir = join(TMP_DIR, entry.name)
    try {
      if (statSync(dir).mtimeMs < cutoff) {
        rmSync(dir, { recursive: true, force: true })
      }
    } catch {}
  }
}

export function saveImage(data, mediaType) {
  const ext = MEDIA_EXT[mediaType]
  if (!ext || !data || data.length === 0) return null

  const hash = createHash('md5').update(data).digest('hex').slice(0, 16)

  let seq = registry.get(hash)
  if (!seq) {
    seq = nextSeq++
    registry.set(hash, seq)
    reverseRegistry.set(seq, hash)
  }

  const seqDir = join(TMP_DIR, `image${seq}`)
  const filePath = join(seqDir, `${hash}${ext}`)

  try {
    mkdirSync(seqDir, { recursive: true })
    writeFileSync(filePath, data, { flag: 'wx' })
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
  }

  touchLRU(seqDir)
  return { seq, filePath, hint: hintForPath(filePath, seq) }
}
