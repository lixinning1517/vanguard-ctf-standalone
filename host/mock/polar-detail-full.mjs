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
    },
  })
  return { status: response.status, text: await response.text() }
}
for (const id of process.argv.slice(2)) {
  const result = await get('/api/v1/challenges/' + id)
  console.log('===', id, result.status)
  try {
    const payload = JSON.parse(result.text)
    const d = payload.data || {}
    console.log(JSON.stringify({
      id: d.id, name: d.name, value: d.value, type: d.type,
      connection_info: d.connection_info, state: d.state, attempts: d.attempts,
      type_data: d.type_data, view: d.view, script: d.script,
      filesCount: (d.files || []).length,
    }, null, 1).slice(0, 1600))
  } catch { console.log(result.text.slice(0, 300)) }
}
