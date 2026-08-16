// Runtime configuration for dsh-vision-any.
// Layering (highest wins): plugin row config > VISION_ANY_* env > config file > defaults.

import z from '@deepseek-ai/schemastery'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, statSync } from 'node:fs'

const CONFIG_PATH = join(homedir(), '.config', 'dsh-vision-any', 'config.json')

const providerBlock = z.object({
  baseUrl: z.string().default(''),
  apiKey: z.string().role('secret').default(''),
  apiKeyEnv: z.string().default(''),
  model: z.string().default(''),
  maxTokens: z.number().default(4096),
})

export const Config = z.object({
  enabled: z.boolean().default(true),
  provider: z.string().default('openai'),
  toolName: z.string().default('vision'),
  baseUrl: z.string().default(''),
  model: z.string().default(''),
  apiKey: z.string().role('secret').default(''),
  apiKeyEnv: z.string().default(''),
  systemPrompt: z.boolean().default(true),
  timeoutMs: z.number().default(120_000),
  maxTokens: z.number().default(4096),
  maxImageBytes: z.number().default(25 * 1024 * 1024),
  maxImages: z.number().default(200),
  openai: providerBlock.default({}),
  anthropic: providerBlock.default({}),
  gemini: providerBlock.default({}),
})

export const PROVIDER_DEFAULTS = {
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    apiKeyEnv: 'OPENAI_API_KEY',
    model: 'gpt-4o-mini',
  },
  anthropic: {
    baseUrl: 'https://api.anthropic.com',
    apiKeyEnv: 'ANTHROPIC_API_KEY',
    model: 'claude-sonnet-4-5',
  },
  gemini: {
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    apiKeyEnv: 'GEMINI_API_KEY',
    model: 'gemini-2.0-flash',
  },
}

const NUM_FIELDS = ['timeoutMs', 'maxTokens', 'maxImageBytes', 'maxImages']
const BOOL_FIELDS = ['enabled', 'systemPrompt']

function env(name) {
  const value = process.env[name]
  return value === undefined || value === '' ? undefined : value
}

function coerce(raw, kind) {
  if (raw === undefined || raw === null) return undefined
  if (kind === 'number') {
    const n = Number(raw)
    return Number.isFinite(n) && n > 0 ? n : undefined
  }
  if (kind === 'boolean') {
    if (typeof raw === 'boolean') return raw
    if (raw === 'true' || raw === '1' || raw === 1) return true
    if (raw === 'false' || raw === '0' || raw === 0) return false
    return undefined
  }
  if (typeof raw === 'string' && raw.trim() !== '') return raw.trim()
  return undefined
}

function deepMerge(...objects) {
  const out = {}
  for (const obj of objects) {
    if (!obj || typeof obj !== 'object') continue
    for (const [key, value] of Object.entries(obj)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        out[key] = deepMerge(out[key] || {}, value)
      } else if (value !== undefined) {
        out[key] = value
      }
    }
  }
  return out
}

function readConfigFile() {
  try {
    const data = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

export function buildBaseConfig(rowConfig = {}) {
  const file = readConfigFile()
  const envBase = {}
  for (const field of Object.keys(Config.dict ?? {})) {
    const envName = `VISION_ANY_${field.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`
    const kind = NUM_FIELDS.includes(field) ? 'number' : BOOL_FIELDS.includes(field) ? 'boolean' : 'string'
    const value = coerce(env(envName), kind)
    if (value !== undefined) envBase[field] = value
  }
  // Per-provider env override knobs (only used when the matching provider block is empty).
  const merged = deepMerge({}, Config({}), file, envBase, rowConfig)
  return Config(merged)
}

export function validateConfig(config) {
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1) {
    throw new Error('dsh-vision-any: timeoutMs must be a positive integer')
  }
  if (!Number.isInteger(config.maxTokens) || config.maxTokens < 1) {
    throw new Error('dsh-vision-any: maxTokens must be a positive integer')
  }
  if (!Number.isInteger(config.maxImageBytes) || config.maxImageBytes < 1) {
    throw new Error('dsh-vision-any: maxImageBytes must be a positive integer')
  }
  if (!Number.isInteger(config.maxImages) || config.maxImages < 1) {
    throw new Error('dsh-vision-any: maxImages must be a positive integer')
  }
  if (config.toolName.trim().length === 0) {
    throw new Error('dsh-vision-any: toolName must be a non-empty string')
  }
}

export function resolveProviderConfig(config) {
  const provider = config.provider
  const defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS.openai
  const block = config[provider] || {}
  const apiKeyEnv = config.apiKeyEnv || block.apiKeyEnv || defaults.apiKeyEnv || 'VISION_ANY_API_KEY'
  const apiKey = config.apiKey || block.apiKey || env(apiKeyEnv) || env('VISION_ANY_API_KEY') || ''
  const baseUrl = config.baseUrl || block.baseUrl || defaults.baseUrl || ''
  const model = config.model || block.model || defaults.model || ''
  const maxTokens = config.maxTokens || block.maxTokens || 4096
  const ready = !!(baseUrl && model && apiKey)
  return {
    ...config,
    provider,
    apiKeyEnv,
    apiKey,
    baseUrl,
    model,
    maxTokens,
    ready,
  }
}
