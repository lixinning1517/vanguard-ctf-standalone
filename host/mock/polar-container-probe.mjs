import fs from 'node:fs'
import path from 'node:path'
const state = JSON.parse(fs.readFileSync(path.join(process.env.TEMP, 'polar-auth-state.json'), 'utf8'))
const base = 'https://www.polarctf.com'
const cookie = Object.entries(state.cookies).map(([k, v]) => `${k}=${v}`).join('; ')
const mode = process.argv[2] || 'get'
const id = process.argv[3] || '257'
const url = base + '/api/v1/plugins/ctfd-whale/container?challenge_id=' + encodeURIComponent(id)
const response = await fetch(url, {
  method: mode === 'create' ? 'POST' : mode === 'delete' ? 'DELETE' : 'GET',
  headers: {
    cookie,
    'csrf-token': state.token,
    'x-requested-with': 'XMLHttpRequest',
    accept: 'application/json',
    'content-type': 'application/json',
    referer: base + '/',
  },
  body: mode === 'create' ? '{}' : undefined,
})
console.log('status:', response.status, response.headers.get('content-type'))
console.log((await response.text()).slice(0, 1500))
