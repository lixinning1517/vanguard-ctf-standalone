import fs from 'node:fs'
import path from 'node:path'

const state = JSON.parse(fs.readFileSync(path.join(process.env.TEMP, 'polar-auth-state.json'), 'utf8'))
const base = 'https://www.polarctf.com'
const cookie = Object.entries(state.cookies).map(([k, v]) => `${k}=${v}`).join('; ')

async function get(pathname) {
  const response = await fetch(base + pathname, {
    headers: {
      cookie,
      'csrf-token': state.token,
      'x-requested-with': 'XMLHttpRequest',
      accept: 'application/json, text/plain, */*',
      referer: base + '/',
      'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    },
  })
  return { status: response.status, type: response.headers.get('content-type'), text: await response.text() }
}

for (const id of process.argv.slice(2).length ? process.argv.slice(2) : ['107', '108']) {
  const result = await get('/api/v1/challenges/' + id)
  console.log('=== challenge', id, result.status, result.type, 'len', result.text.length)
  try {
    const data = JSON.parse(result.text)
    const d = data.data
    console.log('keys:', Object.keys(d || {}).join(', '))
    console.log('name:', d?.name, '| category:', d?.category, '| value:', d?.value, '| type:', d?.type)
    console.log('files:', JSON.stringify(d?.files || d?.attachments || []).slice(0, 500))
    console.log('connection_info:', String(d?.connection_info || '').slice(0, 120))
    console.log('description head:', String(d?.description || '').slice(0, 300).replace(/\s+/g, ' '))
    console.log('hints:', JSON.stringify(d?.hints || []).slice(0, 200))
  } catch {
    console.log('non-json head:', result.text.slice(0, 300).replace(/\s+/g, ' '))
  }
}
