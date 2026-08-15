// Minimal JSON POST helper for vision provider calls: wall-clock timeout,
// caller-abort forwarding, and provider error-body mapping.

export async function postJson({ url, headers, body, timeoutMs, signal }) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const combined = signal === undefined
    ? timeoutSignal
    : AbortSignal.any([timeoutSignal, signal])
  let response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: combined,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new Error(`vision request timed out after ${timeoutMs} ms`)
    }
    throw error
  }
  if (!response.ok) {
    const providerMessage = await readErrorMessage(response)
    const error = new Error(`vision provider error (HTTP ${response.status}): ${providerMessage}`)
    error.status = response.status
    error.providerMessage = providerMessage
    throw error
  }
  try {
    return await response.json()
  } catch {
    throw new Error('vision provider returned a non-JSON response')
  }
}

async function readErrorMessage(response) {
  const text = await response.text()
  try {
    const data = JSON.parse(text)
    const message = extractMessage(data)
    if (message.length > 0) return message
  } catch {}
  return text.length > 0 ? truncate(text) : `no error detail (HTTP ${response.status})`
}

function extractMessage(data) {
  if (typeof data !== 'object' || data === null) return ''
  const candidate = data.error ?? data.message
  if (typeof candidate === 'string') return truncate(candidate)
  if (typeof candidate === 'object' && candidate !== null) {
    if (typeof candidate.message === 'string') return truncate(candidate.message)
    if (typeof candidate.code === 'string') return truncate(candidate.code)
  }
  return ''
}

function truncate(text) {
  return text.length <= 500 ? text : `${text.slice(0, 500)}…`
}
