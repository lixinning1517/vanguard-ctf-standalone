// Standalone workbench for vanguard-ctf.
// The grid dashboard is custom; the original dsh-ctf client.js is still loaded so every
// existing dialog (settings, vault, models, compute, ...) stays reachable from the drawer.
(function () {
  const h = React.createElement
  const { useState, useEffect, useRef } = React
  const rootEl = document.getElementById('root')

  const API = '/ctf-plugin/api'

  function showFatal(error) {
    rootEl.innerHTML = ''
    const box = document.createElement('div')
    box.style.cssText = 'padding:24px;color:#ff8f8f;white-space:pre-wrap;font-size:12px'
    box.textContent = '工作台加载失败：' + (error && error.stack ? error.stack : String(error))
    rootEl.appendChild(box)
    console.error('[standalone]', error)
  }

  async function call(path, payload, method) {
    const opts = { method: method || (payload !== undefined ? 'POST' : 'GET'), headers: {} }
    if (payload !== undefined) {
      opts.headers['content-type'] = 'application/json'
      opts.body = JSON.stringify(payload)
    }
    const res = await window.vanguardHttp.request(API + path, opts)
    let data
    try { data = await res.json() } catch { throw new Error('服务器返回非 JSON（HTTP ' + res.status + '）') }
    if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status))
    return data
  }

  async function hostCall(path, payload) {
    const opts = { method: payload !== undefined ? 'POST' : 'GET', headers: {} }
    if (payload !== undefined) {
      opts.headers['content-type'] = 'application/json'
      opts.body = JSON.stringify(payload)
    }
    const res = await window.vanguardHttp.request(path, opts)
    let data
    try { data = await res.json() } catch { throw new Error('HTTP ' + res.status) }
    if (!res.ok || data.ok === false) throw new Error(data.error || ('HTTP ' + res.status))
    return data
  }

  const STATUS_LABEL = {
    solved: '已完成',
    candidate: '待验证',
    solving: '解题中',
    queued: '排队中',
    creating: '创建中',
    staged: '待开始',
    paused: '已暂停',
    waiting_remote: '等待远程',
    error: '失败',
  }
  function statusLabel(c) {
    if (c.status === 'solving' && !c.solverRunning) return '待继续'
    return STATUS_LABEL[c.status] || c.status || '未知'
  }
  function statusClass(c) {
    if (c.status === 'solving' && !c.solverRunning) return 'staged'
    return c.status || ''
  }
  function flagText(c) {
    if (c.status === 'solved') return c.finalFlag || c.candidateFlag || ''
    return c.candidateFlag || ''
  }
  function fmtDuration(ms) {
    if (!isFinite(ms) || ms < 0) return ''
    const total = Math.floor(ms / 1000)
    const hh = Math.floor(total / 3600)
    const mm = Math.floor((total % 3600) / 60)
    const ss = total % 60
    return [hh, mm, ss].map(v => String(v).padStart(2, '0')).join(':')
  }
  function elapsedText(c) {
    const created = Date.parse(c.createdAt || '')
    if (!isFinite(created)) return ''
    if (c.status === 'solved' && c.solvedAt) {
      const ended = Date.parse(c.solvedAt)
      if (isFinite(ended)) return fmtDuration(ended - created)
      return ''
    }
    if (c.status === 'solving' && c.solverRunning) return fmtDuration(Date.now() - created)
    return ''
  }

  // ---------------------------------------------------------------- init panel
  function InitScreen({ onDone }) {
    const [dir, setDir] = useState('')
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    async function submit(event) {
      event.preventDefault()
      if (!dir.trim() || busy) return
      setBusy(true); setErr('')
      try {
        await call('/init', { root: dir.trim() })
        await onDone()
      } catch (error) {
        setErr(error.message)
      } finally {
        setBusy(false)
      }
    }
    return h('div', { className: 'init-wrap' },
      h('form', { className: 'init-box', onSubmit: submit },
        h('h2', null, '初始化比赛工作区'),
        h('p', null, '填写一个用于存放比赛资料的根目录（建议空目录或专用目录）。程序会在其中创建 CTF/ 等目录，之后导入的题目和附件都放在这里。'),
        h('label', { className: 'field' },
          h('span', null, '比赛根目录（绝对路径）'),
          h('input', { value: dir, onChange: e => setDir(e.target.value), placeholder: '例如 D:\\ctf\\2026', required: true, autoFocus: true }),
        ),
        err ? h('div', { className: 'errline' }, err) : null,
        h('div', { className: 'modal-actions' },
          h('button', { type: 'submit', className: 'btn btn-primary', disabled: busy }, busy ? '初始化中…' : '初始化'),
        ),
      ),
    )
  }

  // ------------------------------------------------------------- import platform
  function ImportModal({ onClose, refresh }) {
    const [form, setForm] = useState({
      url: '', authType: 'token', account: '', token: '', cookie: '', password: '',
      autoStartSolvers: true, csrfToken: '', polarIds: '', polarLimit: '3',
    })
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const set = key => e => setForm(f => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
    const url = form.url.trim()
    const isPolar = /^https?:\/\/([^/]+\.)?polarctf\.com(\/|$)/i.test(url)
    async function submit(event) {
      event.preventDefault()
      if (busy) return
      setBusy(true); setErr('')
      try {
        if (isPolar) {
          const ids = String(form.polarIds || '').split(/[^0-9]+/).map(value => Number(value)).filter(Number.isFinite)
          const result = await hostCall('/host/import/polar', {
            url,
            cookie: form.cookie,
            csrfToken: form.csrfToken,
            ids,
            limit: Math.max(1, Math.min(50, Number(form.polarLimit) || 3)),
            autoStartSolvers: form.autoStartSolvers,
          })
          await refresh()
          if (result.failed && result.failed.length) {
            setErr('部分题目失败：' + result.failed.map(item => item.platformId + ': ' + item.error).join('；').slice(0, 600))
            return
          }
        } else {
          await call('/challenge/import/start', {
            url,
            authType: form.authType,
            account: form.account.trim(),
            password: form.password,
            token: form.token,
            cookie: form.cookie,
            saveToVault: false,
            autoDownloadAttachments: true,
            autoStartSolvers: form.autoStartSolvers,
            autoSubmit: false,
            autoManageContainers: false,
            contestFlagFormat: '',
            maxConcurrentAgents: 0,
          })
        }
        await refresh()
        onClose()
      } catch (error) {
        setErr(error.message)
      } finally {
        setBusy(false)
      }
    }
    const needPassword = form.authType === 'password' || form.authType === 'password_and_token'
    const needToken = form.authType === 'token' || form.authType === 'password_and_token'
    const needCookie = form.authType === 'cookie'
    return h('div', { className: 'modal-backdrop', onMouseDown: e => { if (e.target === e.currentTarget && !busy) onClose() } },
      h('form', { className: 'modal', onSubmit: submit },
        h('h3', null, '接入平台并自动拉题'),
        h('p', { className: 'empty' }, '凭据只保存在本机；解题完成后只在本地显示 Flag，不向平台提交。'),
        h('label', { className: 'field' }, h('span', null, '平台地址'), h('input', { value: form.url, onChange: set('url'), placeholder: 'https://ctf.example.com', required: true, autoFocus: true })),
        isPolar
          ? h(React.Fragment, null,
              h('p', { className: 'empty' }, 'PolarCTF 直连导入：先在浏览器登录平台，复制 Cookie；再访问 /token 并把返回的 data 作为 CSRF Token 填入。'),
              h('label', { className: 'field' }, h('span', null, 'Cookie'), h('input', { value: form.cookie, onChange: set('cookie'), required: true, placeholder: 'session=...; nonce=...' })),
              h('label', { className: 'field' }, h('span', null, 'CSRF Token（/token 返回的 data）'), h('input', { value: form.csrfToken, onChange: set('csrfToken'), required: true })),
              h('div', { className: 'row' },
                h('label', { className: 'field' }, h('span', null, '题目 ID（逗号分隔，留空按顺序取）'), h('input', { value: form.polarIds, onChange: set('polarIds'), placeholder: '例如 107,108' })),
                h('label', { className: 'field' }, h('span', null, '数量上限（未填 ID 时生效）'), h('input', { value: form.polarLimit, onChange: set('polarLimit') })),
              ),
            )
          : h(React.Fragment, null,
              h('div', { className: 'row' },
                h('label', { className: 'field' }, h('span', null, '认证方式'),
                  h('select', { value: form.authType, onChange: set('authType') },
                    h('option', { value: 'token' }, 'API Token'),
                    h('option', { value: 'cookie' }, 'Session Cookie'),
                    h('option', { value: 'password' }, '账号 + 密码'),
                    h('option', { value: 'password_and_token' }, '账号 + 密码 + Token'),
                  ),
                ),
                h('label', { className: 'field' }, h('span', null, needPassword ? '账号' : '账号（可选备注）'), h('input', { value: form.account, onChange: set('account') })),
              ),
              needPassword ? h('label', { className: 'field' }, h('span', null, '密码'), h('input', { type: 'password', value: form.password, onChange: set('password') })) : null,
              needToken ? h('label', { className: 'field' }, h('span', null, 'API Token'), h('input', { type: 'password', value: form.token, onChange: set('token'), required: true })) : null,
              needCookie ? h('label', { className: 'field' }, h('span', null, 'Session Cookie'), h('input', { type: 'password', value: form.cookie, onChange: set('cookie'), required: true })) : null,
            ),
        h('label', { className: 'check' },
          h('input', { type: 'checkbox', checked: form.autoStartSolvers, onChange: set('autoStartSolvers') }),
          h('span', null, '拉题完成后自动开始解题'),
        ),
        err ? h('div', { className: 'errline' }, err) : null,
        h('div', { className: 'modal-actions' },
          h('button', { type: 'button', className: 'btn', onClick: onClose, disabled: busy }, '取消'),
          h('button', { type: 'submit', className: 'btn btn-primary', disabled: busy }, busy ? '启动中…' : '开始拉题'),
        ),
      ),
    )
  }

  // ----------------------------------------------------------------- chat drawer
  function ChatDrawer({ challenge, onClose }) {
    const sessionId = challenge.solverSessionId
    const [data, setData] = useState(null)
    const [err, setErr] = useState('')
    const [text, setText] = useState('')
    const [sending, setSending] = useState(false)
    const bodyRef = useRef(null)
    useEffect(() => {
      let alive = true
      async function load() {
        try {
          const snapshot = await hostCall('/host/session?id=' + encodeURIComponent(sessionId))
          if (!alive) return
          setData(snapshot)
          setErr('')
        } catch (error) {
          if (alive) setErr(error.message)
        }
      }
      load()
      const timer = setInterval(load, 2000)
      return () => { alive = false; clearInterval(timer) }
    }, [sessionId])
    useEffect(() => {
      const el = bodyRef.current
      if (el) el.scrollTop = el.scrollHeight
    }, [data])
    async function send() {
      const value = text.trim()
      if (!value || sending) return
      setSending(true); setErr('')
      try {
        if (challenge.status === 'waiting_remote') {
          await call('/challenge/remote', { challengeId: challenge.id, text: value })
        } else {
          await hostCall('/host/session/send', { sessionId, text: value })
        }
        setText('')
        const snapshot = await hostCall('/host/session?id=' + encodeURIComponent(sessionId))
        setData(snapshot)
      } catch (error) {
        setErr(error.message)
      } finally {
        setSending(false)
      }
    }
    const messages = ((data && data.messages) || []).filter(m => ['user', 'assistant', 'tool'].includes(m.role))
    return h('div', { className: 'drawer' },
      h('div', { className: 'drawer-head' },
        h('div', { className: 'drawer-title' }, '对话 · ' + (challenge.title || '')),
        h('button', { className: 'btn btn-sm', onClick: onClose }, '关闭'),
      ),
      h('div', { className: 'drawer-body', ref: bodyRef },
        err ? h('div', { className: 'errline' }, err) : null,
        messages.length === 0 ? h('div', { className: 'empty' }, err ? '' : '还没有对话记录。') : messages.map((m, index) => {
          const roleLabel = m.role === 'user' ? '我' : m.role === 'assistant' ? 'AI' : '工具结果'
          const toolCalls = Array.isArray(m.tool_calls) && m.tool_calls.length
            ? m.tool_calls.map(tc => '调用工具：' + tc.name).join('\n')
            : ''
          const content = String(m.content || '') + (toolCalls ? '\n' + toolCalls : '')
          return h('div', { key: index, className: 'msg ' + m.role },
            h('div', { className: 'msg-role' }, roleLabel),
            h('div', { className: 'msg-content' }, content.slice(0, 4000)),
          )
        }),
      ),
      h('div', { className: 'composer' },
        h('textarea', {
          value: text,
          onChange: e => setText(e.target.value),
          placeholder: challenge.status === 'waiting_remote'
            ? '输入远程靶机地址或环境说明，发送后它会继续解题…'
            : '给这个解题会话发消息…（Ctrl+Enter 发送）',
          onKeyDown: e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send() } },
        }),
        h('button', { className: 'btn btn-primary', disabled: sending || !text.trim(), onClick: send }, sending ? '发送中…' : '发送'),
      ),
    )
  }

  // ------------------------------------------------------------------- WP modal
  function WpModal({ challenge, onClose }) {
    const [data, setData] = useState(null)
    const [err, setErr] = useState('')
    useEffect(() => {
      hostCall('/host/challenge/wp?id=' + encodeURIComponent(challenge.id)).then(setData).catch(error => setErr(error.message))
    }, [challenge.id])
    return h('div', { className: 'modal-backdrop', onMouseDown: e => { if (e.target === e.currentTarget) onClose() } },
      h('div', { className: 'modal' },
        h('h3', null, 'WP · ' + (challenge.title || '')),
        err ? h('div', { className: 'errline' }, err) : null,
        data && data.flag ? h('div', { className: 'flag', style: { marginBottom: '10px' } }, data.flag) : null,
        h('div', { className: 'msg-role', style: { marginBottom: '4px' } }, '题解（wp.md）'),
        h('div', { className: 'pre' }, data ? (data.hasWp ? data.wp : '还没有生成 wp.md。解题会话结束后会自动补写。') : '加载中…'),
        h('div', { className: 'msg-role', style: { margin: '12px 0 4px' } }, '题目描述'),
        h('div', { className: 'pre' }, data ? (data.description || '（无）') : '加载中…'),
        h('div', { className: 'modal-actions' },
          h('button', { className: 'btn', onClick: onClose }, '关闭'),
        ),
      ),
    )
  }

  // ------------------------------------------------- local attachment challenges
  const CATEGORY_OPTIONS = ['Misc', 'Crypto', 'Web', 'Pwn', 'Reverse', 'Forensics', 'Mobile', 'AI', 'OSINT', 'Hardware', 'Cloud', 'AWDP']

  function readFileBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = String(reader.result || '')
        const comma = result.indexOf(',')
        resolve(comma >= 0 ? result.slice(comma + 1) : result)
      }
      reader.onerror = () => reject(reader.error || new Error('读取文件失败'))
      reader.readAsDataURL(file)
    })
  }

  function NewChallengeModal({ onClose, refresh }) {
    const [form, setForm] = useState({ title: '', category: 'Misc', description: '', customNotes: '', remoteText: '', autoStart: true })
    const [files, setFiles] = useState([])
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const set = key => e => setForm(prev => ({ ...prev, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))

    async function submit(event) {
      event.preventDefault()
      if (busy) return
      setBusy(true); setErr('')
      try {
        const attachments = []
        for (const file of files) attachments.push({ name: file.name, dataBase64: await readFileBase64(file) })
        let title = form.title.trim()
        if (!title) title = files[0] ? files[0].name.replace(/\.[^.]+$/, '') : '未命名题目'
        await hostCall('/host/challenge/create', {
          title,
          category: form.category,
          description: form.description.trim(),
          customNotes: form.customNotes.trim(),
          remoteText: form.remoteText.trim(),
          attachments,
          startImmediately: form.autoStart,
        })
        await refresh()
        onClose()
      } catch (error) {
        setErr(error.message)
      } finally {
        setBusy(false)
      }
    }

    return h('div', { className: 'modal-backdrop', onMouseDown: e => { if (e.target === e.currentTarget && !busy) onClose() } },
      h('form', { className: 'modal', onSubmit: submit },
        h('h3', null, '导入附件并创建题目'),
        h('p', { className: 'empty' }, '会自动创建题目独立工作区：CTF/<方向>/<标题>/（含 附件/、分析/、解题脚本/、题目描述.md）。每道题启动后有独立解题会话。'),
        h('label', { className: 'field' }, h('span', null, '标题'), h('input', { value: form.title, onChange: set('title'), placeholder: '留空则使用第一个附件名', autoFocus: true })),
        h('label', { className: 'field' }, h('span', null, '方向'),
          h('select', { value: form.category, onChange: set('category') },
            ...CATEGORY_OPTIONS.map(item => h('option', { key: item, value: item }, item)),
          ),
        ),
        h('label', { className: 'field' }, h('span', null, '题干（可选，可稍后补充）'), h('textarea', { value: form.description, onChange: set('description'), placeholder: '题目描述、已知条件、目标…' })),
        h('label', { className: 'field' }, h('span', null, '附件（可多选）'), h('input', { type: 'file', multiple: true, onChange: e => setFiles([...e.target.files]) })),
        files.length ? h('div', { className: 'empty', style: { marginBottom: '10px' } }, '将导入 ' + files.length + ' 个文件：' + files.map(file => file.name + ' (' + file.size + 'B)').join('、').slice(0, 600)) : null,
        h('label', { className: 'field' }, h('span', null, '远程环境 / 容器地址（可选，可稍后补充）'), h('input', { value: form.remoteText, onChange: set('remoteText'), placeholder: '例如 http://host:port 或 nc host port' })),
        h('label', { className: 'field' }, h('span', null, '人工补充提示（可选）'), h('input', { value: form.customNotes, onChange: set('customNotes'), placeholder: '给解题会话的提示或背景信息' })),
        h('label', { className: 'check' },
          h('input', { type: 'checkbox', checked: form.autoStart, onChange: set('autoStart') }),
          h('span', null, '创建后自动开始解题（为该题创建独立 Agent 会话）'),
        ),
        err ? h('div', { className: 'errline' }, err) : null,
        h('div', { className: 'modal-actions' },
          h('button', { type: 'button', className: 'btn', onClick: onClose, disabled: busy }, '取消'),
          h('button', { type: 'submit', className: 'btn btn-primary', disabled: busy }, busy ? '读取附件并创建中…' : '创建题目'),
        ),
      ),
    )
  }

  function EditChallengeModal({ challenge, onClose, refresh }) {
    const [form, setForm] = useState({
      title: challenge.title || '',
      category: challenge.category || 'Misc',
      description: challenge.description || '',
      customNotes: challenge.customNotes || '',
      remoteText: challenge.remoteText || '',
    })
    const [files, setFiles] = useState([])
    const [busy, setBusy] = useState(false)
    const [err, setErr] = useState('')
    const set = key => e => setForm(prev => ({ ...prev, [key]: e.target.value }))
    const categories = [...new Set([form.category, ...CATEGORY_OPTIONS].filter(Boolean))]

    async function submit(event) {
      event.preventDefault()
      if (busy) return
      setBusy(true); setErr('')
      try {
        const addAttachments = []
        for (const file of files) addAttachments.push({ name: file.name, dataBase64: await readFileBase64(file) })
        await hostCall('/host/challenge/update', {
          challengeId: challenge.id,
          title: form.title.trim(),
          category: form.category,
          description: form.description,
          customNotes: form.customNotes,
          remoteText: form.remoteText.trim(),
          ...(addAttachments.length ? { addAttachments } : {}),
        })
        await refresh()
        onClose()
      } catch (error) {
        setErr(error.message)
      } finally {
        setBusy(false)
      }
    }

    return h('div', { className: 'modal-backdrop', onMouseDown: e => { if (e.target === e.currentTarget && !busy) onClose() } },
      h('form', { className: 'modal', onSubmit: submit },
        h('h3', null, '编辑题目 · ' + (challenge.title || '')),
        h('p', { className: 'empty' }, '已导入附件：' + ((challenge.attachments || []).map(item => item.file || item.originalName || '').filter(Boolean).join('、').slice(0, 400) || '无')),
        h('label', { className: 'field' }, h('span', null, '标题'), h('input', { value: form.title, onChange: set('title'), required: true })),
        h('label', { className: 'field' }, h('span', null, '方向'),
          h('select', { value: form.category, onChange: set('category') },
            ...categories.map(item => h('option', { key: item, value: item }, item)),
          ),
        ),
        h('label', { className: 'field' }, h('span', null, '题干'), h('textarea', { value: form.description, onChange: set('description') })),
        h('label', { className: 'field' }, h('span', null, '远程环境 / 容器地址（如果该题已有解题会话，保存后会发送并继续）'), h('input', { value: form.remoteText, onChange: set('remoteText'), placeholder: '例如 http://host:port 或 nc host port' })),
        h('label', { className: 'field' }, h('span', null, '人工补充提示'), h('input', { value: form.customNotes, onChange: set('customNotes') })),
        h('label', { className: 'field' }, h('span', null, '追加附件（可多选）'), h('input', { type: 'file', multiple: true, onChange: e => setFiles([...e.target.files]) })),
        err ? h('div', { className: 'errline' }, err) : null,
        h('div', { className: 'modal-actions' },
          h('button', { type: 'button', className: 'btn', onClick: onClose, disabled: busy }, '取消'),
          h('button', { type: 'submit', className: 'btn btn-primary', disabled: busy }, busy ? '保存中…' : '保存修改'),
        ),
      ),
    )
  }

  // ------------------------------------------------------------------ settings
  function SettingsModal({ onClose, refresh }) {
    const [data, setData] = useState(null)
    const [err, setErr] = useState('')
    const [message, setMessage] = useState('')
    const [saving, setSaving] = useState(false)
    const [testing, setTesting] = useState(false)
    const [providerId, setProviderId] = useState('')
    const [modelId, setModelId] = useState('')
    const [keys, setKeys] = useState({})
    const [keyMode, setKeyMode] = useState('saved')
    const [stagedClears, setStagedClears] = useState({})

    useEffect(() => {
      hostCall('/host/settings').then(result => {
        setData(result.model)
        setProviderId(result.model.default.provider)
        setModelId(result.model.default.model)
        const brokerReady = Boolean(result.model.broker && result.model.broker.available && result.model.broker.isolationVerified)
        if (brokerReady) setKeyMode('broker')
        else if (result.model.localAuthorized) setKeyMode('session')
        else setKeyMode('saved')
      }).catch(error => setErr(error.message))
    }, [])

    if (!data) {
      return h('div', { className: 'modal-backdrop', onMouseDown: e => { if (e.target === e.currentTarget) onClose() } },
        h('div', { className: 'modal' },
          h('h3', null, '设置'),
          err ? h('div', { className: 'errline' }, err) : h('div', { className: 'empty' }, '加载中…'),
          h('div', { className: 'modal-actions' }, h('button', { className: 'btn', onClick: onClose }, '关闭')),
        ),
      )
    }
    const provider = data.providers.find(item => item.id === providerId) || data.providers[0] || { models: [] }
    const models = provider.models || []
    const localAuthorized = Boolean(data.localAuthorized)
    const brokerReady = Boolean(data.broker && data.broker.available && data.broker.isolationVerified)
    const effectiveMode = keyMode === 'broker'
      ? (brokerReady ? 'broker' : (localAuthorized ? 'session' : 'saved'))
      : (localAuthorized && keyMode === 'saved' ? 'session' : keyMode)
    const hasSavedOnDisk = Boolean(data.savedCredentialsPresent || data.providers.some(item => item.hasSavedKey || item.keySource === 'saved'))
    const faultedBrokers = data.providers.filter(item => item.brokerManaged && item.brokerIssue)

    function sourceLabel(item) {
      const staged = stagedClears[item.id]
      if (staged === 'broker') return '（待保存清除托管 Key）'
      if (staged === 'unbind') return '（待保存仅本地解绑）'
      if (staged === 'saved') return '（待保存清除旧版已存 Key）'
      if (item.hasBrokerKey && item.hasSavedKey) return '（服务托管 · 免重输；磁盘仍存旧版已保存 Key）'
      if (item.hasBrokerKey || (item.brokerManaged && !item.brokerIssue)) return '（服务托管 · 重启免重输）'
      if (item.brokerManaged && item.brokerIssue) {
        return item.brokerIssue === 'broker_url_mismatch' ? '（服务托管地址不匹配 · 已拒绝调用）' : '（服务托管不可用 · 已拒绝调用）'
      }
      if (item.hasSessionKey && item.hasSavedKey) return '（仅本次使用 · 内存生效；磁盘仍存旧 Key）'
      if (item.hasSessionKey || item.keySource === 'session') return '（仅本次使用 · 内存生效）'
      if (item.hasSavedKey || item.keySource === 'saved') return '（已保存 Key） · 旧版磁盘'
      if (item.keySource === 'environment') return '（环境变量提供）'
      if (item.brokerOrphaned) return '（未关联 · 托管服务仍存旧 Key）'
      return '（未配置）'
    }

    function inputPlaceholder(item) {
      const staged = stagedClears[item.id]
      if (staged === 'broker') return '点击保存模型配置以清除托管 Key，或点撤销'
      if (staged === 'unbind') return '点击保存模型配置以解除本地托管关联，或点撤销'
      if (staged === 'saved') return '点击保存模型配置以清除已存 Key，或点撤销'
      if (item.hasBrokerKey) return '已由独立服务加密托管，留空保持不变'
      if (item.brokerManaged && item.brokerIssue) return '托管服务异常已拒绝调用，请恢复服务或改用仅本次使用'
      if (item.hasSessionKey || item.keySource === 'session') return '本次运行已在内存生效，留空保持不变'
      if (item.hasSavedKey || item.keySource === 'saved') return '已保存到本机，留空保持不变'
      if (item.keySource === 'environment') return '已由环境变量提供，留空保持不变'
      if (effectiveMode === 'broker') return '输入 API Key（交由独立服务加密托管，重启免重输）'
      return effectiveMode === 'session' ? '输入临时 API Key（仅存内存，不写磁盘）' : '输入 API Key（将保存到本机）'
    }

    async function saveModel() {
      setSaving(true); setErr(''); setMessage('')
      try {
        const providerPatches = new Map()
        for (const [id, value] of Object.entries(keys)) {
          if (!value || !value.trim()) continue
          const patch = effectiveMode === 'broker'
            ? { id, brokerKey: value.trim() }
            : effectiveMode === 'session'
              ? { id, sessionKey: value.trim() }
              : { id, apiKey: value.trim() }
          providerPatches.set(id, patch)
        }
        for (const [id, action] of Object.entries(stagedClears)) {
          if (!action) continue
          const current = providerPatches.get(id) || { id }
          if (action === 'broker') current.clearBrokerKey = true
          else if (action === 'unbind') current.unbindBrokerLocal = true
          else if (action === 'saved') current.clearKey = true
          providerPatches.set(id, current)
        }
        const providers = [...providerPatches.values()]
        const typedCount = Object.values(keys).filter(v => v && v.trim()).length
        const result = await hostCall('/host/settings/model', { providers, default: { provider: providerId, model: modelId } })
        setData(result.model)
        const nextBrokerReady = Boolean(result.model.broker && result.model.broker.available && result.model.broker.isolationVerified)
        if (keyMode === 'broker' && !nextBrokerReady) setKeyMode(result.model.localAuthorized ? 'session' : 'saved')
        else if (result.model.localAuthorized && keyMode === 'saved') setKeyMode(nextBrokerReady ? 'broker' : 'session')
        setKeys({})
        setStagedClears({})
        if (refresh) await refresh()
        setMessage(typedCount
          ? (effectiveMode === 'broker'
              ? '模型配置已保存（新填 Key 已交由独立低权限服务托管，不返回主程序，重启免重输）'
              : effectiveMode === 'session'
                ? '模型配置已保存（新填 Key 仅本次内存生效，未写入磁盘，重启失效）'
                : '模型配置已保存（密钥已写入本机配置，清除前无法授权本机执行）')
          : '模型配置已保存')
      } catch (error) {
        setErr(error.message)
      } finally {
        setSaving(false)
      }
    }
    async function clearProviderKey(id, kind) {
      setSaving(true); setErr(''); setMessage('')
      try {
        const patch = kind === 'session'
          ? { id, clearSessionKey: true }
          : kind === 'broker'
            ? { id, clearBrokerKey: true }
            : kind === 'unbind'
              ? { id, unbindBrokerLocal: true }
              : { id, clearKey: true }
        const result = await hostCall('/host/settings/model', { providers: [patch] })
        setData(result.model)
        setKeys(prev => ({ ...prev, [id]: '' }))
        setStagedClears(prev => { const n = { ...prev }; delete n[id]; return n })
        if (refresh) await refresh()
        setMessage(
          kind === 'session'
            ? '已从内存清除本次临时 Key'
            : kind === 'broker'
              ? '已清除独立服务托管的 Key 并解除绑定'
              : kind === 'unbind'
                ? '已解除本地托管关联（服务恢复后仍可清理旧记录）'
                : '已清除本机保存的 Key',
        )
      } catch (error) {
        setErr(error.message)
      } finally {
        setSaving(false)
      }
    }
    function stageClear(id, kind) {
      setKeys(prev => ({ ...prev, [id]: '' }))
      setStagedClears(prev => ({ ...prev, [id]: kind }))
    }
    function undoStageClear(id) {
      setStagedClears(prev => { const n = { ...prev }; delete n[id]; return n })
    }
    async function testModel() {
      setTesting(true); setErr(''); setMessage('')
      try {
        const result = await hostCall('/host/settings/model/test', { provider: providerId, model: modelId })
        setMessage('连接成功：' + (result.preview || 'OK') + '（' + (result.latencyMs ?? 0) + ' ms）')
      } catch (error) {
        setErr('连接失败：' + error.message)
      } finally {
        setTesting(false)
      }
    }
    return h('div', { className: 'modal-backdrop', onMouseDown: e => { if (e.target === e.currentTarget && !saving) onClose() } },
      h('div', { className: 'modal', style: { width: '720px' } },
        h('h3', null, '设置'),
        h('div', { className: 'msg-role', style: { marginBottom: '8px' } }, '模型配置'),
        hasSavedOnDisk ? h('div', { className: 'errline', style: { marginBottom: '10px' } },
          '检测到本机已保存密钥，当前无法授权本机执行。如需使用本机执行，请点击对应项「清除已保存 Key」，再改用' + (brokerReady ? '「服务托管」或' : '') + '「仅本次使用」。',
        ) : null,
        faultedBrokers.length ? h('div', { className: 'errline', style: { marginBottom: '10px' } },
          '托管凭据服务异常或绑定不匹配，已故障关闭并拒绝相关调用（绝不退回明文或取回密钥）：' + faultedBrokers.map(i => i.name).join('、'),
        ) : null,
        h('div', { className: 'field', style: { marginBottom: '10px' } },
          h('div', { className: 'row', style: { alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
            h('span', { style: { fontSize: '12px' } }, '新填密钥去向：'),
            h('button', {
              type: 'button',
              className: 'btn' + (effectiveMode === 'broker' ? ' btn-primary' : ''),
              'aria-pressed': effectiveMode === 'broker',
              disabled: saving || !brokerReady,
              title: brokerReady ? '由独立低权限凭据服务加密保管并代发，重启免重输且兼容本机执行' : ((data.broker && data.broker.detail) || '独立低权限密钥托管服务未启用'),
              onClick: () => setKeyMode('broker'),
            }, '服务托管'),
            h('button', {
              type: 'button',
              className: 'btn' + (effectiveMode === 'session' ? ' btn-primary' : ''),
              'aria-pressed': effectiveMode === 'session',
              disabled: saving,
              onClick: () => setKeyMode('session'),
            }, '仅本次使用'),
            h('button', {
              type: 'button',
              className: 'btn' + (effectiveMode === 'saved' ? ' btn-primary' : ''),
              'aria-pressed': effectiveMode === 'saved',
              disabled: saving || localAuthorized,
              title: localAuthorized ? '已授权本机执行，本次运行禁止将密钥写入磁盘' : '旧版磁盘加密保存，与本机执行互斥',
              onClick: () => setKeyMode('saved'),
            }, '保存到本机'),
          ),
          h('div', { className: 'hint', style: { marginTop: '6px', fontSize: '12px' } },
            effectiveMode === 'broker'
              ? '服务托管：密钥交由独立低权限服务加密保管并代发已确认 HTTPS 请求，首次录入后永不返回给主程序或命令进程，重启免重输且兼容本机执行（防泄露：同用户进程无法读取或改投；防滥用：受服务端程序校验与 24h 调用/Token 配额约束）。'
              : localAuthorized
                ? '已授权本机执行：禁止将密钥写入磁盘，新填密钥仅保存在主进程内存（绑定供应商与地址，重启失效）。'
                : effectiveMode === 'session'
                  ? '仅本次使用：新填密钥只保存在主进程内存，不写入磁盘，重启失效，保存后可授权本机执行。'
                  : '保存到本机（旧版磁盘模式）：新填密钥将写入本地配置；注意磁盘存有密钥时无法授权本机执行，解题可切换为' + (brokerReady ? '「服务托管」或' : '') + '「仅本次使用」。',
          ),
        ),
        h('div', { className: 'row' },
          h('label', { className: 'field' }, h('span', null, '默认供应商'),
            h('select', {
              value: providerId,
              onChange: e => {
                const next = e.target.value
                setProviderId(next)
                const nextProvider = data.providers.find(item => item.id === next)
                setModelId(nextProvider?.models?.[0]?.id || '')
              },
            },
              ...data.providers.map(item => h('option', { key: item.id, value: item.id }, item.name + ' ' + sourceLabel(item))),
            ),
          ),
          h('label', { className: 'field' }, h('span', null, '默认模型'),
            h('select', { value: modelId, onChange: e => setModelId(e.target.value) },
              ...models.map(model => h('option', { key: model.id, value: model.id }, model.name || model.id)),
            ),
          ),
        ),
        ...data.providers.map(item => {
          const staged = stagedClears[item.id]
          const hasSession = Boolean(item.hasSessionKey || item.keySource === 'session')
          const hasSaved = Boolean(item.hasSavedKey || item.keySource === 'saved')
          const hasBroker = Boolean(item.hasBrokerKey || item.brokerManaged || item.brokerOrphaned)
          return h('div', { key: item.id, className: 'field' },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
              h('span', null, item.name + ' API Key' + sourceLabel(item)),
              h('span', { style: { display: 'inline-flex', gap: '6px' } },
                staged ? h('button', { type: 'button', className: 'btn btn-sm', disabled: saving, onClick: () => undoStageClear(item.id) }, '撤销') : null,
                !staged && hasSession ? h('button', { type: 'button', className: 'btn btn-sm', disabled: saving, onClick: () => clearProviderKey(item.id, 'session') }, '清除本次 Key') : null,
                !staged && hasBroker && brokerReady ? h('button', { type: 'button', className: 'btn btn-sm', disabled: saving, onClick: () => stageClear(item.id, 'broker') }, '清除托管 Key') : null,
                !staged && item.brokerManaged && !brokerReady ? h('button', { type: 'button', className: 'btn btn-sm', disabled: saving, onClick: () => stageClear(item.id, 'unbind') }, '仅本地解绑') : null,
                !staged && hasSaved ? h('button', { type: 'button', className: 'btn btn-sm', disabled: saving, onClick: () => clearProviderKey(item.id, 'saved') }, '清除已保存 Key') : null,
              ),
            ),
            h('input', {
              type: 'password',
              value: keys[item.id] || '',
              disabled: Boolean(staged) || saving,
              onChange: e => setKeys(prev => ({ ...prev, [item.id]: e.target.value })),
              placeholder: inputPlaceholder(item),
              autoComplete: 'new-password',
            }),
          )
        }),
        h('div', { className: 'modal-actions', style: { marginTop: '4px', justifyContent: 'flex-start' } },
          h('button', { className: 'btn btn-primary', disabled: saving || testing, onClick: saveModel }, saving ? '保存中…' : '保存模型配置'),
          h('button', { className: 'btn', disabled: saving || testing, onClick: testModel }, testing ? '测试中…' : '测试连接'),
        ),
        message ? h('div', { className: 'errline', style: { color: '#7fe0a8', marginTop: '10px' } }, message) : null,
        err ? h('div', { className: 'errline', style: { marginTop: '10px' } }, err) : null,
        h('div', { className: 'modal-actions' },
          h('button', { className: 'btn', onClick: onClose, disabled: saving }, '关闭'),
        ),
      ),
    )
  }
  // ---------------------------------------------------------------------- root
  try {
    // Start in CTF mode so the original sidebar registers itself.
    try { sessionStorage.setItem('dsh-ctf-mode', '1') } catch { /* ignore */ }

    const def = window.__ctfModuleDef
    if (!def || typeof def.factory !== 'function') throw new Error('没有找到 dsh-ctf client 模块')
    const pluginModule = def.factory(function (name) {
      if (name === 'react') return window.React
      throw new Error('独立宿主未提供前端模块：' + name)
    })

    const registry = new Map()
    const disposers = []
    const runtimeCtx = {
      slots: {
        inject(name, fn) {
          try {
            const dispose = fn()
            if (typeof dispose === 'function') disposers.push(dispose)
          } catch (error) {
            console.error('[standalone] slots.inject failed', name, error)
          }
        },
        register(target, component) {
          const key = (target && (target.id || target.name)) || 'unknown'
          registry.set(key, { target, component })
          return function dispose() { registry.delete(key) }
        },
      },
      effect(fn, label) {
        try {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
        } catch (error) {
          console.error('[standalone] effect failed', label, error)
        }
      },
      uiWorkspace: {
        openSession(sessionId) {
          try { window.dispatchEvent(new CustomEvent('vanguard-open-session', { detail: { sessionId } })) } catch { /* ignore */ }
        },
        async pickDirectory() {
          const value = window.prompt('请输入比赛根目录的绝对路径（例如 D:\\ctf\\2026）', '')
          return value && value.trim() ? value.trim() : null
        },
      },
      layout: { toggleSidebar() {} },
    }

    if (!pluginModule || typeof pluginModule.apply !== 'function') throw new Error('dsh-ctf client 模块缺少 apply()')
    pluginModule.apply(runtimeCtx)

    function Root() {
      const [snap, setSnap] = useState(null)
      const [sandbox, setSandbox] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [showWorkbench, setShowWorkbench] = useState(false)
      const [chatId, setChatId] = useState(null)
      const [wpId, setWpId] = useState(null)
      const [importOpen, setImportOpen] = useState(false)
      const [settingsOpen, setSettingsOpen] = useState(false)
      const [newChallengeOpen, setNewChallengeOpen] = useState(false)
      const [editId, setEditId] = useState(null)

      async function refresh() {
        try {
          const state = await call('/state')
          setSandbox(await hostCall('/app/sandbox/status'))
          setSnap(state)
          setError('')
          return state
        } catch (err) {
          setError(err.message)
          return null
        }
      }
      useEffect(() => {
        refresh()
        const timer = setInterval(refresh, 2000)
        return () => clearInterval(timer)
      }, [])

      async function act(fn) {
        setBusy(true); setError('')
        try { await fn(); await refresh() } catch (err) { setError(err.message) } finally { setBusy(false) }
      }

      const OverlayEntry = registry.get('shell.overlay')
      const SidebarEntry = registry.get('sidebar')
      const Overlay = OverlayEntry && OverlayEntry.component
      const Sidebar = SidebarEntry && SidebarEntry.component

      if (!snap) {
        return h('div', { className: 'vg-shell' },
          h('div', { className: 'topbar' }, h('div', { className: 'brand' }, h('span', { className: 'dot' }), 'CUST CTF 解题工作台')),
          h('div', { className: 'loading' }, '正在加载工作台…'),
          Overlay ? h(Overlay) : null,
        )
      }

      const challenges = snap.challenges || []
      const solvedCount = challenges.filter(c => c.status === 'solved').length
      const chatChallenge = chatId ? challenges.find(c => c.id === chatId) : null
      const wpChallenge = wpId ? challenges.find(c => c.id === wpId) : null
      const editChallenge = editId ? challenges.find(c => c.id === editId) : null

      return h('div', { className: 'vg-shell' },
        h('div', { className: 'topbar' },
          h('div', { className: 'brand' }, h('span', { className: 'dot' }), 'CUST CTF 解题工作台'),
          sandbox?.mode === 'blocked' ? h('strong', { className: 'errline' }, '指定沙盒不可用，任务已阻止') : null,
          sandbox?.mode === 'local' ? h('strong', { className: 'errline' },
            '本地执行 · 非沙盒 · 可访问用户文件',
            sandbox.localAuthorized ? (sandbox.savedCredentialsPresent ? '（检测到本机已保存 Key，执行已拦截）' : '（已授权）') : (sandbox.savedCredentialsPresent ? '（本机存在已保存 Key，清除后可授权） ' : ''), !sandbox.localAuthorized ? h('button', { className: 'btn', onClick: () => {
              if (window.confirm('仅限可信题目。允许本次运行中所有工作空间的命令和附件工具访问网络、读写当前用户文件？重启后授权失效。')) {
                void act(() => hostCall('/app/sandbox/authorize-local', { acceptHostFileAccess: true }))
              }
            } }, '确认风险并允许本地执行') : null) : null,
          h('div', { className: 'stat' }, h('b', null, solvedCount), ' / ', challenges.length, ' 已解出'),
          snap.ctfImport && snap.ctfImport.phase && snap.ctfImport.phase !== 'idle'
            ? h('span', { className: 'stat' }, '平台导入：' + String(snap.ctfImport.phase))
            : null,
          h('div', { className: 'spacer' }),
          h('button', { className: 'btn btn-primary', onClick: () => setNewChallengeOpen(true) }, '导入附件'),
          h('button', { className: 'btn', onClick: () => setImportOpen(true) }, '导入平台'),
          h('button', { className: 'btn', disabled: busy || !challenges.length, onClick: () => act(() => hostCall('/host/challenge/start-all', {})) }, '一键开始'),
          h('button', { className: 'btn btn-danger', disabled: busy || !challenges.length, onClick: () => act(() => call('/challenge/stop-all', {})) }, '停止全部'),
          h('button', { className: 'btn', onClick: () => setShowWorkbench(v => !v) }, showWorkbench ? '收起原工作台' : '原工作台'),
          h('button', { className: 'btn', onClick: () => setSettingsOpen(true) }, '设置'),
        ),
        error ? h('div', { className: 'error-bar' }, error) : null,
        !snap.initialized
          ? h(InitScreen, { onDone: refresh })
          : h('div', { className: 'grid' },
              challenges.length === 0
                ? h('div', { className: 'empty' }, '还没有题目。点「导入附件」新建题目，或点「导入平台」从比赛平台拉题。')
                : challenges.map(c => {
                    const flag = flagText(c)
                    const running = Boolean(c.solverRunning) || ['queued', 'creating'].includes(c.status)
                    return h('div', {
                      key: c.id,
                      className: 'card ' + (c.status === 'solved' ? 'is-solved' : c.status === 'error' ? 'is-error' : c.status === 'solving' ? 'is-solving' : ''),
                    },
                      h('div', { className: 'card-top' },
                        h('span', { className: 'cat' }, c.category || '未分类'),
                        h('span', { className: 'badge ' + statusClass(c) }, statusLabel(c)),
                      ),
                      h('div', { className: 'title' }, c.title),
                      h('div', { className: 'meta' },
                        c.points !== null && c.points !== undefined ? h('span', null, c.points + ' 分') : null,
                        running ? h('span', null, '● 运行中') : null,
                        elapsedText(c) ? h('span', null, '耗时 ' + elapsedText(c)) : null,
                        c.currentModel && c.currentModel.model ? h('span', null, c.currentModel.model) : null,
                        c.remoteText ? h('span', null, '🌐 已提供远程地址') : null,
                      ),
                      h('div', { className: 'flag' + (flag ? '' : ' empty') }, flag || (c.status === 'solved' ? '（未记录 Flag）' : '等待解题结果…')),
                      c.error ? h('div', { className: 'errline' }, String(c.error).slice(0, 220)) : null,
                      h('div', { className: 'actions' },
                        c.status !== 'solved'
                          ? (running
                              ? h('button', { className: 'btn btn-sm', disabled: busy, onClick: () => act(() => call('/challenge/stop', { challengeId: c.id })) }, '停止')
                              : h('button', { className: 'btn btn-sm btn-primary', disabled: busy, onClick: () => act(() => hostCall('/host/challenge/start', { challengeId: c.id })) }, c.solverSessionId ? '继续' : '开始'))
                          : null,
                        h('button', { className: 'btn btn-sm', onClick: () => setEditId(c.id) }, '编辑'),
                        h('button', { className: 'btn btn-sm', disabled: !c.solverSessionId, onClick: () => setChatId(c.id) }, '对话'),
                        h('button', { className: 'btn btn-sm', onClick: () => setWpId(c.id) }, 'WP'),
                        c.status === 'waiting_remote' ? h('span', { className: 'hint' }, '在对话中提供远程环境') : null,
                      ),
                    )
                  }),
            ),
        chatChallenge ? h(ChatDrawer, { key: chatChallenge.id, challenge: chatChallenge, onClose: () => setChatId(null) }) : null,
        wpChallenge ? h(WpModal, { key: wpChallenge.id, challenge: wpChallenge, onClose: () => setWpId(null) }) : null,
        newChallengeOpen ? h(NewChallengeModal, { onClose: () => setNewChallengeOpen(false), refresh }) : null,
        editChallenge ? h(EditChallengeModal, { key: editChallenge.id, challenge: editChallenge, onClose: () => setEditId(null), refresh }) : null,
        importOpen ? h(ImportModal, { onClose: () => setImportOpen(false), refresh }) : null,
        settingsOpen ? h(SettingsModal, { onClose: () => setSettingsOpen(false), refresh }) : null,
        showWorkbench
          ? h('div', { className: 'wb-drawer' }, Sidebar ? h(Sidebar) : h('div', { className: 'loading' }, '原工作台尚未就绪'))
          : null,
        Overlay ? h(Overlay) : null,
      )
    }

    ReactDOM.createRoot(rootEl).render(h(Root))
  } catch (error) {
    showFatal(error)
  }
})()
