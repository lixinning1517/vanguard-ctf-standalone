// Temporary helper for logging into polarctf.com during the authorized platform test.
// Usage:
//   node host/mock/polar-auth.mjs captcha
//   POLAR_EMAIL=... POLAR_PASS=... node host/mock/polar-auth.mjs login <captcha>
import fs from 'node:fs'
import path from 'node:path'

const base = 'https://www.polarctf.com'
const stateFile = path.join(process.env.TEMP, 'polar-auth-state.json')
const captchaFile = path.join(process.env.TEMP, 'polar-captcha.png')
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'

function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch { return { cookies: {} } }
}
function saveState(state) { fs.writeFileSync(stateFile, JSON.stringify(state, null, 2)) }
function cookieHeader(cookies) { return Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') }
function absorb(response, cookies) {
  const lines = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : []
  for (const line of lines) {
    const pair = line.split(';')[0]
    const index = pair.indexOf('=')
    if (index <= 0) continue
    const key = pair.slice(0, index).trim()
    const value = pair.slice(index + 1).trim()
    if (value) cookies[key] = value
    else delete cookies[key]
  }
}
async function request(pathname, state, options = {}) {
  const response = await fetch(base + pathname, {
    ...options,
    headers: {
      cookie: cookieHeader(state.cookies),
      'user-agent': UA,
      accept: 'application/json, text/plain, */*',
      'x-requested-with': 'XMLHttpRequest',
      referer: base + '/',
      ...(options.headers || {}),
    },
  })
  absorb(response, state.cookies)
  return response
}

const mode = process.argv[2] || 'captcha'
if (mode === 'captcha') {
  const state = { cookies: {} }
  const home = await fetch(base + '/', { headers: { 'user-agent': UA } })
  absorb(home, state.cookies)
  saveState(state)
  let response = await request('/token', state)
  const tokenJson = await response.json()
  state.token = tokenJson?.data || ''
  saveState(state)
  response = await request('/captcha?t=' + Date.now(), state)
  const buffer = Buffer.from(await response.arrayBuffer())
  fs.writeFileSync(captchaFile, buffer)
  saveState(state)
  console.log('token:', state.token ? 'yes' : 'no', '| cookies:', Object.keys(state.cookies).join(', '))
  console.log('captcha:', captchaFile, buffer.length, 'bytes', response.headers.get('content-type'))
} else if (mode === 'login') {
  const code = String(process.argv[3] || '').trim()
  const state = loadState()
  if (!state.token) throw new Error('missing nonce; run captcha first')
  const form = new URLSearchParams({
    name: process.env.POLAR_EMAIL || '',
    password: process.env.POLAR_PASS || '',
    code,
    nonce: state.token,
  })
  let response = await request('/oauth', state, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: base,
      'csrf-token': state.token,
    },
    body: form.toString(),
  })
  const text = await response.text()
  let data
  try { data = JSON.parse(text) } catch { data = { raw: text.slice(0, 300) } }
  console.log('oauth status:', response.status, '| success:', data.success, '| message:', typeof data.data === 'string' ? data.data : (data.message || ''))
  saveState(state)
  if (data.success) {
    response = await request('/token', state)
    const tj = await response.json()
    if (tj?.data) state.token = tj.data
    saveState(state)
    response = await request('/api/v1/users/me', state, { headers: { 'csrf-token': state.token } })
    const meText = await response.text()
    console.log('users/me:', response.status, meText.slice(0, 200))
    response = await request('/api/v1/challenges?money=0', state, { headers: { 'csrf-token': state.token } })
    const chText = await response.text()
    console.log('challenges:', response.status, 'len', chText.length, 'head', chText.slice(0, 250))
    if (response.ok) {
      fs.writeFileSync(path.join(process.env.TEMP, 'polar-challenges.json'), chText)
      try {
        const parsed = JSON.parse(chText)
        const list = Array.isArray(parsed.data) ? parsed.data : (parsed.data?.challenges || [])
        console.log('challenge count:', list.length)
        console.log('sample:', JSON.stringify(list.slice(0, 2)).slice(0, 400))
      } catch { /* ignore */ }
    }
  }
} else {
  console.log('usage: captcha | login <code>')
}
