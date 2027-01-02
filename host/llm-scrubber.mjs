// Shared exact-key streaming & object scrubber used by both LocalLlm and the Key Broker service.
export function createExactKeyScrubber(apiKey, replacement = '<redacted>') {
  const raw = String(apiKey ?? '')
  if (!raw) {
    return {
      scrub: value => String(value ?? ''),
      push: chunk => String(chunk ?? ''),
      flush: () => '',
    }
  }
  const escaped = JSON.stringify(raw).slice(1, -1)
  const patterns = escaped !== raw ? [escaped, raw] : [raw]

  function drainComplete(input) {
    let rest = String(input ?? '')
    let emitted = ''
    while (rest) {
      let bestIndex = -1
      let bestPattern = ''
      for (const pat of patterns) {
        const idx = rest.indexOf(pat)
        if (idx !== -1 && (bestIndex === -1 || idx < bestIndex || (idx === bestIndex && pat.length > bestPattern.length))) {
          bestIndex = idx
          bestPattern = pat
        }
      }
      if (bestIndex === -1) break
      emitted += rest.slice(0, bestIndex) + replacement
      rest = rest.slice(bestIndex + bestPattern.length)
    }
    return { emitted, rest }
  }

  function scrub(value) {
    const { emitted, rest } = drainComplete(value)
    return emitted + rest
  }

  function longestPrefixSuffix(text) {
    let keep = 0
    for (const pat of patterns) {
      const maxLen = Math.min(text.length, pat.length - 1)
      for (let len = maxLen; len > keep; len--) {
        if (pat.startsWith(text.slice(text.length - len))) {
          keep = len
          break
        }
      }
    }
    return keep
  }

  let pending = ''
  return {
    scrub,
    push(chunk) {
      const str = String(chunk ?? '')
      if (!str) return ''
      const { emitted, rest } = drainComplete(pending + str)
      const keep = longestPrefixSuffix(rest)
      if (keep === 0) {
        pending = ''
        return emitted + rest
      }
      const safe = rest.slice(0, rest.length - keep)
      pending = rest.slice(rest.length - keep)
      return emitted + safe
    },
    flush() {
      if (!pending) return ''
      const tail = pending
      pending = ''
      return scrub(tail)
    },
  }
}

export function scrubObjectStrings(value, scrubFn, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value
  if (typeof value === 'string') return scrubFn(value)
  if (Array.isArray(value)) return value.map(item => scrubObjectStrings(item, scrubFn, depth + 1))
  if (typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      out[scrubFn(key)] = scrubObjectStrings(item, scrubFn, depth + 1)
    }
    return out
  }
  return value
}
