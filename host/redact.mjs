const SECRET_KEY = '(?:api[_-]?key|access[_-]?token|refresh[_-]?token|csrf[_-]?token|auth[_-]?token|password|passwd|pwd|cookie|set-cookie|authorization|client[_-]?secret|secret)'

/** Redact credentials before they are shown in the UI or written to logs. Agent history stays intact. */
export function redactSensitiveText(input) {
  return String(input ?? '')
    .replace(new RegExp(`((?:["']?${SECRET_KEY}["']?)\\s*[:=]\\s*["']?)([^\\s"',;}\\\\]+)`, 'gi'), '$1<redacted>')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 <redacted>')
    .replace(/(Cookie:\s*)([^\r\n]+)/gi, '$1<redacted>')
}

export function redactValue(value, depth = 0) {
  if (depth > 12) return value
  if (typeof value === 'string') return redactSensitiveText(value)
  if (Array.isArray(value)) return value.map(item => redactValue(item, depth + 1))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      // Do not expose raw credentials if a tool ever returns a parsed credential object.
      if (/^(?:cookie|password|passwd|authorization|api[_-]?key|token|secret|csrf[_-]?token)$/i.test(key)) {
        out[key] = typeof item === 'string' && item ? '<redacted>' : item
      } else {
        out[key] = redactValue(item, depth + 1)
      }
    }
    return out
  }
  return value
}
