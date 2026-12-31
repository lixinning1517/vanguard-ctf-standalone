// Shared by the React and legacy clients. Electron provides the token through
// a trusted preload. Browser launches use a fragment, never an HTTP query.
;(() => {
  const match = /^#access=([a-f0-9]{64})$/.exec(location.hash)
  if (match) {
    history.replaceState(null, '', location.pathname + location.search)
    sessionStorage.setItem('vanguard-access', match[1])
  }
  const browserToken = sessionStorage.getItem('vanguard-access') || ''
  const token = window.vanguardAccess?.() ?? browserToken
  async function request(path, options = {}) {
    const url = new URL(path, location.href)
    if (url.origin !== location.origin) throw new Error('拒绝向外部地址发送本地授权信息')
    const headers = new Headers(options.headers)
    headers.set('X-Vanguard-Token', await token)
    return fetch(url, { ...options, headers, redirect: 'error', mode: 'same-origin' })
  }

  // Native EventSource has no request header option. Both host streams emit
  // single-line JSON frames. Keep reconnect scheduling in the existing clients.
  class Events extends EventTarget {
    constructor(path) {
      super()
      this.controller = new AbortController()
      this.readyState = EventSource.CONNECTING
      this.read(path)
    }
    close() {
      this.readyState = EventSource.CLOSED
      this.controller.abort()
    }
    async read(path) {
      const signal = this.controller.signal
      try {
        const response = await request(path, { signal, headers: { Accept: 'text/event-stream' } })
        if (!response.ok || !response.body || signal.aborted) return
        this.readyState = EventSource.OPEN
        this.onopen?.()
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        while (!signal.aborted) {
          const { value, done } = await reader.read()
          if (done) break
          const frames = (buffer + value).split('\n\n')
          buffer = frames.pop()
          for (const frame of frames) {
            const event = /^event: (.+)$/m.exec(frame)?.[1]
            const data = /^data: (.*)$/m.exec(frame)?.[1]
            if (event && data !== undefined) this.dispatchEvent(new MessageEvent(event, { data }))
          }
        }
      } catch { /* close or connection loss */ }
      finally {
        if (!signal.aborted) {
          this.close()
          this.onerror?.()
        }
      }
    }
  }
  window.vanguardHttp = { request, Events, legacyLink: () => '/legacy#access=' + browserToken }
})()
