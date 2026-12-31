import { randomBytes, timingSafeEqual } from 'node:crypto'

export function createHttpSecurity() {
  const token = randomBytes(32).toString('hex')
  const expected = Buffer.from(token)
  function check(req, url) {
    const host = '127.0.0.1:' + req.socket.localPort
    const origin = 'http://' + host
    const headers = req.headers
    if (headers.host !== host || !req.url.startsWith('/') || req.url.startsWith('//')) return 403
    // Only UI assets are public. This also covers plugin routes and both SSE streams.
    if (req.method === 'GET' && (['/', '/legacy', '/legacy/', '/favicon.ico'].includes(url.pathname)
      || url.pathname.startsWith('/ui/'))) return 0
    if (headers.origin !== undefined && headers.origin !== origin) return 403
    if (headers['sec-fetch-site'] !== undefined && headers['sec-fetch-site'] !== 'same-origin') return 403
    if (headers.referer !== undefined) {
      try { if (new URL(headers.referer).origin !== origin) return 403 } catch { return 403 }
    }
    const actual = Buffer.from(headers['x-vanguard-token'] || '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return 401
    if (req.method !== 'GET' && req.method !== 'POST') return 405
    if (req.method === 'POST' && headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return 415
    return 0
  }
  return { token, check }
}
