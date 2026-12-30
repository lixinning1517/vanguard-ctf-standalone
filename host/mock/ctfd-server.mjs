// Minimal CTFd-compatible mock platform for local end-to-end testing.
// Run: node host/mock/ctfd-server.mjs [port]
import http from 'node:http'

const port = Number(process.argv[2] || process.env.MOCK_CTFD_PORT || 18080)
const TOKEN = process.env.MOCK_CTFD_TOKEN || 'mock-token'
const ORIGIN = `http://127.0.0.1:${port}`

const files = {
  'hello.txt': 'flag{mock_import_ok}\n',
  'cipher.txt': 'U0lNUExFX0NBU0VS\n',
  'notes.md': '# Mock notes\n\nThis is an attachment for the mock CTFd platform.\n',
}

const challenges = [
  {
    id: 1,
    name: 'warmup',
    category: 'Misc',
    value: 100,
    description: '附件 hello.txt 中的内容就是本题的 flag，原样提交即可。',
    attachment: 'hello.txt',
  },
  {
    id: 2,
    name: 'simple-math',
    category: 'Misc',
    value: 150,
    description: '计算 2+3 的结果，按 flag{结果} 的格式提交。',
    attachment: null,
  },
  {
    id: 3,
    name: 'base64-basic',
    category: 'Crypto',
    value: 200,
    description: '附件 cipher.txt 是 Base64 编码的明文，解码后得到 flag{...}。',
    attachment: 'cipher.txt',
  },
  {
    id: 4,
    name: 'web-warmup',
    category: 'Web',
    value: 250,
    description: '本题为远程题，靶机地址在平台给出：http://127.0.0.1:' + port + '/target/ 。访问后按提示提交 flag。',
    attachment: null,
    remote: true,
  },
]

const solved = new Set()

function json(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

function authorized(req) {
  return String(req.headers.authorization || '') === `Token ${TOKEN}`
}

function challengeSummary(c) {
  return {
    id: c.id,
    name: c.name,
    category: c.category,
    value: c.value,
    type: 'standard',
    solved_by_me: solved.has(c.id),
  }
}

function challengeDetail(c) {
  const detail = {
    id: c.id,
    name: c.name,
    category: c.category,
    value: c.value,
    type: 'standard',
    description: c.description,
    max_attempts: 0,
    solved_by_me: solved.has(c.id),
    files: c.attachment
      ? [{ id: c.id, filename: c.attachment, url: `${ORIGIN}/files/${c.id}/${c.attachment}` }]
      : [],
    tags: [],
    hints: [],
    connection_info: c.remote ? `http://127.0.0.1:${port}/target/` : null,
  }
  return detail
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', ORIGIN)
  const pathname = url.pathname
  try {
    if (req.method === 'GET' && pathname === '/') {
      const html = `<!doctype html><html><head><title>Mock CTFd</title><link rel="stylesheet" href="/themes/core/static/css/main.css"></head><body><div id="app"><h1>Mock CTFd</h1><p>CTFd mock for local import tests. csrfNonce placeholder.</p></div></body></html>`
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      res.end(html)
      return
    }
    if (req.method === 'GET' && pathname === '/api/v1/challenges') {
      if (!authorized(req)) {
        json(res, 403, { success: false, message: 'You must be authenticated to access this resource' })
        return
      }
      json(res, 200, { success: true, data: challenges.map(challengeSummary) })
      return
    }
    const detailMatch = /^\/api\/v1\/challenges\/(\d+)$/.exec(pathname)
    if (req.method === 'GET' && detailMatch) {
      if (!authorized(req)) {
        json(res, 403, { success: false, message: 'You must be authenticated to access this resource' })
        return
      }
      const challenge = challenges.find(c => c.id === Number(detailMatch[1]))
      if (!challenge) { json(res, 404, { success: false, message: 'Not found' }); return }
      json(res, 200, { success: true, data: challengeDetail(challenge) })
      return
    }
    if (req.method === 'POST' && pathname === '/api/v1/challenges/attempt') {
      if (!authorized(req)) {
        json(res, 403, { success: false, message: 'You must be authenticated to access this resource' })
        return
      }
      let raw = ''
      for await (const part of req) raw += part
      let body = {}
      try { body = JSON.parse(raw || '{}') } catch { /* ignore */ }
      const id = Number(body.challenge_id)
      const flag = String(body.submission ?? '')
      const expected = id === 1 ? 'flag{mock_import_ok}' : id === 2 ? 'flag{5}' : id === 3 ? 'flag{SIMPLE_CASER}' : id === 4 ? 'flag{mock_web}' : ''
      if (solved.has(id)) {
        json(res, 200, { success: true, data: { status: 'already_solved', message: 'You have already solved this challenge' } })
        return
      }
      if (expected && flag === expected) {
        solved.add(id)
        json(res, 200, { success: true, data: { status: 'correct', message: 'Correct!' } })
        return
      }
      json(res, 200, { success: true, data: { status: 'incorrect', message: 'Incorrect' } })
      return
    }
    if (req.method === 'GET' && pathname === '/api/v1/users/me') {
      if (!authorized(req)) {
        json(res, 403, { success: false, message: 'You must be authenticated to access this resource' })
        return
      }
      json(res, 200, { success: true, data: { id: 1, name: 'mock-player', email: 'mock@example.invalid' } })
      return
    }
    if (req.method === 'GET' && pathname.startsWith('/files/')) {
      const filename = decodeURIComponent(pathname.split('/').pop() || '')
      if (!Object.prototype.hasOwnProperty.call(files, filename)) { res.writeHead(404); res.end('Not found'); return }
      const content = files[filename]
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${filename}"`,
        'content-length': Buffer.byteLength(content),
      })
      res.end(content)
      return
    }
    if (req.method === 'GET' && pathname === '/target/') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Mock target is up.\n')
      return
    }
    json(res, 404, { success: false, message: 'Not found' })
  } catch (error) {
    json(res, 500, { success: false, message: error?.message ?? String(error) })
  }
})

server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-ctfd] listening on ${ORIGIN} (token: ${TOKEN})`)
  console.log('[mock-ctfd] challenges: warmup(1), simple-math(2), base64-basic(3), web-warmup(4)')
})
