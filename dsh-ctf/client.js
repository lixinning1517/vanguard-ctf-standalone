window.__ModuleLoader__.load({
  id: '@local/dsh-ctf',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const MODE_KEY = 'dsh-ctf-mode'
    const LAST_ROOT_KEY = 'dsh-ctf-last-root'
    const API_BASE = '/ctf-plugin/api'
    const CLIENT_VERSION = '1.10.0-vanguard'
    const CUSTOM_CATEGORY = '__ctf_custom__'
    const UNLISTED_CATEGORY = '__ctf_unlisted__'

    let runtimeCtx = null
    let sidebarDisposer = null
    let refreshPromise = null
    let toastSeq = 0
    let alertSeq = 0
    let rootRetryTimer = null
    let eventSource = null
    let sseRetryTimer = null
    let sseDisposed = false
    let sseConnected = false
    let lastStateRev = ''
    let coalescedRefreshTimer = null
    const seenAlertKeys = new Set()

    const listeners = new Set()
    let store = {
      active: (() => { try { return sessionStorage.getItem(MODE_KEY) === '1' } catch { return false } })(),
      snapshot: null,
      loading: true,
      error: null,
      dialog: null,
      toasts: [],
      flagAlerts: [],
      sound: (() => { try { return localStorage.getItem('dsh-ctf-sound') !== '0' } catch { return true } })(),
      filePanel: (() => { try { return sessionStorage.getItem('dsh-ctf-filepanel') === '1' } catch { return false } })(),
    }

    function setStore(patch) {
      store = { ...store, ...patch }
      for (const listener of listeners) listener()
    }

    function subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }

    function useStoreState() {
      return React.useSyncExternalStore(subscribe, () => store, () => store)
    }

    async function api(endpoint, options = {}) {
      const fetchOptions = {
        method: options.method ?? 'GET',
        credentials: 'same-origin',
        headers: {},
      }
      if (options.body !== undefined) {
        fetchOptions.headers['content-type'] = 'application/json'
        fetchOptions.body = JSON.stringify(options.body)
      }
      const response = await (window.vanguardHttp?.request || fetch)(`${API_BASE}${endpoint}`, fetchOptions)
      let json
      try {
        json = await response.json()
      } catch {
        throw new Error(`服务器返回了非 JSON 响应（HTTP ${response.status}）`)
      }
      if (!response.ok || json?.ok === false) {
        const err = new Error(json?.error || `请求失败（HTTP ${response.status}）`)
        err.status = response.status
        throw err
      }
      return json
    }

    function addToast(text, kind = 'info', challengeId = null) {
      const id = `toast-${Date.now()}-${toastSeq++}`
      setStore({ toasts: [...store.toasts, { id, text, kind, challengeId }] })
      window.setTimeout(() => {
        setStore({ toasts: store.toasts.filter(toast => toast.id !== id) })
      }, 6000)
    }

    function dismissToast(id) {
      setStore({ toasts: store.toasts.filter(toast => toast.id !== id) })
    }

    async function copyTextSafe(text) {
      const value = String(text ?? '')
      if (!value) return false
      try {
        await navigator.clipboard.writeText(value)
        return true
      } catch {
        try {
          const ta = document.createElement('textarea')
          ta.value = value
          ta.style.position = 'fixed'
          ta.style.opacity = '0'
          document.body.appendChild(ta)
          ta.select()
          const ok = document.execCommand('copy')
          document.body.removeChild(ta)
          return ok
        } catch {
          return false
        }
      }
    }

    function formatElapsedShort(iso) {
      if (!iso) return ''
      const ms = Date.now() - Date.parse(iso)
      if (!Number.isFinite(ms) || ms < 0) return ''
      const sec = Math.floor(ms / 1000)
      if (sec < 60) return `${sec}s`
      const min = Math.floor(sec / 60)
      if (min < 60) return `${min}m`
      return `${Math.floor(min / 60)}h${min % 60}m`
    }

    function pushFlagAlert(raw) {
      if (!raw || !raw.challengeId) return
      const kind = ['solved', 'rejected', 'failed'].includes(raw.kind) ? raw.kind : 'candidate'
      const flag = String(raw.flag ?? '')
      if (!flag && kind !== 'failed' && kind !== 'rejected') return
      const subStatus = raw.submissionStatus ?? null
      const dedupKey = `${raw.challengeId}:${kind}:${flag}:${subStatus || ''}`
      if (seenAlertKeys.has(dedupKey)) return
      seenAlertKeys.add(dedupKey)
      const alert = {
        id: `flag-${Date.now()}-${alertSeq++}`,
        dedupKey,
        kind,
        challengeId: raw.challengeId,
        category: raw.category || 'CTF',
        title: raw.title || raw.challengeId,
        flag,
        source: raw.source || '',
        autoSubmitFlag: Boolean(raw.autoSubmitFlag),
        submissionStatus: subStatus,
        submissionMessage: raw.submissionMessage || '',
        hasPlatform: Boolean(raw.hasPlatform),
        flagFormatCheck: raw.flagFormatCheck ?? null,
        solverSessionId: raw.solverSessionId ?? null,
        evidence: raw.evidence || '',
        at: raw.at || new Date().toISOString(),
      }
      const nextAlerts = [alert, ...store.flagAlerts.filter(item => item.challengeId !== alert.challengeId)].slice(0, 12)
      setStore({ flagAlerts: nextAlerts })
      if (kind === 'solved') playSolvedChime()
      else if (kind === 'candidate') playCandidateChime()
      try {
        if (typeof window.Notification === 'function' && window.Notification.permission === 'granted') {
          const heading = kind === 'solved'
            ? (alert.source === 'fast-http' ? 'Flag 已极速通过' : 'Flag 已确认解出')
            : kind === 'rejected'
              ? 'Flag 判定错误'
              : kind === 'failed'
                ? 'Flag 提交异常'
                : (alert.autoSubmitFlag ? '发现 Flag（自动提交中）' : '发现 Flag（待手动提交）')
          new window.Notification(`${heading} · ${alert.title}`, { body: alert.flag || alert.submissionMessage })
        }
      } catch { /* ignore */ }
    }

    function dismissFlagAlert(id) {
      setStore({ flagAlerts: store.flagAlerts.filter(item => item.id !== id) })
    }

    function dismissAllFlagAlerts() {
      setStore({ flagAlerts: [] })
    }

    function reconcileFlagAlerts(next) {
      if (!store.flagAlerts.length || !next?.initialized) return
      const byId = new Map((next.challenges ?? []).map(c => [c.id, c]))
      let changed = false
      const updated = []
      for (const alert of store.flagAlerts) {
        const ch = byId.get(alert.challengeId)
        if (!ch) {
          changed = true
          continue
        }
        const nextSub = ch.submissionStatus ?? null
        const nextMsg = ch.submissionMessage || alert.submissionMessage || ''
        const nextAuto = Boolean(next.settings?.autoSubmitFlag)
        const nextPlat = Boolean(next.ctfImport?.sessionId)
        // Upgrade candidate alert in-place instead of dropping it on status transitions!
        if (ch.status === 'solved' && alert.kind !== 'solved') {
          changed = true
          updated.push({
            ...alert,
            kind: 'solved',
            flag: ch.finalFlag || alert.flag,
            submissionStatus: 'accepted',
            submissionMessage: ch.submissionMessage || alert.submissionMessage || '',
            autoSubmitFlag: nextAuto,
            hasPlatform: nextPlat,
          })
          continue
        }
        if (ch.submissionStatus === 'rejected' && alert.kind === 'candidate') {
          changed = true
          updated.push({
            ...alert,
            kind: 'rejected',
            submissionStatus: 'rejected',
            submissionMessage: ch.submissionMessage || '平台判定不正确',
            autoSubmitFlag: nextAuto,
            hasPlatform: nextPlat,
          })
          continue
        }
        if ((nextSub === 'failed' || nextSub === 'unknown') && alert.kind === 'candidate') {
          changed = true
          updated.push({
            ...alert,
            kind: 'failed',
            submissionStatus: nextSub,
            submissionMessage: ch.submissionMessage || alert.submissionMessage || '提交未成功',
            autoSubmitFlag: nextAuto,
            hasPlatform: nextPlat,
          })
          continue
        }
        if (
          alert.submissionStatus !== nextSub ||
          alert.submissionMessage !== nextMsg ||
          alert.autoSubmitFlag !== nextAuto ||
          alert.hasPlatform !== nextPlat
        ) {
          changed = true
          updated.push({
            ...alert,
            submissionStatus: nextSub,
            submissionMessage: nextMsg,
            autoSubmitFlag: nextAuto,
            hasPlatform: nextPlat,
          })
        } else {
          updated.push(alert)
        }
      }
      if (changed) setStore({ flagAlerts: updated })
    }

    function hydratePendingFlagAlerts(data) {
      if (!data?.initialized) return
      const autoOn = Boolean(data.settings?.autoSubmitFlag)
      const hasPlat = Boolean(data.ctfImport?.sessionId)
      for (const ch of data.challenges ?? []) {
        if (ch.status === 'candidate' && ch.candidateFlag) {
          pushFlagAlert({
            kind: ['failed', 'unknown'].includes(ch.submissionStatus) ? 'failed' : 'candidate',
            challengeId: ch.id,
            category: ch.category,
            title: ch.title,
            flag: ch.candidateFlag,
            autoSubmitFlag: autoOn,
            submissionStatus: ch.submissionStatus ?? null,
            submissionMessage: ch.submissionMessage ?? '',
            hasPlatform: hasPlat,
            flagFormatCheck: ch.flagFormatCheck ?? null,
            solverSessionId: ch.solverSessionId ?? null,
            evidence: ch.candidateEvidence ? String(ch.candidateEvidence).slice(0, 800) : '',
            at: ch.candidateAt,
          })
        }
      }
    }

    function detectTransitions(prev, next) {
      if (!prev?.initialized || !next?.initialized) return
      const previous = new Map((prev.challenges ?? []).map(challenge => [challenge.id, challenge]))
      for (const challenge of next.challenges ?? []) {
        const before = previous.get(challenge.id)
        if (challenge.status === 'candidate' && challenge.candidateFlag &&
            (!before || before.status !== 'candidate' || before.candidateFlag !== challenge.candidateFlag)) {
          const autoOn = Boolean(next.settings?.autoSubmitFlag)
          pushFlagAlert({
            kind: ['failed', 'unknown'].includes(challenge.submissionStatus) ? 'failed' : 'candidate',
            challengeId: challenge.id,
            category: challenge.category,
            title: challenge.title,
            flag: challenge.candidateFlag,
            autoSubmitFlag: autoOn,
            submissionStatus: challenge.submissionStatus ?? null,
            submissionMessage: challenge.submissionMessage ?? '',
            hasPlatform: Boolean(next.ctfImport?.sessionId),
            flagFormatCheck: challenge.flagFormatCheck ?? null,
            solverSessionId: challenge.solverSessionId ?? null,
            evidence: challenge.candidateEvidence ? String(challenge.candidateEvidence).slice(0, 800) : '',
            at: challenge.candidateAt,
          })
          addToast(
            autoOn
              ? `${challenge.category} / ${challenge.title} 报告了候选 flag，已加入自动提交队列`
              : `${challenge.category} / ${challenge.title} 已得出 Flag，已立即弹出（待手动提交）`,
            'candidate',
            challenge.id,
          )
        }
        if (challenge.status === 'solved' && before?.status !== 'solved') {
          pushFlagAlert({
            kind: 'solved',
            challengeId: challenge.id,
            category: challenge.category,
            title: challenge.title,
            flag: challenge.finalFlag || '',
            autoSubmitFlag: Boolean(next.settings?.autoSubmitFlag),
            submissionStatus: challenge.submissionStatus ?? 'accepted',
            submissionMessage: challenge.submissionMessage ?? '',
            hasPlatform: Boolean(next.ctfImport?.sessionId),
            flagFormatCheck: challenge.flagFormatCheck ?? null,
            solverSessionId: challenge.solverSessionId ?? null,
            at: challenge.solvedAt,
          })
          addToast(`${challenge.category} / ${challenge.title} 已确认解出`, 'solved', challenge.id)
        }
        if (challenge.submissionStatus === 'rejected' && before?.submissionStatus !== 'rejected') {
          pushFlagAlert({
            kind: 'rejected',
            challengeId: challenge.id,
            category: challenge.category,
            title: challenge.title,
            flag: before?.candidateFlag || before?.submittedFlag || '',
            autoSubmitFlag: Boolean(next.settings?.autoSubmitFlag),
            submissionStatus: 'rejected',
            submissionMessage: challenge.submissionMessage || '平台判定不正确',
            hasPlatform: Boolean(next.ctfImport?.sessionId),
            solverSessionId: challenge.solverSessionId ?? null,
            at: challenge.updatedAt,
          })
          addToast(`${challenge.category} / ${challenge.title} Flag 判定错误，已唤醒继续解题`, 'warn', challenge.id)
        }
      }
      if (next.theory && next.theory.phase === 'done' && prev.theory?.phase !== 'done') {
        addToast('理论题流程已完成，所有已记录答案均被平台接受', 'success')
      }
      if (next.theory && next.theory.phase === 'needs_review' && prev.theory?.phase !== 'needs_review') {
        addToast('理论题流程需要你处理，请在“理论题”中查看提示', 'warn')
      }
      if (next.report && next.report.phase === 'done' && prev.report?.phase !== 'done') {
        addToast('总题解已生成：总WP.md / 总WP.docx / 总WP.pdf', 'success')
      }
      if (next.report && next.report.phase === 'blocked' && prev.report?.phase !== 'blocked') {
        addToast('题解生成受阻，请在“最终题解wp”中查看原因', 'warn')
      }
    }

    function acceptSnapshot(data) {
      if (data?.rev) lastStateRev = String(data.rev)
      else if (data?.engine?.rev) lastStateRev = String(data.engine.rev)
      const previous = store.snapshot
      setStore({ snapshot: data, loading: false, error: null })
      reconcileFlagAlerts(data)
      if (!previous?.initialized && data?.initialized) hydratePendingFlagAlerts(data)
      else if (previous?.initialized && data?.initialized) detectTransitions(previous, data)
    }

    function scheduleCoalescedRefresh(delayMs = 150) {
      if (coalescedRefreshTimer) return
      coalescedRefreshTimer = window.setTimeout(() => {
        coalescedRefreshTimer = null
        void refreshState({ force: true })
      }, delayMs)
    }

    function disconnectEventStream() {
      sseConnected = false
      if (coalescedRefreshTimer) {
        window.clearTimeout(coalescedRefreshTimer)
        coalescedRefreshTimer = null
      }
      if (sseRetryTimer) {
        window.clearTimeout(sseRetryTimer)
        sseRetryTimer = null
      }
      if (eventSource) {
        try { eventSource.close() } catch { /* ignore */ }
        eventSource = null
      }
    }

    function connectEventStream() {
      if (sseDisposed || typeof EventSource !== 'function' || eventSource) return
      try {
        const es = new (window.vanguardHttp?.Events || EventSource)(`${API_BASE}/events`)
        eventSource = es
        es.addEventListener('ready', (ev) => {
          sseConnected = true
          try {
            const payload = JSON.parse(ev.data || '{}')
            if (payload.rev && payload.rev !== lastStateRev) scheduleCoalescedRefresh(50)
          } catch { /* ignore */ }
        })
        es.addEventListener('flag_found', (ev) => {
          sseConnected = true
          try {
            const payload = JSON.parse(ev.data)
            pushFlagAlert(payload)
          } catch { /* ignore malformed event */ }
          scheduleCoalescedRefresh(60)
        })
        es.addEventListener('state_changed', (ev) => {
          sseConnected = true
          try {
            const payload = JSON.parse(ev.data || '{}')
            if (payload.reason === 'baidu_auto_imported') {
              const names = Array.isArray(payload.files) ? payload.files.join('、') : ''
              addToast(`已从网盘自动收件到「${payload.title || ''}」：${names}`, 'success', payload.challengeId || null)
            }
            if (payload.rev && payload.rev === lastStateRev) return
          } catch { /* ignore */ }
          scheduleCoalescedRefresh(150)
        })
        es.addEventListener('model_error', (ev) => {
          sseConnected = true
          try {
            const payload = JSON.parse(ev.data || '{}')
            const msg = payload?.error?.shortMessage || '模型请求异常'
            addToast(`模型异常 · ${payload?.title || '会话'}：${msg}`, 'warn', payload?.challengeId || null)
          } catch { /* ignore */ }
          scheduleCoalescedRefresh(80)
        })
        es.addEventListener('model_retry', (ev) => {
          sseConnected = true
          try {
            const payload = JSON.parse(ev.data || '{}')
            const r = payload?.retry || {}
            addToast(`模型重试中 · ${payload?.title || '会话'} (#${r.retry || 1})：${r.shortMessage || '退避等待'}`, 'warn', payload?.challengeId || null)
          } catch { /* ignore */ }
          scheduleCoalescedRefresh(100)
        })
        es.addEventListener('model_failover', (ev) => {
          sseConnected = true
          try {
            const payload = JSON.parse(ev.data || '{}')
            const toLabel = payload?.to?.model || ''
            addToast(`已自动切换备用模型 · ${payload?.title || ''} → ${toLabel}`, 'info', payload?.challengeId || null)
          } catch { /* ignore */ }
          scheduleCoalescedRefresh(80)
        })
        es.onerror = () => {
          sseConnected = false
          try { es.close() } catch { /* ignore */ }
          if (eventSource === es) eventSource = null
          if (!sseDisposed && !sseRetryTimer) {
            sseRetryTimer = window.setTimeout(() => {
              sseRetryTimer = null
              connectEventStream()
            }, 4000)
          }
        }
      } catch {
        sseConnected = false
        eventSource = null
      }
    }

    let telInFlight = false
    async function refreshSidebarTelemetry() {
      if (telInFlight || document.hidden || !store.snapshot?.compute) return
      telInFlight = true
      try {
        const res = await api('/compute/telemetry')
        const next = res?.telemetry
        const cur = store.snapshot
        if (!next || !cur?.compute) return
        const prev = cur.compute.telemetry
        if (
          prev &&
          prev.freeRamGb === next.freeRamGb &&
          prev.ramLoadPct === next.ramLoadPct &&
          prev.pressure === next.pressure &&
          prev.perfProfile === next.perfProfile &&
          prev.offloadRecommended === next.offloadRecommended
        ) {
          return
        }
        setStore({ snapshot: { ...cur, compute: { ...cur.compute, telemetry: next } } })
      } catch { /* ignore transient telemetry error */ } finally {
        telInFlight = false
      }
    }

    async function refreshState(opts = {}) {
      const force = Boolean(opts && opts.force)
      if (refreshPromise) return refreshPromise
      refreshPromise = (async () => {
        try {
          const qs = (!force && lastStateRev) ? `?rev=${encodeURIComponent(lastStateRev)}` : ''
          const data = await api(`/state${qs}`)
          if (data && data.unchanged === true) {
            if (data.rev) lastStateRev = String(data.rev)
            if (!document.hidden && store.snapshot?.compute) void refreshSidebarTelemetry()
            return store.snapshot
          }
          acceptSnapshot(data)
          return data
        } catch (error) {
          setStore({ loading: false, error: error?.message ?? String(error) })
          return null
        } finally {
          refreshPromise = null
        }
      })()
      return refreshPromise
    }

    function openDialog(dialog) {
      setStore({ dialog })
    }

    function closeDialog() {
      setStore({ dialog: null })
    }

    function toggleFilePanel(open) {
      const next = open === undefined ? !store.filePanel : Boolean(open)
      try { sessionStorage.setItem('dsh-ctf-filepanel', next ? '1' : '0') } catch { /* ignore */ }
      setStore({ filePanel: next })
    }

    function installCtfSidebar() {
      if (sidebarDisposer || !store.active || !runtimeCtx) return
      try {
        sidebarDisposer = runtimeCtx.slots.register({
          name: 'sidebar',
          priority: -1000,
        }, CtfSidebar)
      } catch (error) {
        console.error('[dsh-ctf] could not install CTF sidebar', error)
        sidebarDisposer = null
      }
    }

    function uninstallCtfSidebar() {
      if (sidebarDisposer) {
        try { sidebarDisposer() } catch { /* ignore */ }
        sidebarDisposer = null
      }
    }

    function enterMode() {
      try { sessionStorage.setItem(MODE_KEY, '1') } catch { /* ignore */ }
      setStore({ active: true })
      installCtfSidebar()
      void refreshState().then((data) => {
        if (!data) {
          openDialog({ type: 'init' })
          return
        }
        if (!data.initialized) openDialog({ type: 'init' })
      })
    }

    function exitMode() {
      try { sessionStorage.removeItem(MODE_KEY) } catch { /* ignore */ }
      uninstallCtfSidebar()
      setStore({ active: false, dialog: null })
    }

    async function retryTheory() {
      try {
        const data = await api('/theory/retry', { method: 'POST', body: {} })
        acceptSnapshot(data)
        addToast('已重新唤醒未完成的理论题步骤', 'info')
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
      }
    }

    async function retryChallengeImport() {
      try {
        const data = await api('/challenge/import/retry', { method: 'POST', body: {} })
        acceptSnapshot(data)
        addToast('已重新唤醒实战题拉题步骤', 'info')
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
      }
    }

    async function syncChallengeImport() {
      try {
        const data = await api('/challenge/import/sync', { method: 'POST', body: {} })
        acceptSnapshot(data)
        addToast('已让 agent0 上平台检查新题，有新题会自动拉取并派发', 'info')
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
      }
    }

    async function updateSettings(patch, toastText) {
      try {
        const data = await api('/settings', { method: 'POST', body: patch })
        acceptSnapshot(data)
        if (toastText) addToast(toastText, 'info')
        return data
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    async function setAutoSubmit(enabled) {
      const next = Boolean(enabled)
      await updateSettings(
        { autoSubmitFlag: next },
        next
          ? '自动提交 Flag 已开启（agent0 将自动提交候选 flag）'
          : '自动提交 Flag 已关闭（改为手动确认或单题触发提交）',
      )
    }

    async function setAutoDownload(enabled) {
      const next = Boolean(enabled)
      await updateSettings(
        { autoDownloadAttachments: next },
        next
          ? '自动下载附件已开启'
          : '自动下载附件已关闭（仅使用已本地下载或手动上传的附件）',
      )
    }

    async function submitChallengeNow(challengeId) {
      try {
        const data = await api('/challenge/submit-now', { method: 'POST', body: { challengeId } })
        acceptSnapshot(data)
        addToast('已将该题候选 flag 交给 agent0 执行单次提交', 'info')
        return data
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    async function downloadChallengeAttachments(challengeId, urls) {
      try {
        const data = await api('/challenge/download-attachments', { method: 'POST', body: { challengeId, urls } })
        acceptSnapshot(data)
        const r = data?.downloadResult || {}
        const okCount = (r.downloaded || []).length
        const errCount = (r.errors || []).length
        const warnCount = (r.warnings || []).length
        addToast(
          `已自动下载 ${okCount} 个附件${warnCount ? `，${warnCount} 条提示` : ''}${errCount ? `，${errCount} 个失败` : ''}`,
          errCount ? 'warn' : 'info',
          challengeId,
        )
        return data
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    async function startBaiduHandoff(payload) {
      try {
        const data = await api('/baidu/handoff', { method: 'POST', body: payload })
        acceptSnapshot(data)
        const h = data?.handoff || {}
        addToast(
          `已唤醒本地百度网盘并复制分享信息${payload.startWatch !== false ? '；下载完成后将自动导入 附件/' : ''}`,
          'info',
          payload.challengeId || null,
        )
        return h
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    async function stopBaiduWatch() {
      try {
        const data = await api('/baidu/watch/stop', { method: 'POST', body: {} })
        acceptSnapshot(data)
        addToast('已停止监听本地百度网盘下载目录', 'info')
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
      }
    }

    async function importFromBaidu(challengeId, sourcePaths) {
      try {
        const data = await api('/baidu/import', { method: 'POST', body: { challengeId, sourcePaths } })
        acceptSnapshot(data)
        const cnt = (data?.imported || []).length
        addToast(`☁️ 已从本地网盘导入 ${cnt} 个附件到 附件/`, 'success', challengeId)
        return data
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    async function syncChallengeCompute(challengeId, target, nodeId = '') {
      try {
        const data = await api('/compute/sync', { method: 'POST', body: { challengeId, target, nodeId } })
        acceptSnapshot(data)
        const label = target === 'wsl' ? 'WSL-Kali' : '远程服务器'
        addToast(`🖥️ 已同步到 ${label}：${data?.binding?.workdir || ''}`, 'success', challengeId)
        return data
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    async function updateSettingsApi(patch) {
      try {
        const data = await api('/settings', { method: 'POST', body: patch })
        acceptSnapshot(data)
        return data
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    async function pullChallengeCompute(challengeId, target, nodeId, remotePath, localSubdir = '分析') {
      try {
        const data = await api('/compute/pull', { method: 'POST', body: { challengeId, target, nodeId, remotePath, localSubdir } })
        acceptSnapshot(data)
        const cnt = (data?.pull?.downloaded_files || data?.pull?.pulled_files || []).length
        addToast(`已拉回 ${cnt} 个产物到 ${localSubdir}/`, 'success', challengeId)
        return data
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
        return null
      }
    }

    function ToggleSwitchRow({ label, hint, checked, onChange }) {
      const on = Boolean(checked)
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': on,
        className: `dsh-ctf-toggle-row${on ? ' is-on' : ''}`,
        title: hint || label,
        onClick: () => onChange(!on),
      },
        h('span', { className: 'dsh-ctf-toggle-meta' },
          h('span', { className: 'dsh-ctf-toggle-label' }, label),
          h('span', { className: `dsh-ctf-toggle-state${on ? ' is-on' : ''}` }, on ? '开启' : '关闭'),
        ),
        h('span', { className: `dsh-ctf-toggle-pill${on ? ' is-on' : ''}`, 'aria-hidden': true },
          h('span', { className: 'dsh-ctf-toggle-thumb' }),
        ),
      )
    }

    async function resumeReport() {
      try {
        const data = await api('/report/resume', { method: 'POST', body: {} })
        acceptSnapshot(data)
        addToast('已重新校验总WP.md 并继续导出', 'info')
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
      }
    }

    async function revealPath(target) {
      try {
        await api('/file/reveal', { method: 'POST', body: { path: target } })
        addToast('已在文件管理器中打开所在目录', 'info')
      } catch (error) {
        addToast(error?.message ?? String(error), 'warn')
      }
    }

    function challengeImportLabel(phase, sync) {
      return ({
        platform: sync ? '正在检查新题' : '正在接入平台',
        importing: sync ? '正在发布新题' : '正在发布题目',
        done: '已完成',
        needs_review: '需要你处理',
      }[phase] ?? phase ?? '')
    }

    function openChallengeDialog(challengeId, initialEdit = false) {
      openDialog({ type: 'challenge', challengeId, initialEdit: Boolean(initialEdit) })
    }

    async function openSession(sessionId) {
      if (!sessionId || !runtimeCtx?.uiWorkspace) return
      try {
        runtimeCtx.uiWorkspace.openSession(sessionId)
      } catch (error) {
        console.error('[dsh-ctf] openSession failed', error)
      }
    }

    function fileToBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''))
        reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
        reader.readAsDataURL(file)
      })
    }

    function formatBytes(bytes) {
      const n = Number(bytes) || 0
      if (n < 1024) return `${n} B`
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
      return `${(n / 1024 / 1024).toFixed(1)} MB`
    }

    function phaseLabelTheory(phase) {
      return {
        platform: 'agent0 正在接入平台',
        solving: '四路独立作答中',
        judging: 'agent4 正在裁决',
        submitting: 'agent0 正在提交',
        done: '已完成',
        needs_review: '需要处理',
      }[phase] ?? phase ?? ''
    }

    function phaseLabelReport(phase) {
      return {
        extracting: 'agent0 正在提取模板',
        writing: '写手正在写 wp2',
        merging: 'agent0 正在合并总稿',
        exporting: '正在导出 Word / PDF',
        done: '总题解已生成',
        blocked: '生成受阻',
      }[phase] ?? phase ?? ''
    }

    function roleLabel(status) {
      return {
        running: '运行中',
        pending: '等待中',
        done: '完成',
        fixing: '修改中',
        incomplete: '未完成',
        blocked: '受阻',
        idle: '空闲',
      }[status] ?? status ?? ''
    }

    const SOUND_KEY = 'dsh-ctf-sound'
    let solvedAudioContext = null

    function soundEnabled() {
      try { return localStorage.getItem(SOUND_KEY) !== '0' } catch { return true }
    }

    function persistSound(enabled) {
      try { localStorage.setItem(SOUND_KEY, enabled ? '1' : '0') } catch { /* ignore */ }
    }

    function unlockSolvedAudio() {
      try {
        if (!solvedAudioContext) {
          const Ctor = window.AudioContext || window.webkitAudioContext
          if (!Ctor) return
          solvedAudioContext = new Ctor()
        }
        if (solvedAudioContext.state === 'suspended') void solvedAudioContext.resume()
      } catch { /* ignore */ }
    }

    /** 已解出提示音：两段短音，不依赖音频文件。 */
    function playSolvedChime() {
      if (!soundEnabled()) return
      try {
        unlockSolvedAudio()
        const ctx = solvedAudioContext
        if (!ctx) return
        const start = ctx.currentTime
        const tone = (freq, offset, duration) => {
          const osc = ctx.createOscillator()
          const gain = ctx.createGain()
          osc.type = 'sine'
          osc.frequency.value = freq
          osc.connect(gain)
          gain.connect(ctx.destination)
          gain.gain.setValueAtTime(0, start + offset)
          gain.gain.linearRampToValueAtTime(0.16, start + offset + 0.04)
          gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + duration)
          osc.start(start + offset)
          osc.stop(start + offset + duration + 0.02)
        }
        tone(880, 0, 0.18)
        tone(1320, 0.12, 0.22)
      } catch { /* ignore */ }
    }

    /** 发现候选 Flag 秒级提醒音：三段上扬短音。 */
    function playCandidateChime() {
      if (!soundEnabled()) return
      try {
        unlockSolvedAudio()
        const ctx = solvedAudioContext
        if (!ctx) return
        const start = ctx.currentTime
        const tone = (freq, offset, duration) => {
          const osc = ctx.createOscillator()
          const gain = ctx.createGain()
          osc.type = 'triangle'
          osc.frequency.value = freq
          osc.connect(gain)
          gain.connect(ctx.destination)
          gain.gain.setValueAtTime(0, start + offset)
          gain.gain.linearRampToValueAtTime(0.18, start + offset + 0.03)
          gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + duration)
          osc.start(start + offset)
          osc.stop(start + offset + duration + 0.02)
        }
        tone(784, 0, 0.14)
        tone(1046, 0.1, 0.14)
        tone(1318, 0.2, 0.22)
      } catch { /* ignore */ }
    }

    function roleTone(status) {
      return ({
        running: 'run',
        done: 'done',
        fixing: 'warn',
        incomplete: 'error',
        blocked: 'error',
        error: 'error',
        pending: 'idle',
        idle: 'idle',
      }[status] ?? 'idle')
    }

    function challengeStage(challenge) {
      if (challenge.status === 'solved') return '已解出'
      if (challenge.submissionStatus === 'submitting') return '自动提交中'
      if (challenge.submissionStatus === 'queued') return '排队等待提交'
      if (challenge.needsRemote === null && challenge.status === 'waiting_remote') return '等待远程环境 · 平台未标明'
      if (challenge.status === 'candidate') return '候选 flag · 待验证'
      if (challenge.status === 'waiting_remote') return '等待远程环境'
      if (challenge.status === 'solving') {
        if (challenge.modelRetry) return `模型重试中 #${challenge.modelRetry.retry || 1}`
        if (challenge.solverRunning) return '解题中'
        if (challenge.modelError) return '模型异常 · 待切换'
        if (challenge.awaitingAttention) return '需要你查看会话'
        return '已暂停 · 待继续'
      }
      if (challenge.modelError && challenge.status !== 'solved' && challenge.status !== 'candidate' && !challenge.solverRunning) return '模型异常 · 待切换'
      if (challenge.status === 'staged') return '待手动调节 · 未发车'
      if (challenge.status === 'queued') return '排队等待并发槽'
      if (challenge.status === 'paused') return '已暂停'
      if (challenge.status === 'creating') return '准备中'
      if (challenge.status === 'error') return '出错'
      return challenge.status
    }

    function challengeTone(challenge) {
      if (challenge.status === 'solved') return 'solved'
      if (challenge.submissionStatus === 'submitting') return 'submitting'
      if (challenge.status === 'candidate') return 'candidate'
      if (challenge.status === 'waiting_remote') return 'waiting'
      if (challenge.status === 'staged' || challenge.status === 'queued' || challenge.status === 'paused') return 'attention'
      if (challenge.status === 'error') return 'error'
      if (challenge.modelError && challenge.status !== 'solved' && challenge.status !== 'candidate' && !challenge.solverRunning) return 'error'
      if (challenge.status === 'solving' && challenge.solverRunning) return 'solving'
      if (challenge.status === 'solving' && challenge.awaitingAttention) return 'attention'
      return 'normal'
    }

    function groupStorageKey(root, id) { return `dsh-ctf-group:${root ?? ''}:${id}` }

    function readGroupOpen(root, id) {
      try {
        const value = sessionStorage.getItem(groupStorageKey(root, id))
        return value !== '0'
      } catch { return true }
    }

    function CollapsibleGroup({ id, title, count, tone, root, children }) {
      const [open, setOpen] = useState(() => readGroupOpen(root, id))
      useEffect(() => { setOpen(readGroupOpen(root, id)) }, [root, id])
      const toggle = () => {
        const next = !open
        setOpen(next)
        try { sessionStorage.setItem(groupStorageKey(root, id), next ? '1' : '0') } catch { /* ignore */ }
      }
      return h('div', { className: 'dsh-ctf-group' },
        h('button', {
          type: 'button',
          className: 'dsh-ctf-group-head',
          'aria-expanded': open,
          onClick: toggle,
        },
          h('span', { className: `dsh-ctf-caret${open ? ' is-open' : ''}`, 'aria-hidden': true }, h(CaretIcon)),
          h('span', { className: 'dsh-ctf-group-title' }, title),
          count === null || count === undefined ? null : h('span', { className: 'dsh-ctf-group-count' }, String(count)),
          tone ? h('span', { className: `dsh-ctf-dot is-${tone}` }) : null,
        ),
        open ? h('div', { className: 'dsh-ctf-group-body' }, children) : null,
      )
    }

    function Style() {
      return h('style', { dangerouslySetInnerHTML: { __html: CSS } })
    }

    /** DSH 风格简笔画图标：喇叭 + 声波；静音时画一道斜线。 */
    function SoundIcon({ muted }) {
      return h('svg', {
        width: 14,
        height: 14,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.4,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M2.5 6h2l3-2.4v8.8l-3-2.4h-2z' }),
        muted
          ? h('path', { d: 'M10.2 6.2l3 3.6M13.2 6.2l-3 3.6' })
          : h('path', { d: 'M10.2 5.6c.9.7 1.4 1.5 1.4 2.4s-.5 1.7-1.4 2.4' }),
      )
    }

    function FooterAction(props) {
      return h(React.Fragment, null,
        h(Style),
        h('button', {
          type: 'button',
          className: 'dsh-ctf-footer-action',
          title: '进入 CTF 模式',
          onClick: enterMode,
        },
          h('span', { className: 'dsh-ctf-footer-glyph', 'aria-hidden': true }, '⚑'),
          props?.wide ? h('span', null, 'CTF 模式') : null,
        ),
      )
    }

    function RoleButton({ role, onOpen }) {
      if (!role?.sessionId) return null
      return h('button', {
        type: 'button',
        className: 'dsh-ctf-role',
        onClick: () => onOpen(role.sessionId),
        title: '打开这个会话',
      },
        h('span', { className: `dsh-ctf-dot is-${roleTone(role.status)}` }),
        h('span', { className: 'dsh-ctf-role-label' }, role.label),
        h('span', { className: 'dsh-ctf-role-status' }, roleLabel(role.status)),
      )
    }

    function svgIcon(size, ...children) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 16 16',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.5,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      }, ...children)
    }

    function FlagIcon({ size = 14 }) {
      return svgIcon(size, h('path', { d: 'M3.5 2.5v11' }), h('path', { d: 'M3.5 3.2h8l-1.8 2.8 1.8 2.8h-8' }))
    }
    function KeyIcon({ size = 13 }) {
      return svgIcon(size, h('circle', { cx: 5.5, cy: 8.5, r: 2.5 }), h('path', { d: 'M7.5 8.5H13.5M11.5 8.5v2M13 8.5v1.5' }))
    }
    function CloudIcon({ size = 13 }) {
      return svgIcon(size, h('path', { d: 'M4.5 11.8h7.2a2.5 2.5 0 0 0 .3-5 3.8 3.8 0 0 0-7.2-1A2.8 2.8 0 0 0 4.5 11.8z' }))
    }
    function ServerIcon({ size = 13 }) {
      return svgIcon(size, h('rect', { x: 2.5, y: 2.8, width: 11, height: 4, rx: 1 }), h('rect', { x: 2.5, y: 9.2, width: 11, height: 4, rx: 1 }), h('circle', { cx: 5, cy: 4.8, r: 0.6 }), h('circle', { cx: 5, cy: 11.2, r: 0.6 }))
    }
    function SlidersIcon({ size = 14 }) {
      return svgIcon(size, h('path', { d: 'M2.5 4.5h11M2.5 8h11M2.5 11.5h11' }), h('circle', { cx: 5.5, cy: 4.5, r: 1.4, fill: 'var(--dsw-alias-bg-base)' }), h('circle', { cx: 10.5, cy: 8, r: 1.4, fill: 'var(--dsw-alias-bg-base)' }), h('circle', { cx: 6.5, cy: 11.5, r: 1.4, fill: 'var(--dsw-alias-bg-base)' }))
    }
    function ContainerIcon({ size = 13 }) {
      return svgIcon(size, h('path', { d: 'M8 2.2L13 5v6l-5 2.8L3 11V5z' }), h('path', { d: 'M3 5l5 2.8L13 5M8 7.8v6' }))
    }
    function PanelIcon({ size = 14 }) {
      return svgIcon(size, h('rect', { x: 2.2, y: 2.8, width: 11.6, height: 10.4, rx: 1.6 }), h('path', { d: 'M6 2.8v10.4' }))
    }
    function PlusIcon({ size = 13 }) {
      return svgIcon(size, h('path', { d: 'M8 3.2v9.6M3.2 8h9.6' }))
    }
    function PlayIcon({ size = 11 }) {
      return svgIcon(size, h('path', { d: 'M4.5 3.3l7.5 4.7-7.5 4.7z', fill: 'currentColor', stroke: 'none' }))
    }
    function StopIcon({ size = 11 }) {
      return svgIcon(size, h('rect', { x: 4, y: 4, width: 8, height: 8, rx: 1.2, fill: 'currentColor', stroke: 'none' }))
    }
    function RefreshIcon({ size = 13 }) {
      return svgIcon(size, h('path', { d: 'M12.8 8a4.8 4.8 0 1 1-1.3-3.3' }), h('path', { d: 'M12.8 3.2v2.4h-2.4' }))
    }
    function SearchIcon({ size = 12 }) {
      return svgIcon(size, h('circle', { cx: 7, cy: 7, r: 4 }), h('path', { d: 'M10 10l3.2 3.2' }))
    }
    function ZapIcon({ size = 11 }) {
      return svgIcon(size, h('path', { d: 'M8.8 1.8L3.8 8.8h4L7.2 14.2l5-7h-4z' }))
    }
    function CopyIcon({ size = 11 }) {
      return svgIcon(size, h('rect', { x: 5.2, y: 5.2, width: 7.6, height: 7.6, rx: 1.2 }), h('path', { d: 'M3.2 10.6V4.4a1.2 1.2 0 0 1 1.2-1.2h6.2' }))
    }
    function CheckIcon({ size = 12 }) {
      return svgIcon(size, h('path', { d: 'M3.2 8.2l3 3 6.6-6.6' }))
    }
    function CloseIcon({ size = 12 }) {
      return svgIcon(size, h('path', { d: 'M4 4l8 8M12 4l-8 8' }))
    }
    function BookIcon({ size = 13 }) {
      return svgIcon(size, h('path', { d: 'M3 3.2h4a1.5 1.5 0 0 1 1.5 1.5v8.5A1.2 1.2 0 0 0 7.3 12H3zM13 3.2H9a1.5 1.5 0 0 0-1.5 1.5v8.5A1.2 1.2 0 0 1 8.7 12H13z' }))
    }
    function CpuIcon({ size = 13 }) {
      return svgIcon(size,
        h('rect', { x: 4.2, y: 4.2, width: 7.6, height: 7.6, rx: 1.2 }),
        h('rect', { x: 6.4, y: 6.4, width: 3.2, height: 3.2, rx: 0.4 }),
        h('path', { d: 'M6.5 2v2.2M9.5 2v2.2M6.5 11.8V14M9.5 11.8V14M2 6.5h2.2M2 9.5h2.2M11.8 6.5H14M11.8 9.5H14' }),
      )
    }
    function AlertTriangleIcon({ size = 12 }) {
      return svgIcon(size,
        h('path', { d: 'M8 2.4L14 13H2z' }),
        h('path', { d: 'M8 6.4v3.2M8 11.2h.01' }),
      )
    }
    function EditIcon({ size = 11 }) {
      return svgIcon(size,
        h('path', { d: 'M11.6 2.6l1.8 1.8-7.8 7.8-2.4.6.6-2.4z' }),
        h('path', { d: 'M10.2 4l1.8 1.8' }),
      )
    }
    function TrashIcon({ size = 11 }) {
      return svgIcon(size,
        h('path', { d: 'M2.8 4.4h10.4' }),
        h('path', { d: 'M6 4.4V2.8h4v1.6' }),
        h('path', { d: 'M4.4 4.4l.7 9h5.8l.7-9' }),
      )
    }
    function ConfirmButton({ label, confirmLabel = '确定？', className = 'dsh-ctf-btn dsh-ctf-btn-bad dsh-ctf-btn-subtle', disabled = false, title = '', onConfirm, icon = null }) {
      const [armed, setArmed] = useState(false)
      useEffect(() => {
        if (!armed) return undefined
        const t = window.setTimeout(() => setArmed(false), 4000)
        return () => window.clearTimeout(t)
      }, [armed])
      if (armed) {
        return h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px' } },
          h('button', {
            type: 'button',
            className: 'dsh-ctf-btn dsh-ctf-btn-bad dsh-ctf-btn-subtle',
            style: { fontWeight: 700 },
            disabled,
            onClick: (e) => { e.stopPropagation(); setArmed(false); void onConfirm?.() },
          }, confirmLabel),
          h('button', {
            type: 'button',
            className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
            disabled,
            onClick: (e) => { e.stopPropagation(); setArmed(false) },
          }, '取消'),
        )
      }
      return h('button', {
        type: 'button',
        className,
        disabled,
        title,
        onClick: (e) => { e.stopPropagation(); setArmed(true) },
      }, icon, label)
    }

    const EFFORT_LABELS = {
      off: '关闭',
      minimal: '极低',
      low: '低',
      medium: '中',
      high: '高',
      xhigh: '极高',
      max: '最高',
    }

    function formatEffortShort(id) {
      const k = String(id || '').trim().toLowerCase()
      if (!k) return '默认'
      return EFFORT_LABELS[k] || String(id).trim()
    }

    function formatEffortFull(ef) {
      if (!ef) return '默认'
      const id = typeof ef === 'string' ? ef.trim() : String(ef.id || '').trim()
      const name = typeof ef === 'object' && ef.name ? String(ef.name).trim() : id
      const short = EFFORT_LABELS[id.toLowerCase()]
      return short ? `${short} (${name})` : name
    }

    function formatModelCompact(sel) {
      if (!sel || !sel.model) return '跟随 DSH 默认'
      return sel.reasoningEffort ? `${sel.model} · 思考:${formatEffortShort(sel.reasoningEffort)}` : sel.model
    }

    function formatContextK(cw) {
      if (!Number.isFinite(Number(cw)) || Number(cw) <= 0) return ''
      const n = Number(cw)
      if (n >= 1000000) return `${Math.round(n / 10000) / 100}M`
      if (n >= 1000) return `${Math.round(n / 1000)}K`
      return String(n)
    }

    function CtfSidebar(props) {
      const state = useStoreState()
      const snap = state.snapshot
      const [statusFilter, setStatusFilter] = useState('all')
      const [searchQuery, setSearchQuery] = useState('')
      const [slotDraft, setSlotDraft] = useState('')
      const [batchBusy, setBatchBusy] = useState(false)
      const [effortBusy, setEffortBusy] = useState(false)
      const allChallenges = snap?.challenges ?? []
      const solvedCount = allChallenges.filter(c => c.status === 'solved').length
      const candidateCount = allChallenges.filter(c => c.status === 'candidate').length
      const runningCount = allChallenges.filter(c => c.status === 'solving' && c.solverRunning).length
      const stagedCount = allChallenges.filter(c => ['staged', 'paused', 'queued'].includes(c.status)).length
      const erroredCount = allChallenges.filter(c => c.modelError && c.status !== 'solved').length
      const platformNeedsRecover = Boolean(snap?.ctfImport?.modelError || snap?.ctfImport?.modelRetry)
      const startableCount = allChallenges.filter(c =>
        c.status !== 'solved' && c.status !== 'candidate'
        && (
          ['staged', 'paused', 'error'].includes(c.status)
          || (c.status === 'solving' && !c.solverRunning)
          || (c.status === 'waiting_remote' && c.needsRemote !== false && ['error', 'idle', 'stopped'].includes(c.container?.status || 'idle'))
        )
      ).length + (platformNeedsRecover ? 1 : 0)
      const stoppableCount = allChallenges.filter(c => ['solving', 'queued', 'creating'].includes(c.status)).length
      const modelSummary = snap?.models ?? null
      const modelErrorCount = Number(modelSummary?.errorCount ?? erroredCount)
      const effectiveSolverModel = modelSummary?.effective?.solver ?? modelSummary?.dshDefault ?? null
      const solverEfforts = modelSummary?.effectiveMeta?.solver?.reasoningEfforts ?? []
      const solverDefaultEffort = modelSummary?.effectiveMeta?.solver?.defaultReasoningEffort ?? ''
      const activeSolverEffort = effectiveSolverModel?.reasoningEffort || solverDefaultEffort || ''
      const switchQuickEffort = async (effortId) => {
        if (effortBusy || effortId === activeSolverEffort) return
        setEffortBusy(true)
        try {
          const res = await api('/models/reasoning-effort', {
            method: 'POST',
            body: { reasoningEffort: effortId, target: 'all', syncDshDefault: true },
          })
          acceptSnapshot(res)
          addToast(`已切换思考等级：${formatEffortShort(effortId)}`, 'success')
        } catch (err) {
          addToast(err?.message ?? String(err), 'warn')
        } finally {
          setEffortBusy(false)
        }
      }
      const watchActive = Boolean(snap?.baidu?.watch?.active)
      const maxSlots = Math.max(0, Math.floor(Number(snap?.settings?.maxActiveContainers ?? 1)))
      const platformQuotaLimit = Number(snap?.ctfImport?.platformQuotaLimit || 0) || null
      const platformModelPaused = Boolean(snap?.ctfImport?.platformModelPaused)
      const activeContainerIds = snap?.ctfImport?.activeContainers ?? []
      const effectiveActive = Number(snap?.ctfImport?.effectiveActiveCount ?? activeContainerIds.length)
      const containerQueueCount = Number(snap?.ctfImport?.containerQueueCount ?? 0)
      const adapter = snap?.ctfImport?.adapter ?? null
      const fastReady = Boolean(adapter?.fastSubmitReady || adapter?.fastContainerStartReady)
      const hasImport = Boolean(snap?.ctfImport?.sessionId)
      const importBusy = ['platform', 'importing'].includes(snap?.ctfImport?.phase)
      const agent0Status = snap?.ctfImport?.roleStatus || 'idle'
      const agent0Tone = snap?.ctfImport?.modelError ? 'error' : roleTone(agent0Status)
      const agent0StatusText = snap?.ctfImport?.modelError
        ? '模型异常'
        : (agent0Status === 'running' ? '运行中' : (agent0Status === 'done' ? '已就绪' : (roleLabel(agent0Status) || '待命')))
      let agent0Host = adapter?.platformFamily || '平台已接入'
      if (snap?.ctfImport?.platform?.url) {
        try { agent0Host = new URL(snap.ctfImport.platform.url).host || agent0Host } catch { /* keep fallback */ }
      }
      const agent0ModelText = formatModelCompact(snap?.ctfImport?.currentModel || modelSummary?.effective?.platform || effectiveSolverModel)
      useEffect(() => { setSlotDraft(String(maxSlots)) }, [maxSlots])
      useEffect(() => {
        if (statusFilter === 'errored' && erroredCount === 0) setStatusFilter('all')
        else if (statusFilter === 'staged' && stagedCount === 0) setStatusFilter('all')
      }, [statusFilter, erroredCount, stagedCount])
      const commitSlots = (val) => {
        const parsed = Math.max(0, Math.min(99, Math.floor(Number(val))))
        if (!Number.isFinite(parsed)) { setSlotDraft(String(maxSlots)); return }
        setSlotDraft(String(parsed))
        if (parsed !== maxSlots) void updateSettingsApi({ maxActiveContainers: parsed })
      }
      const runBatchStart = async () => {
        if (batchBusy) return
        setBatchBusy(true)
        try {
          const res = await api('/challenge/start-all', { method: 'POST', body: {} })
          acceptSnapshot(res)
          const started = Number(res.started || 0)
          const queued = Number(res.queued || 0)
          const requeued = Number(res.requeuedContainers || 0)
          const platResumed = Boolean(res.platformResumed)
          const extras = []
          if (queued) extras.push(`排队 ${queued} 题`)
          if (requeued) extras.push(`重排容器 ${requeued} 个`)
          if (platResumed) extras.push('已恢复 agent0 主控')
          addToast(
            started > 0 || extras.length > 0
              ? `已一键启动 ${started} 题${extras.length ? `（${extras.join('，')}）` : ''}`
              : '没有待启动或待续跑的题目',
            started > 0 || requeued > 0 || platResumed ? 'info' : 'warn',
          )
        } catch (e) {
          addToast(e.message, 'warn')
        } finally {
          setBatchBusy(false)
        }
      }
      const runBatchStop = async () => {
        if (batchBusy) return
        setBatchBusy(true)
        try {
          const res = await api('/challenge/stop-all', { method: 'POST', body: {} })
          acceptSnapshot(res)
          const stopped = Number(res.stopped || 0)
          addToast(stopped > 0 ? `已一键结束 ${stopped} 题` : '当前没有运行中的题目', 'info')
        } catch (e) {
          addToast(e.message, 'warn')
        } finally {
          setBatchBusy(false)
        }
      }
      const activeChList = activeContainerIds
        .map(id => allChallenges.find(c => c.id === id))
        .filter(Boolean)
      const q = searchQuery.trim().toLowerCase()
      const visibleChallenges = allChallenges.filter((c) => {
        if (statusFilter === 'candidate' && c.status !== 'candidate') return false
        if (statusFilter === 'running' && !(c.status === 'solving' && c.solverRunning)) return false
        if (statusFilter === 'staged' && !['staged', 'paused', 'queued'].includes(c.status)) return false
        if (statusFilter === 'errored' && !(c.modelError && c.status !== 'solved')) return false
        if (statusFilter === 'solved' && c.status !== 'solved') return false
        if (q && !`${c.title} ${c.category} ${(c.preferredSkills || []).join(' ')}`.toLowerCase().includes(q)) return false
        return true
      })
      const theory = snap?.theory
      const report = snap?.report
      if (!state.active) return null
      if (props?.collapsed) {
        return h('aside', { className: 'dsh-ctf-sidebar is-collapsed' },
          h(Style),
          h('button', {
            type: 'button',
            className: 'dsh-ctf-collapsed-btn',
            title: '展开 CTF 导航',
            onClick: () => { try { runtimeCtx.layout?.toggleSidebar?.() } catch { /* ignore */ } },
          }, h(FlagIcon, { size: 16 })),
        )
      }
      return h('aside', { className: 'dsh-ctf-sidebar' },
        h(Style),
        h('div', { className: 'dsh-ctf-sidebar-head' },
          h('div', { className: 'dsh-ctf-head-row' },
            h('div', { className: 'dsh-ctf-head-title-wrap' },
              h('span', { className: 'dsh-ctf-brand-mark', 'aria-hidden': true }, h(FlagIcon, { size: 15 })),
              h('span', { className: 'dsh-ctf-title' }, 'CTF 工作台'),
              snap?.initialized ? h('span', { className: 'dsh-ctf-head-counter', title: `已解 ${solvedCount} / 共 ${allChallenges.length}` }, `${solvedCount}/${allChallenges.length}`) : null,
            ),
            h('div', { className: 'dsh-ctf-head-icons' },
              h('button', {
                type: 'button',
                className: `dsh-ctf-icon-btn${modelErrorCount > 0 ? ' is-warn' : ''}`,
                title: modelErrorCount > 0 ? `DSH 模型调控（${modelErrorCount} 个异常）` : 'DSH 模型调控与思考等级',
                'aria-label': 'DSH 模型调控',
                onClick: () => openDialog({ type: 'models' }),
              }, h(CpuIcon, { size: 15 })),
              h('button', {
                type: 'button',
                className: `dsh-ctf-icon-btn${state.filePanel ? ' is-active' : ''}`,
                disabled: !snap?.initialized,
                title: '目录与 WP 侧栏',
                'aria-label': '目录与 WP 侧栏',
                onClick: () => toggleFilePanel(),
              }, h(PanelIcon, { size: 15 })),
              h('button', {
                type: 'button',
                className: 'dsh-ctf-icon-btn',
                disabled: !snap?.initialized,
                title: '自动化、并发与引擎设置',
                'aria-label': 'CTF 设置',
                onClick: () => openDialog({ type: 'settings' }),
              }, h(SlidersIcon, { size: 15 })),
            ),
          ),
          snap?.initialized
            ? h('div', { className: 'dsh-ctf-primary-row' },
                hasImport
                  ? h('button', {
                      type: 'button',
                      className: 'dsh-ctf-bar-btn is-main',
                      disabled: importBusy,
                      title: '检查平台新题（点击右侧圆点可打开 agent0 会话）',
                      onClick: () => { void syncChallengeImport() },
                    },
                      h('span', { className: `dsh-ctf-dot is-${roleTone(snap.ctfImport.roleStatus || 'idle')}` }),
                      h('span', null, importBusy ? '检查中…' : '检查新题'),
                      fastReady ? h('span', { className: 'dsh-ctf-inline-zap', title: `直连适配器（${adapter?.platformFamily || 'generic'}）` }, h(ZapIcon, { size: 10 })) : null,
                    )
                  : h('button', {
                      type: 'button',
                      className: 'dsh-ctf-bar-btn is-primary',
                      onClick: () => openDialog({ type: 'challenge-import' }),
                    }, h(RefreshIcon, { size: 13 }), h('span', null, '接入平台')),
                h('button', {
                  type: 'button',
                  className: 'dsh-ctf-bar-btn',
                  title: '新增实战题',
                  onClick: () => openDialog({ type: 'new-challenge' }),
                }, h(PlusIcon, { size: 13 }), h('span', null, '新题')),
              )
            : null,
          (snap?.initialized && allChallenges.length > 0)
            ? h('div', { className: 'dsh-ctf-batch-row' },
                h('button', {
                  type: 'button',
                  className: `dsh-ctf-batch-btn${startableCount > 0 ? ' is-start' : ''}`,
                  disabled: batchBusy || startableCount === 0,
                  title: '一键启动/续跑所有未完成且未在运行的题目（含模型报错中断题）',
                  onClick: () => { void runBatchStart() },
                }, h(PlayIcon, { size: 10 }), h('span', null, startableCount > 0 ? `一键开始 (${startableCount})` : '一键开始')),
                h('button', {
                  type: 'button',
                  className: `dsh-ctf-batch-btn${stoppableCount > 0 ? ' is-stop' : ''}`,
                  disabled: batchBusy || stoppableCount === 0,
                  title: '一键暂停所有正在运行或排队中的解题会话',
                  onClick: () => { void runBatchStop() },
                }, h(StopIcon, { size: 10 }), h('span', null, stoppableCount > 0 ? `一键结束 (${stoppableCount})` : '一键结束')),
              )
            : null,
          snap?.initialized
            ? h('button', {
                type: 'button',
                className: `dsh-ctf-model-strip${modelErrorCount > 0 ? ' is-error' : ''}`,
                title: effectiveSolverModel
                  ? `当前主控模型：${effectiveSolverModel.provider} / ${effectiveSolverModel.model}${effectiveSolverModel.reasoningEffort ? ` · 思考:${formatEffortFull(effectiveSolverModel.reasoningEffort)}` : ''}（点击直读 DSH 模型并调控）`
                  : '点击读取 DSH 已配置模型并调控',
                onClick: () => openDialog({ type: 'models' }),
              },
                h('span', { className: 'dsh-ctf-model-left' },
                  modelErrorCount > 0 ? h(AlertTriangleIcon, { size: 12 }) : h(CpuIcon, { size: 12 }),
                  h('span', { className: 'dsh-ctf-model-name' }, effectiveSolverModel?.model || '跟随 DSH 默认'),
                  effectiveSolverModel?.reasoningEffort
                    ? h('span', { className: 'dsh-ctf-eff-pill', title: `思考推理等级：${formatEffortFull(effectiveSolverModel.reasoningEffort)}` }, `思考:${formatEffortShort(effectiveSolverModel.reasoningEffort)}`)
                    : null,
                ),
                h('span', { className: `dsh-ctf-model-badge${modelErrorCount > 0 ? ' is-error' : ''}` },
                  modelErrorCount > 0 ? `异常 ${modelErrorCount} · 切换` : '调控'),
              )
            : null,
          (snap?.initialized && solverEfforts.length >= 2)
            ? h('div', { className: 'dsh-ctf-effort-quickbar', role: 'group', 'aria-label': '快捷思考等级' },
                h('span', { className: 'dsh-ctf-effort-qlabel' }, '思考'),
                ...solverEfforts.map(ef =>
                  h('button', {
                    key: ef.id,
                    type: 'button',
                    disabled: effortBusy,
                    className: `dsh-ctf-effort-qbtn${activeSolverEffort === ef.id ? ' is-on' : ''}`,
                    title: ef.description || formatEffortFull(ef),
                    onClick: () => { void switchQuickEffort(ef.id) },
                  }, formatEffortShort(ef.id)),
                ),
              )
            : null,
          snap?.initialized
            ? h('div', { className: 'dsh-ctf-slot-strip' },
                h('div', { className: 'dsh-ctf-slot-left', title: platformQuotaLimit ? `平台硬上限 ${platformQuotaLimit} 个并发场景（调度器已自动钳位）` : '' },
                  h('span', { className: 'dsh-ctf-slot-icon' }, h(ContainerIcon, { size: 13 })),
                  h('span', { className: 'dsh-ctf-slot-label' }, `容器 ${effectiveActive}/${maxSlots === 0 ? '∞' : maxSlots}`),
                  (platformQuotaLimit && (maxSlots === 0 || platformQuotaLimit < maxSlots))
                    ? h('span', { className: 'dsh-ctf-slot-q', title: `平台硬上限 ${platformQuotaLimit} 个场景` }, `限${platformQuotaLimit}`)
                    : null,
                  containerQueueCount > 0 ? h('span', { className: 'dsh-ctf-slot-q' }, `排${containerQueueCount}`) : null,
                  platformModelPaused ? h('span', { className: 'dsh-ctf-slot-q', title: 'agent0 主控因模型异常或冷却暂停，待恢复后继续' }, '主控暂停') : null,
                ),
                h('div', { className: 'dsh-ctf-slot-stepper' },
                  h('button', { type: 'button', className: 'dsh-ctf-step-btn', title: '减少容器槽', onClick: () => commitSlots(Math.max(0, maxSlots - 1)) }, '−'),
                  h('input', {
                    type: 'number',
                    min: 0,
                    max: 99,
                    className: 'dsh-ctf-step-input',
                    value: slotDraft,
                    'aria-label': '最大同时容器槽数',
                    onChange: e => setSlotDraft(e.target.value),
                    onBlur: e => commitSlots(e.target.value),
                    onKeyDown: e => { if (e.key === 'Enter') e.currentTarget.blur() },
                  }),
                  h('button', { type: 'button', className: 'dsh-ctf-step-btn', title: '增加容器槽', onClick: () => commitSlots(Math.min(99, maxSlots + 1)) }, '+'),
                  h('button', {
                    type: 'button',
                    className: `dsh-ctf-step-inf${maxSlots === 0 ? ' is-on' : ''}`,
                    title: '切换不限容器槽',
                    onClick: () => commitSlots(maxSlots === 0 ? 2 : 0),
                  }, '∞'),
                ),
              )
            : null,
          (snap?.initialized && hasImport)
            ? h('div', { className: 'dsh-ctf-slot-strip', style: { gap: '4px' } },
                h('select', {
                  className: 'dsh-ctf-container-mode-sel',
                  value: snap.settings?.containerMode || (snap.settings?.autoManageContainers === false ? 'sync_only' : 'auto'),
                  title: '容器调度模式：自动轮转 / 人工开环境·一键同步 / 纯手动',
                  onChange: e => { void updateSettingsApi({ containerMode: e.target.value }) },
                },
                  h('option', { value: 'auto' }, '容器: 自动轮转'),
                  h('option', { value: 'sync_only' }, '容器: 仅同步(防抢)'),
                  h('option', { value: 'manual' }, '容器: 纯手动'),
                ),
                h('button', {
                  type: 'button',
                  className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                  style: { height: '22px', padding: '0 7px', fontSize: '10.5px', flexShrink: 0 },
                  title: '只读同步平台实时在线环境并唤醒对应解题会话（不会开关任何容器）',
                  onClick: () => {
                    void api('/challenge/containers/sync-live', { method: 'POST', body: {} })
                      .then((d) => { acceptSnapshot(d); addToast('已请求 agent0 只读同步平台在线环境', 'info') })
                      .catch((e) => addToast(e.message, 'warn'))
                  },
                }, h(RefreshIcon, { size: 10 }), '同步在线'),
              )
            : null,
          (snap?.initialized && activeChList.length > 0)
            ? h('div', { className: 'dsh-ctf-active-chips' },
                ...activeChList.map(ch => h('span', { key: ch.id, className: 'dsh-ctf-active-chip', title: ch.container?.endpoint || ch.title },
                  h('span', { className: 'dsh-ctf-dot is-run' }),
                  h('span', { className: 'dsh-ctf-active-chip-name' }, ch.title),
                  ch.container?.startedAt ? h('span', { className: 'dsh-ctf-active-chip-time' }, formatElapsedShort(ch.container.startedAt)) : null,
                  h('button', {
                    type: 'button',
                    className: 'dsh-ctf-active-chip-stop',
                    title: '关闭并轮转下一个容器',
                    onClick: () => {
                      void api('/challenge/container', { method: 'POST', body: { challengeId: ch.id, action: 'stop', reason: '用户手动释放容器槽位轮转' } })
                        .then(acceptSnapshot)
                        .catch(e => addToast(e.message, 'warn'))
                    },
                  }, h(CloseIcon, { size: 9 })),
                )),
              )
            : null,
          (snap?.initialized && allChallenges.length > 0)
            ? h('div', { className: 'dsh-ctf-seg-bar', role: 'tablist' },
                h('button', { type: 'button', className: `dsh-ctf-seg-btn${statusFilter === 'all' ? ' is-on' : ''}`, onClick: () => setStatusFilter('all') }, `全部 ${allChallenges.length}`),
                stagedCount > 0
                  ? h('button', { type: 'button', className: `dsh-ctf-seg-btn${statusFilter === 'staged' ? ' is-on' : ''}`, onClick: () => setStatusFilter('staged') }, `待调 ${stagedCount}`)
                  : null,
                erroredCount > 0
                  ? h('button', { type: 'button', className: `dsh-ctf-seg-btn is-err${statusFilter === 'errored' ? ' is-on' : ''}`, onClick: () => setStatusFilter('errored') }, `异常 ${erroredCount}`)
                  : null,
                h('button', { type: 'button', className: `dsh-ctf-seg-btn${statusFilter === 'candidate' ? ' is-on' : ''}`, onClick: () => setStatusFilter('candidate') }, `待验 ${candidateCount}`),
                h('button', { type: 'button', className: `dsh-ctf-seg-btn${statusFilter === 'running' ? ' is-on' : ''}`, onClick: () => setStatusFilter('running') }, `解题 ${runningCount}`),
                h('button', { type: 'button', className: `dsh-ctf-seg-btn${statusFilter === 'solved' ? ' is-on' : ''}`, onClick: () => setStatusFilter('solved') }, `已解 ${solvedCount}`),
              )
            : null,
          (snap?.initialized && allChallenges.length >= 5)
            ? h('div', { className: 'dsh-ctf-search-wrap' },
                h('span', { className: 'dsh-ctf-search-icon', 'aria-hidden': true }, h(SearchIcon, { size: 12 })),
                h('input', {
                  type: 'text',
                  className: 'dsh-ctf-search-input',
                  value: searchQuery,
                  onChange: e => setSearchQuery(e.target.value),
                  placeholder: '搜索题名或方向…',
                }),
                searchQuery
                  ? h('button', { type: 'button', className: 'dsh-ctf-search-clear', onClick: () => setSearchQuery('') }, h(CloseIcon, { size: 10 }))
                  : null,
              )
            : null,
        ),
        !snap?.initialized
          ? h('div', { className: 'dsh-ctf-sidebar-empty' },
              state.loading ? h('p', { className: 'dsh-ctf-muted' }, '正在读取状态…') : h(React.Fragment, null,
                h('p', { className: 'dsh-ctf-muted' }, '还没有初始化 CTF 工作区。'),
                state.error ? h('div', { className: 'dsh-ctf-inline-error' }, state.error) : null,
                h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-full', onClick: () => openDialog({ type: 'init' }) }, '选择根目录并初始化'),
              ))
          : h('div', { className: 'dsh-ctf-sidebar-scroll' },
              state.error ? h('div', { className: 'dsh-ctf-inline-error' }, state.error) : null,
              watchActive
                ? h('div', { className: 'dsh-ctf-watch-banner' },
                    h('span', { className: 'dsh-ctf-watch-text', title: snap.baidu.watch.challengeTitle }, `监听网盘：${snap.baidu.watch.challengeTitle}`),
                    h('button', { type: 'button', className: 'dsh-ctf-mini-copy', onClick: () => { void stopBaiduWatch() } }, '停止'),
                  )
                : null,
              snap.ctfImport?.error
                ? h('div', { className: 'dsh-ctf-inline-error' }, snap.ctfImport.error)
                : null,
              (snap.ctfImport && !snap.ctfImport.finished && snap.ctfImport.roleStatus !== 'running')
                ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle dsh-ctf-full', style: { marginBottom: '6px' }, onClick: () => { void retryChallengeImport() } }, '重试拉题')
                : null,
              (() => {
                const tel = snap.compute?.telemetry
                if (!tel) return null
                const pMap = { auto: '自动', eco: '节能', balanced: '均衡', turbo: '极速' }
                const pLabel = pMap[tel.perfProfile] || '自动'
                const tone = tel.pressure === 'critical' ? 'is-crit' : (tel.pressure === 'high' ? 'is-high' : (tel.pressure === 'elevated' ? 'is-elev' : 'is-ok'))
                const showOffload = Boolean(tel.offloadRecommended && snap.compute?.remoteExecEnabled !== false && snap.compute?.defaultRemoteNodeId)
                return h('button', {
                  type: 'button',
                  className: `dsh-ctf-perf-bar ${tone}`,
                  onClick: () => openDialog({ type: 'compute' }),
                  title: `动态资源调控：${tel.pressureLabel} | RAM 剩余 ${tel.freeRamGb}/${tel.totalRamGb} GB (${tel.ramLoadPct}%) | 本地工具线程 ${tel.effectiveLocalWorkers} | 点击调整档位与算力卸载`,
                },
                  h('span', { className: 'dsh-ctf-perf-left' },
                    h('span', { className: `dsh-ctf-perf-dot ${tone}` }),
                    h('span', null, `RAM ${tel.freeRamGb}G (${tel.ramLoadPct}%)`),
                  ),
                  h('span', { className: 'dsh-ctf-perf-right' },
                    showOffload ? h('span', { className: 'dsh-ctf-perf-offload' }, '→Win162') : null,
                    h('span', { className: 'dsh-ctf-perf-mode' }, pLabel),
                  ),
                )
              })(),
              hasImport
                ? h('div', { className: 'dsh-ctf-agent0-wrap' },
                    h('button', {
                      type: 'button',
                      className: `dsh-ctf-agent0-card is-${agent0Tone}`,
                      onClick: () => openSession(snap.ctfImport.sessionId),
                      title: '点击打开 Agent0 平台主控会话',
                    },
                      h('div', { className: 'dsh-ctf-agent0-top' },
                        h('span', { className: 'dsh-ctf-agent0-title-group' },
                          h('span', { className: `dsh-ctf-dot is-lg is-${agent0Tone}` }),
                          h('span', { className: 'dsh-ctf-agent0-title' }, 'Agent0 平台主控'),
                        ),
                        h('span', { className: 'dsh-ctf-agent0-state-group' },
                          h('span', { className: `dsh-ctf-agent0-badge is-${agent0Tone}` }, agent0StatusText),
                          h('span', { className: 'dsh-ctf-agent0-arrow', 'aria-hidden': true }, '›'),
                        ),
                      ),
                      h('div', { className: 'dsh-ctf-agent0-sub' },
                        h('span', { className: 'dsh-ctf-agent0-host', title: agent0Host }, agent0Host),
                        fastReady
                          ? h('span', { className: 'dsh-ctf-agent0-fast', title: `直连适配器（${adapter?.platformFamily || 'generic'}）` }, h(ZapIcon, { size: 10 }), '直连')
                          : null,
                        h('span', { className: 'dsh-ctf-agent0-model', title: agent0ModelText }, agent0ModelText),
                      ),
                      (snap.ctfImport?.queueCount > 0 || snap.ctfImport?.submittingChallengeId || containerQueueCount > 0 || snap.settings?.contestFlagFormat)
                        ? h('div', { className: 'dsh-ctf-agent0-pills' },
                            snap.ctfImport?.queueCount > 0
                              ? h('span', { className: 'dsh-ctf-meta-pill' }, `待交 ${snap.ctfImport.queueCount}`)
                              : null,
                            snap.ctfImport?.submittingChallengeId
                              ? h('span', { className: 'dsh-ctf-meta-pill is-run' }, snap.ctfImport.submittingManual ? '手动提交中' : '提交中')
                              : null,
                            containerQueueCount > 0
                              ? h('span', { className: 'dsh-ctf-meta-pill' }, `容器排 ${containerQueueCount}`)
                              : null,
                            snap.settings?.contestFlagFormat
                              ? h('span', { className: 'dsh-ctf-meta-pill', title: '本场 Flag 格式' }, `Flag: ${snap.settings.contestFlagFormat}`)
                              : null,
                          )
                        : null,
                    ),
                    snap.ctfImport?.modelError
                      ? h('button', {
                          type: 'button',
                          className: 'dsh-ctf-agent0-errbtn',
                          title: snap.ctfImport.modelError.shortMessage || 'Agent0 模型异常',
                          onClick: () => openDialog({ type: 'models' }),
                        }, h(AlertTriangleIcon, { size: 12 }), 'Agent0 模型异常 · 点击切换模型')
                      : null,
                  )
                : ((snap.ctfImport?.queueCount > 0 || snap.ctfImport?.submittingChallengeId || snap.settings?.contestFlagFormat)
                    ? h('div', { className: 'dsh-ctf-meta-strip' },
                        snap.ctfImport?.queueCount > 0
                          ? h('span', { className: 'dsh-ctf-meta-pill' }, `待交 ${snap.ctfImport.queueCount}`)
                          : null,
                        snap.ctfImport?.submittingChallengeId
                          ? h('span', { className: 'dsh-ctf-meta-pill is-run' }, snap.ctfImport.submittingManual ? '手动提交中' : '提交中')
                          : null,
                        snap.settings?.contestFlagFormat
                          ? h('span', { className: 'dsh-ctf-meta-pill', title: '本场 Flag 格式' }, snap.settings.contestFlagFormat)
                          : null,
                      )
                    : null),
              allChallenges.length === 0
                ? h('div', { className: 'dsh-ctf-muted dsh-ctf-empty' }, '还没有实战题，点击上方「接入平台」或「新题」开始。')
                : visibleChallenges.length === 0
                  ? h('div', { className: 'dsh-ctf-muted dsh-ctf-empty' }, '当前筛选条件下没有匹配题目。')
                : (snap.categories ?? []).filter(category => visibleChallenges.some(c => c.category === category))
                    .concat(visibleChallenges.some(c => !(snap.categories ?? []).includes(c.category)) ? [UNLISTED_CATEGORY] : [])
                    .map(category => {
                      const isUnlisted = category === UNLISTED_CATEGORY
                      const items = visibleChallenges.filter(c => isUnlisted
                        ? !(snap.categories ?? []).includes(c.category)
                        : c.category === category)
                      if (!items.length) return null
                      const anyRunning = items.some(item => item.solverRunning)
                      const anyCandidates = items.some(item => item.status === 'candidate')
                      return h(CollapsibleGroup, {
                        key: category,
                        id: `category:${category}`,
                        root: snap.root,
                        title: isUnlisted ? '其他方向' : category,
                        count: items.length,
                        tone: anyRunning ? 'run' : anyCandidates ? 'warn' : null,
                      },
                        ...items.map(challenge => {
                          const tone = challengeTone(challenge)
                          const shownFlag = challenge.status === 'solved' ? challenge.finalFlag : challenge.candidateFlag
                          const hasCloud = (challenge.cloudLinks ?? []).length > 0
                          return h('div', { key: challenge.id, className: `dsh-ctf-challenge is-${tone}` },
                            h('div', { className: 'dsh-ctf-challenge-top' },
                              h('button', {
                                type: 'button',
                                className: 'dsh-ctf-challenge-main',
                                disabled: !challenge.solverSessionId,
                                title: '打开解题会话',
                                onClick: () => openSession(challenge.solverSessionId),
                              },
                                h('span', { className: 'dsh-ctf-challenge-title' }, challenge.title),
                                h('span', { className: 'dsh-ctf-challenge-meta' },
                                  h('span', { className: 'dsh-ctf-stage' }, challengeStage(challenge)),
                                  (challenge.modelError && challenge.status !== 'solved')
                                    ? h('span', { className: 'dsh-ctf-tag is-error', title: challenge.modelError.shortMessage || '模型异常' }, '模型异常')
                                    : null,
                                  challenge.excludeFromAuto ? h('span', { className: 'dsh-ctf-tag', title: '已冻结，一键开始与自动容器调度会跳过本题' }, '冻结') : null,
                                  challenge.container?.status === 'running' ? h('span', { className: 'dsh-ctf-tag is-cloud' }, '容器') : null,
                                  hasCloud ? h('span', { className: 'dsh-ctf-tag is-cloud' }, '网盘') : null,
                                  challenge.preferredSkills?.[0] ? h('span', { className: 'dsh-ctf-tag is-skill' }, challenge.preferredSkills[0]) : null,
                                ),
                              ),
                              h('div', { className: 'dsh-ctf-row-actions' },
                                (
                                  ['staged', 'paused', 'error'].includes(challenge.status)
                                  || (challenge.status === 'solving' && !challenge.solverRunning)
                                  || (Boolean(challenge.modelError) && challenge.status !== 'solved' && challenge.status !== 'candidate')
                                )
                                  ? h('button', {
                                      type: 'button',
                                      className: 'dsh-ctf-row-btn',
                                      title: challenge.modelError ? '续跑本题（或点 ⋯ 切换模型）' : '启动/续跑本题独立 Agent',
                                      onClick: (e) => { e.stopPropagation(); void api('/challenge/start', { method: 'POST', body: { challengeId: challenge.id } }).then(acceptSnapshot).catch(err => addToast(err.message, 'warn')) },
                                    }, h(PlayIcon, { size: 10 }))
                                  : (challenge.status === 'solving' && challenge.solverRunning
                                      ? h('button', {
                                          type: 'button',
                                          className: 'dsh-ctf-row-btn',
                                          title: '暂停本题 Agent',
                                          onClick: (e) => { e.stopPropagation(); void api('/challenge/stop', { method: 'POST', body: { challengeId: challenge.id } }).then(acceptSnapshot).catch(err => addToast(err.message, 'warn')) },
                                        }, h(StopIcon, { size: 10 }))
                                      : null),
                                h('button', {
                                  type: 'button',
                                  className: 'dsh-ctf-row-btn',
                                  title: '修改或删除题目',
                                  onClick: (e) => { e.stopPropagation(); openChallengeDialog(challenge.id, true) },
                                }, h(EditIcon, { size: 10 })),
                                h('button', {
                                  type: 'button',
                                  className: 'dsh-ctf-detail-btn',
                                  title: '题目详情与手动调节',
                                  onClick: () => openChallengeDialog(challenge.id, false),
                                }, '⋯'),
                              ),
                            ),
                            shownFlag
                              ? h('div', { className: 'dsh-ctf-inline-flag' },
                                  h('code', { title: shownFlag }, shownFlag),
                                  h('button', {
                                    type: 'button',
                                    className: 'dsh-ctf-mini-copy',
                                    title: '复制 Flag',
                                    onClick: async (event) => {
                                      event.stopPropagation()
                                      const ok = await copyTextSafe(shownFlag)
                                      addToast(ok ? 'flag 已复制' : '复制失败，请手动选中复制', ok ? 'info' : 'warn')
                                    },
                                  }, h(CopyIcon, { size: 10 })),
                                )
                              : null,
                          )
                        }),
                      )
                    }),
            ),
        h('div', { className: 'dsh-ctf-dock' },
          snap?.initialized
            ? h('div', { className: 'dsh-ctf-submodes' },
                h('button', {
                  type: 'button',
                  className: 'dsh-ctf-submode-btn',
                  onClick: () => theory?.roles?.[0]?.sessionId ? openSession(theory.roles[0].sessionId) : openDialog({ type: 'theory' }),
                  title: theory ? `理论题：${phaseLabelTheory(theory.phase)}` : '接入理论题平台',
                }, h(BookIcon, { size: 12 }), h('span', null, theory ? `理论·${phaseLabelTheory(theory.phase)}` : '理论题')),
                h('button', {
                  type: 'button',
                  className: 'dsh-ctf-submode-btn',
                  disabled: !report && solvedCount === 0,
                  onClick: () => report?.outputs?.md ? void revealPath(report.outputs.md) : openDialog({ type: 'report' }),
                  title: report ? `总WP：${phaseLabelReport(report.phase)}` : '上传模板生成总题解',
                }, h(FileLeafIcon), h('span', null, report ? `总WP·${phaseLabelReport(report.phase)}` : '总题解')),
              )
            : null,
          h('div', { className: 'dsh-ctf-util-grid' },
            h('button', { type: 'button', className: 'dsh-ctf-util-btn', onClick: () => openDialog({ type: 'vault' }), title: '加密账号托管库' }, h(KeyIcon, { size: 12 }), h('span', null, '托管')),
            h('button', { type: 'button', className: `dsh-ctf-util-btn${watchActive ? ' is-active' : ''}`, onClick: () => openDialog({ type: 'baidu' }), title: '网盘附件联动' }, h(CloudIcon, { size: 12 }), h('span', null, '网盘')),
            h('button', { type: 'button', className: 'dsh-ctf-util-btn', onClick: () => openDialog({ type: 'compute' }), title: 'WSL-Kali 与远程服务器' }, h(ServerIcon, { size: 12 }), h('span', null, '算力')),
            h('button', { type: 'button', className: 'dsh-ctf-util-btn', disabled: !snap?.initialized, onClick: () => openDialog({ type: 'settings' }), title: '自动化、并发与引擎设置' }, h(SlidersIcon, { size: 12 }), h('span', null, '设置')),
          ),
          h('div', { className: 'dsh-ctf-sidebar-foot' },
            h('button', {
              type: 'button',
              className: 'dsh-ctf-sound-btn',
              title: state.sound ? '关闭提示音' : '开启提示音',
              'aria-pressed': Boolean(state.sound),
              onClick: () => {
                const next = !state.sound
                persistSound(next)
                setStore({ sound: next })
              },
            }, h(SoundIcon, { muted: !state.sound })),
            h('button', { type: 'button', className: 'dsh-ctf-exit-btn', title: snap?.root || '更换 CTF 根目录', onClick: () => openDialog({ type: 'reset' }) }, '根目录'),
            h('button', { type: 'button', className: 'dsh-ctf-exit-btn', title: '退出 CTF 模式 (Esc)', onClick: exitMode }, '退出'),
          ),
        ),
      )
    }

    function ModelSelectorRow({ catalog, value, onChange, allowDefault = false, defaultLabel = '跟随 DSH 默认', disabled = false, hideEffortSelect = false }) {
      const providers = catalog?.providers ?? []
      const flatModels = catalog?.flatModels ?? []
      const curKey = value?.provider && value?.model ? `${value.provider}::${value.model}` : ''
      const curMeta = flatModels.find(m => `${m.provider}::${m.id}` === curKey) || null
      const efforts = curMeta?.reasoningEfforts ?? []
      const hasKnownMissing = Boolean(curKey && !curMeta && flatModels.length > 0)
      const curEffort = value?.reasoningEffort || ''
      const effortMissingInList = Boolean(curEffort && !efforts.some(e => e.id === curEffort))

      const handleModelChange = (raw) => {
        if (!raw) { onChange(null); return }
        const sep = raw.indexOf('::')
        if (sep <= 0) return
        const provider = raw.slice(0, sep)
        const model = raw.slice(sep + 2)
        const meta = flatModels.find(m => m.provider === provider && m.id === model)
        const prevEff = value?.reasoningEffort || ''
        const metaEffs = meta?.reasoningEfforts ?? []
        const nextEff = metaEffs.some(e => e.id === prevEff)
          ? prevEff
          : (meta?.defaultReasoningEffort || (metaEffs[metaEffs.length - 1]?.id ?? ''))
        onChange(nextEff ? { provider, model, reasoningEffort: nextEff } : { provider, model })
      }

      const handleEffortChange = (eff) => {
        if (!value?.provider || !value?.model) return
        onChange(eff ? { provider: value.provider, model: value.model, reasoningEffort: eff } : { provider: value.provider, model: value.model })
      }

      return h('div', { className: 'dsh-ctf-model-sel-row' },
        h('select', {
          className: 'dsh-ctf-model-sel-main',
          disabled,
          value: curKey,
          onChange: e => handleModelChange(e.target.value),
        },
          allowDefault ? h('option', { value: '' }, defaultLabel) : h('option', { value: '' }, '请选择 DSH 模型…'),
          hasKnownMissing ? h('option', { value: curKey }, `${value.provider} / ${value.model}（未在当前列表）`) : null,
          ...providers.map(p =>
            h('optgroup', { key: p.id, label: p.name && p.name !== p.id ? `${p.name} (${p.id})` : p.id },
              ...(p.models ?? []).map(m => {
                const ctxTag = formatContextK(m.contextWindow)
                return h('option', { key: `${p.id}::${m.id}`, value: `${p.id}::${m.id}` },
                  `${m.name || m.id}${ctxTag ? ` · ${ctxTag}` : ''}`)
              }),
            )),
        ),
        hideEffortSelect
          ? null
          : h('select', {
              className: 'dsh-ctf-model-sel-eff',
              disabled: disabled || !curKey || (efforts.length === 0 && !curEffort),
              value: curEffort,
              onChange: e => handleEffortChange(e.target.value),
              title: efforts.length === 0 ? '此模型未声明可选思考等级' : '思考推理等级 (reasoningEffort)',
            },
              h('option', { value: '' }, efforts.length === 0 ? '思考: 默认' : '思考: 默认等级'),
              effortMissingInList ? h('option', { value: curEffort }, `思考: ${formatEffortShort(curEffort)} (${curEffort})`) : null,
              ...efforts.map(ef => h('option', { key: ef.id, value: ef.id }, `思考: ${formatEffortShort(ef.id)} (${ef.id})`)),
            ),
      )
    }

    function ReasoningEffortPicker({ catalog, value, onChange, disabled = false, compact = false, showHint = true, label = '思考 / 推理等级' }) {
      if (!value?.provider || !value?.model) return null
      const flatModels = catalog?.flatModels ?? []
      const curMeta = flatModels.find(m => m.provider === value.provider && m.id === value.model) || null
      const efforts = curMeta?.reasoningEfforts ?? []
      const curEffort = value?.reasoningEffort || ''
      const defaultEffort = curMeta?.defaultReasoningEffort || ''
      const curMissing = Boolean(curEffort && !efforts.some(e => e.id === curEffort))
      const badgeText = curEffort
        ? `当前：${formatEffortShort(curEffort)}`
        : (defaultEffort ? `当前：默认 (${formatEffortShort(defaultEffort)})` : '当前：模型默认')

      const pick = (effId) => {
        if (disabled) return
        onChange(effId ? { provider: value.provider, model: value.model, reasoningEffort: effId } : { provider: value.provider, model: value.model })
      }

      return h('div', { className: `dsh-ctf-effort-box${compact ? ' is-compact' : ''}` },
        h('div', { className: 'dsh-ctf-effort-head' },
          h('span', { className: 'dsh-ctf-effort-label' }, label),
          h('span', { className: 'dsh-ctf-eff-tag' }, badgeText),
        ),
        efforts.length > 0
          ? h(React.Fragment, null,
              h('div', { className: 'dsh-ctf-effort-bar', role: 'group', 'aria-label': label },
                !defaultEffort
                  ? h('button', {
                      type: 'button',
                      disabled,
                      className: `dsh-ctf-effort-btn${!curEffort ? ' is-on' : ''}`,
                      title: '不显式传参，使用供应商/模型默认思考强度',
                      onClick: () => pick(''),
                    }, '默认')
                  : null,
                ...efforts.map(ef => {
                  const isOn = curEffort === ef.id || (!curEffort && defaultEffort === ef.id)
                  return h('button', {
                    key: ef.id,
                    type: 'button',
                    disabled,
                    className: `dsh-ctf-effort-btn${isOn ? ' is-on' : ''}`,
                    title: ef.description || formatEffortFull(ef),
                    onClick: () => pick(ef.id),
                  }, formatEffortShort(ef.id))
                }),
                curMissing
                  ? h('button', {
                      type: 'button',
                      disabled,
                      className: 'dsh-ctf-effort-btn is-on',
                      title: `当前已保存的等级：${curEffort}`,
                      onClick: () => pick(curEffort),
                    }, formatEffortShort(curEffort))
                  : null,
              ),
              (showHint && efforts.length === 1)
                ? h('div', { className: 'dsh-ctf-effort-hint' }, `当前模型在 DSH 中仅声明了 1 档思考等级（${formatEffortFull(efforts[0])}）；如需多档调节，请在 DSH「设置 → 模型」中补充 reasoningEfforts，或切换支持多档思考的模型。`)
                : null,
            )
          : h('div', { className: 'dsh-ctf-effort-hint' },
              catalog?.available
                ? '当前模型未在 DSH 中启用可调思考推理等级（将使用模型/服务端默认）。'
                : '正在读取模型思考等级能力…',
            ),
      )
    }

    function probeKeyOf(sel) {
      return sel?.provider && sel?.model ? `${sel.provider}/${sel.model}` : ''
    }

    function ProbeBadge({ result, probing }) {
      if (probing) return h('span', { className: 'dsh-ctf-probe-pill is-busy' }, '测活中…')
      if (!result) return null
      return h('span', {
        className: `dsh-ctf-probe-pill ${result.ok ? 'is-ok' : 'is-bad'}`,
        title: result.ok ? (result.preview || '响应正常') : (result.shortMessage || '探测失败'),
      }, result.ok ? `✓ ${result.latencyMs ?? 0}ms` : `✗ ${result.shortMessage || '失败'}`)
    }

    function ModelControlDialog({ onClose }) {
      const state = useStoreState()
      const snap = state.snapshot
      const summary = snap?.models ?? null
      const initialMc = summary?.control ?? snap?.settings?.modelControl ?? {}
      const hostVersion = snap?.engine?.pluginVersion || ''
      const [catalog, setCatalog] = useState(null)
      const [loading, setLoading] = useState(true)
      const [hostOutdated, setHostOutdated] = useState(Boolean(hostVersion && hostVersion !== CLIENT_VERSION))
      const [mode, setMode] = useState(initialMc.mode || 'follow_dsh')
      const [dshDefaultDraft, setDshDefaultDraft] = useState(summary?.dshDefault || null)
      const [unified, setUnified] = useState(initialMc.unified || summary?.dshDefault || null)
      const [roles, setRoles] = useState({
        platform: initialMc.roles?.platform || null,
        solver: initialMc.roles?.solver || null,
        theory: initialMc.roles?.theory || null,
        report: initialMc.roles?.report || null,
      })
      const [autoFailover, setAutoFailover] = useState(Boolean(initialMc.autoFailover))
      const [fallbackModels, setFallbackModels] = useState(Array.isArray(initialMc.fallbackModels) ? initialMc.fallbackModels : [])
      const [newFallback, setNewFallback] = useState(null)
      const [quickRecoverSel, setQuickRecoverSel] = useState(initialMc.unified || summary?.dshDefault || null)
      const [migrateFromProvider, setMigrateFromProvider] = useState('')
      const [migrateTargetSel, setMigrateTargetSel] = useState(initialMc.unified || summary?.dshDefault || null)
      const [syncDshDefault, setSyncDshDefault] = useState(initialMc.syncDshDefault !== false)
      const [applyToActive, setApplyToActive] = useState(true)
      const [resumeErrored, setResumeErrored] = useState((summary?.errorCount ?? 0) > 0)
      const [clearOverrides, setClearOverrides] = useState(true)
      const [interruptRunning, setInterruptRunning] = useState(false)
      const [probingKeys, setProbingKeys] = useState({})
      const [switchingRowId, setSwitchingRowId] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const prevErrCountRef = useRef(Number(summary?.errorCount ?? 0))
      const dshDefaultDirtyRef = useRef(false)

      useEffect(() => {
        if (hostVersion && hostVersion !== CLIENT_VERSION) setHostOutdated(true)
      }, [hostVersion])

      useEffect(() => {
        const cur = Number(summary?.errorCount ?? 0)
        if (prevErrCountRef.current === 0 && cur > 0) setResumeErrored(true)
        prevErrCountRef.current = cur
      }, [summary?.errorCount])

      const loadCatalog = async (fresh = true) => {
        setLoading(true)
        setError(null)
        try {
          const data = await api(`/models/catalog${fresh ? '?fresh=1&inspect=1' : ''}`)
          setCatalog(data)
          if (data.summary) {
            setStore({ snapshot: { ...(store.snapshot || {}), models: data.summary } })
          }
          if (data.defaultSelection) {
            if (!dshDefaultDirtyRef.current) setDshDefaultDraft(data.defaultSelection)
            setUnified(prev => prev || data.defaultSelection)
            setQuickRecoverSel(prev => prev || data.defaultSelection)
            setMigrateTargetSel(prev => prev || data.defaultSelection)
          }
        } catch (err) {
          if (err?.status === 404) setHostOutdated(true)
          setError(err?.message ?? String(err))
        } finally {
          setLoading(false)
        }
      }

      useEffect(() => { void loadCatalog(true) }, [])

      const erroredChallenges = summary?.erroredChallenges ?? []
      const platformError = summary?.platformError ?? null
      const platformRetry = summary?.platformRetry ?? null
      const errorCount = Number(summary?.errorCount ?? 0)
      const retryingCount = Number(summary?.retryingCount ?? 0)
      const sessionsList = summary?.sessions ?? []
      const modelDistribution = summary?.modelDistribution ?? []
      const providerHealth = summary?.providerHealth ?? {}
      const probeResults = summary?.probeResults ?? {}

      const activePrimarySelection = mode === 'follow_dsh'
        ? (dshDefaultDraft || summary?.dshDefault || null)
        : (mode === 'unified' ? unified : (roles.solver || roles.platform || dshDefaultDraft || summary?.dshDefault || null))

      const runProbe = async (selections) => {
        const list = (Array.isArray(selections) ? selections : [selections]).filter(s => s?.provider && s?.model)
        if (!list.length) {
          setError('请先选择一个 DSH 模型再测活')
          return
        }
        const mark = {}
        for (const s of list) mark[probeKeyOf(s)] = true
        setProbingKeys(prev => ({ ...prev, ...mark }))
        setError(null)
        try {
          const data = await api('/models/probe', {
            method: 'POST',
            body: list.length === 1 ? { selection: list[0] } : { selections: list },
          })
          if (data.summary) {
            setStore({ snapshot: { ...(store.snapshot || {}), models: data.summary } })
          }
          const okCount = (data.results ?? []).filter(r => r?.ok).length
          addToast(
            list.length === 1
              ? (data.results?.[0]?.ok ? `测活通过：${list[0].provider}/${list[0].model} (${data.results[0].latencyMs}ms)` : `测活失败：${data.results?.[0]?.error?.shortMessage || '不可用'}`)
              : `测活完成：${okCount}/${list.length} 可用`,
            okCount === list.length ? 'success' : 'warn',
          )
        } catch (err) {
          if (err?.status === 404) setHostOutdated(true)
          setError(err?.message ?? String(err))
        } finally {
          setProbingKeys(prev => {
            const next = { ...prev }
            for (const s of list) delete next[probeKeyOf(s)]
            return next
          })
        }
      }

      const addFallback = () => {
        if (!newFallback?.provider || !newFallback?.model) return
        const k = `${newFallback.provider}::${newFallback.model}::${newFallback.reasoningEffort || ''}`
        if (fallbackModels.some(m => `${m.provider}::${m.model}::${m.reasoningEffort || ''}` === k)) return
        setFallbackModels([...fallbackModels, newFallback].slice(0, 8))
        setNewFallback(null)
      }
      const moveFallback = (idx, dir) => {
        const nextIdx = idx + dir
        if (nextIdx < 0 || nextIdx >= fallbackModels.length) return
        const copy = [...fallbackModels]
        const [item] = copy.splice(idx, 1)
        copy.splice(nextIdx, 0, item)
        setFallbackModels(copy)
      }
      const removeFallback = (idx) => {
        setFallbackModels(fallbackModels.filter((_, i) => i !== idx))
      }

      const saveConfig = async (overrideScope, extraBody = {}) => {
        if (mode === 'unified' && !unified?.provider) {
          setError('请先选择一个要统一使用的 DSH 模型')
          return
        }
        setBusy(true); setError(null)
        try {
          const data = await api('/models/config', {
            method: 'POST',
            body: {
              mode,
              dshDefault: dshDefaultDraft,
              unified,
              roles,
              fallbackModels,
              autoFailover,
              syncDshDefault,
              applyToActive,
              resumeErrored,
              clearOverrides,
              interruptRunning,
              ...(overrideScope ? { scope: overrideScope } : {}),
              ...extraBody,
            },
          })
          acceptSnapshot(data)
          const errs = Array.isArray(data.errors) ? data.errors : []
          const detail = (data.appliedLive !== undefined || data.appliedCold !== undefined)
            ? `（实时 ${data.appliedLive ?? 0} + 休眠 ${data.appliedCold ?? 0}）`
            : ''
          const dropWarn = data.droppedEffortCount > 0 ? `，${data.droppedEffortCount} 处思考等级已回退默认` : ''
          const chosenSel = mode === 'follow_dsh' ? dshDefaultDraft : (mode === 'unified' ? unified : (roles.solver || roles.platform))
          const effSuffix = chosenSel?.reasoningEffort ? ` · 思考:${formatEffortShort(chosenSel.reasoningEffort)}` : ''
          addToast(
            !snap?.initialized
              ? `已保存 DSH 默认模型${chosenSel?.model ? `：${chosenSel.model}${effSuffix}` : ''}`
              : `已应用 ${data.appliedCount ?? 0} 个会话${detail}${effSuffix}${data.resumedCount ? `，续跑 ${data.resumedCount} 题` : ''}${dropWarn}${errs.length ? `（${errs.length} 条警告）` : ''}`,
            errs.length || data.droppedEffortCount > 0 ? 'warn' : 'success',
          )
          if (errs.length) setError(errs.join('；'))
          else onClose()
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      const migrateProvider = async () => {
        if (!migrateFromProvider || !migrateTargetSel?.provider || !migrateTargetSel?.model) {
          setError('请先选择目标模型')
          return
        }
        setBusy(true); setError(null)
        try {
          const data = await api('/models/config', {
            method: 'POST',
            body: {
              mode: 'unified',
              unified: migrateTargetSel,
              scope: 'provider',
              fromProvider: migrateFromProvider,
              applyToActive: true,
              resumeErrored: true,
              interruptRunning: true,
              syncDshDefault: false,
            },
          })
          acceptSnapshot(data)
          addToast(`已将 ${migrateFromProvider} 的 ${data.appliedCount ?? 0} 个会话迁移至 ${migrateTargetSel.model}${migrateTargetSel.reasoningEffort ? ` · 思考:${formatEffortShort(migrateTargetSel.reasoningEffort)}` : ''}`, 'success')
          setMigrateFromProvider('')
          if (data.errors?.length) setError(data.errors.join('；'))
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      const switchSingleSession = async (row) => {
        const target = activePrimarySelection
        if (!target?.provider || !target?.model) {
          setError('请先在上方「主控模型策略」中选择一个目标模型')
          return
        }
        setSwitchingRowId(row.id); setError(null)
        try {
          const body = row.kind === 'platform'
            ? { target: 'platform', selection: target, resume: Boolean(row.modelError || row.modelRetry) }
            : { challengeId: row.id, selection: target, resume: Boolean(row.modelError || row.modelRetry) }
          const data = await api('/models/switch-challenge', { method: 'POST', body })
          acceptSnapshot(data)
          addToast(`已将「${row.title}」切换为 ${target.provider}/${target.model}${target.reasoningEffort ? ` · 思考:${formatEffortShort(target.reasoningEffort)}` : ''}`, 'success')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setSwitchingRowId('')
        }
      }

      const recoverErrored = async () => {
        if (!quickRecoverSel?.provider || !quickRecoverSel?.model) {
          setError('请先选择一个用于续跑的 DSH 模型')
          return
        }
        setBusy(true); setError(null)
        try {
          const data = await api('/models/resume-errored', {
            method: 'POST',
            body: { selection: quickRecoverSel },
          })
          acceptSnapshot(data)
          setMode('unified')
          setUnified(quickRecoverSel)
          addToast(
            `已全员切换 ${data.appliedCount ?? 0} 个会话${quickRecoverSel.reasoningEffort ? `（思考:${formatEffortShort(quickRecoverSel.reasoningEffort)}）` : ''}（实时 ${data.appliedLive ?? 0} + 休眠 ${data.appliedCold ?? 0}），续跑 ${data.resumedCount ?? 0} 个异常会话${data.requeuedContainers ? `，重排 ${data.requeuedContainers} 个容器` : ''}${data.subagentsSynced ? `，同步 ${data.subagentsSynced} 个子代理` : ''}`,
            'success',
          )
          if (!data.errors?.length) onClose()
          else setError(data.errors.join('；'))
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      const healthEntries = Object.entries(providerHealth)

      return h(DialogFrame, { title: 'DSH 模型调控与容灾中心', onClose, wide: true },
        h('div', { className: 'dsh-ctf-model-dialog' },
          hostOutdated
            ? h('div', { className: 'dsh-ctf-version-warn' },
                h(AlertTriangleIcon, { size: 13 }),
                h('span', null, `检测到 DSH 后台仍运行旧版插件（后台 ${hostVersion || '旧版'} / 前端 ${CLIENT_VERSION}），请完全重启 DSH Desktop 使新后台生效。`),
              )
            : null,
          h('div', { className: 'dsh-ctf-model-top' },
            h('div', { className: 'dsh-ctf-muted dsh-ctf-small' },
              catalog?.available
                ? `已直读 DSH：${(catalog.providers ?? []).length} 个可用供应商 · ${(catalog.flatModels ?? []).length} 个模型 · ${sessionsList.length} 个未解题会话${catalog.defaultSelection ? ` · 默认 ${catalog.defaultSelection.provider}/${catalog.defaultSelection.model}${catalog.defaultSelection.reasoningEffort ? ` · 思考:${formatEffortShort(catalog.defaultSelection.reasoningEffort)}` : ''}` : ''}`
                : (loading ? '正在直读 DSH 配置并扫描全部会话…' : '未能读取 DSH 模型服务（可能处于最小宿主模式）'),
            ),
            h('div', { className: 'dsh-ctf-head-actions' },
              activePrimarySelection
                ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy || Boolean(probingKeys[probeKeyOf(activePrimarySelection)]), onClick: () => { void runProbe(activePrimarySelection) } },
                    '测活当前模型')
                : null,
              fallbackModels.length > 0
                ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void runProbe(fallbackModels) } },
                    '一键测活全部备用')
                : null,
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: loading, onClick: () => { void loadCatalog(true) } },
                h(RefreshIcon, { size: 11 }), h('span', null, loading ? '扫描中…' : '刷新并扫描')),
            ),
          ),
          (catalog?.errors ?? []).length > 0
            ? h('div', { className: 'dsh-ctf-inline-error' }, catalog.errors.join('；'))
            : null,

          (modelDistribution.length > 0 || healthEntries.length > 0)
            ? h('section', { className: 'dsh-ctf-set-card' },
                modelDistribution.length > 0
                  ? h('div', { className: 'dsh-ctf-dist-row' },
                      h('span', { className: 'dsh-ctf-muted dsh-ctf-small' }, '实际会话分布（点击供应商可一键迁移）：'),
                      ...modelDistribution.map(d =>
                        h('button', {
                          key: `${d.provider}-${d.model}-${d.reasoningEffort}`,
                          type: 'button',
                          className: `dsh-ctf-dist-pill${migrateFromProvider === d.provider ? ' is-on' : ''}`,
                          onClick: () => setMigrateFromProvider(migrateFromProvider === d.provider ? '' : d.provider),
                          title: '点击按供应商批量迁移这些未解题会话',
                        }, `${d.provider}/${d.model}${d.reasoningEffort ? ` · ${formatEffortShort(d.reasoningEffort)}` : ''} × ${d.count}`)),
                    )
                  : null,
                migrateFromProvider
                  ? h('div', { className: 'dsh-ctf-migrate-bar' },
                      h('span', { className: 'dsh-ctf-small' }, `将「${migrateFromProvider}」的全部未解题迁移到：`),
                      h(ModelSelectorRow, { catalog, value: migrateTargetSel, onChange: setMigrateTargetSel, disabled: busy }),
                      h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy || !migrateTargetSel, onClick: () => { void migrateProvider() } }, '立即迁移'),
                    )
                  : null,
                healthEntries.length > 0
                  ? h('div', { className: 'dsh-ctf-health-row' },
                      h('span', { className: 'dsh-ctf-muted dsh-ctf-small' }, '供应商健康：'),
                      ...healthEntries.map(([pid, info]) =>
                        h('span', {
                          key: pid,
                          className: `dsh-ctf-health-chip is-${info.status || 'unknown'}`,
                          title: info.shortMessage || '',
                        },
                          info.status === 'cooldown'
                            ? `${pid} · 冷却 ${info.cooldownRemainingSec || 0}s`
                            : info.status === 'ok'
                              ? `${pid} · 可用${info.latencyMs ? ` ${info.latencyMs}ms` : ''}`
                              : `${pid} · ${info.shortMessage || '异常'}`,
                        )),
                    )
                  : null,
              )
            : null,

          (errorCount > 0 || retryingCount > 0)
            ? h('section', { className: 'dsh-ctf-model-alert' },
                h('div', { className: 'dsh-ctf-model-alert-head' },
                  h(AlertTriangleIcon, { size: 13 }),
                  h('strong', null, `检测到 ${errorCount} 个异常/重试会话${retryingCount > 0 ? `（含 ${retryingCount} 个退避重试中）` : ''}${snap?.ctfImport?.platformModelPaused ? ' · 主控调度已熔断暂停' : ''}，可一键全员换模型并续跑异常`),
                ),
                h('div', { className: 'dsh-ctf-model-err-list' },
                  (platformError || platformRetry)
                    ? h('div', { className: 'dsh-ctf-model-err-item' },
                        h('strong', null, 'agent0 平台主控'),
                        h('span', null, platformError?.shortMessage || `重试中 #${platformRetry?.retry || 1}：${platformRetry?.shortMessage || ''}`),
                      )
                    : null,
                  ...erroredChallenges.slice(0, 14).map(ec =>
                    h('div', { key: ec.id, className: 'dsh-ctf-model-err-item' },
                      h('strong', null, `${ec.category} / ${ec.title}${ec.provider ? ` (${ec.provider}/${ec.model})` : ''}`),
                      h('span', null, ec.shortMessage || '模型异常'),
                    )),
                  erroredChallenges.length > 14
                    ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, `… 另有 ${erroredChallenges.length - 14} 道异常题`)
                    : null,
                ),
                h('div', { className: 'dsh-ctf-probe-row' },
                  h(ModelSelectorRow, { catalog, value: quickRecoverSel, onChange: setQuickRecoverSel, disabled: busy }),
                  h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy || !quickRecoverSel || Boolean(probingKeys[probeKeyOf(quickRecoverSel)]), onClick: () => { void runProbe(quickRecoverSel) } }, '测活'),
                  h(ProbeBadge, { result: probeResults[probeKeyOf(quickRecoverSel)], probing: Boolean(probingKeys[probeKeyOf(quickRecoverSel)]) }),
                ),
                h('div', { className: 'dsh-ctf-form-actions' },
                  h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy || !quickRecoverSel, onClick: () => { void recoverErrored() } },
                    '全员切模型并续跑异常会话'),
                ),
              )
            : null,

          h('section', { className: 'dsh-ctf-set-card' },
            h('h4', null, '主控模型策略'),
            h('div', { className: 'dsh-ctf-seg-bar', role: 'tablist' },
              h('button', { type: 'button', className: `dsh-ctf-seg-btn${mode === 'follow_dsh' ? ' is-on' : ''}`, onClick: () => setMode('follow_dsh') }, '跟随 DSH 默认'),
              h('button', { type: 'button', className: `dsh-ctf-seg-btn${mode === 'unified' ? ' is-on' : ''}`, onClick: () => setMode('unified') }, '统一指定模型'),
              h('button', { type: 'button', className: `dsh-ctf-seg-btn${mode === 'per_role' ? ' is-on' : ''}`, onClick: () => setMode('per_role') }, '分角色指定'),
            ),
            mode === 'follow_dsh'
              ? h('div', { className: 'dsh-ctf-field' },
                  h('span', null, 'DSH 全局默认模型（保存时同步写入 DSH，并可一并切换全部旧会话）'),
                  h('div', { className: 'dsh-ctf-probe-row' },
                    h(ModelSelectorRow, { catalog, value: dshDefaultDraft, hideEffortSelect: true, onChange: v => { dshDefaultDirtyRef.current = true; setDshDefaultDraft(v) }, disabled: busy }),
                    h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy || !dshDefaultDraft || Boolean(probingKeys[probeKeyOf(dshDefaultDraft)]), onClick: () => { void runProbe(dshDefaultDraft) } }, '测活'),
                    h(ProbeBadge, { result: probeResults[probeKeyOf(dshDefaultDraft)], probing: Boolean(probingKeys[probeKeyOf(dshDefaultDraft)]) }),
                  ),
                  h(ReasoningEffortPicker, { catalog, value: dshDefaultDraft, onChange: v => { dshDefaultDirtyRef.current = true; setDshDefaultDraft(v) }, disabled: busy }),
                )
              : null,
            mode === 'unified'
              ? h('div', { className: 'dsh-ctf-field' },
                  h('span', null, '全局统一模型（主控 + 全部未解题会话）'),
                  h('div', { className: 'dsh-ctf-probe-row' },
                    h(ModelSelectorRow, { catalog, value: unified, hideEffortSelect: true, onChange: setUnified, disabled: busy }),
                    h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy || !unified || Boolean(probingKeys[probeKeyOf(unified)]), onClick: () => { void runProbe(unified) } }, '测活'),
                    h(ProbeBadge, { result: probeResults[probeKeyOf(unified)], probing: Boolean(probingKeys[probeKeyOf(unified)]) }),
                  ),
                  h(ReasoningEffortPicker, { catalog, value: unified, onChange: setUnified, disabled: busy }),
                )
              : null,
            mode === 'per_role'
              ? h(React.Fragment, null,
                  h('div', { className: 'dsh-ctf-effort-hint' }, '提示：可单独调节各角色思考等级——如 agent0 主控设「关闭/低」提速调度，实战解题设「高/最高」强化推理。'),
                  h('div', { className: 'dsh-ctf-role-models' },
                    h('label', { className: 'dsh-ctf-field' },
                      h('span', null, 'agent0 平台主控（拉题/容器/提交）'),
                      h(ModelSelectorRow, { catalog, value: roles.platform, allowDefault: true, defaultLabel: '跟随 DSH 默认', onChange: v => setRoles({ ...roles, platform: v }), disabled: busy }),
                    ),
                    h('label', { className: 'dsh-ctf-field' },
                      h('span', null, '实战解题会话（默认）'),
                      h(ModelSelectorRow, { catalog, value: roles.solver, allowDefault: true, defaultLabel: '跟随 DSH 默认', onChange: v => setRoles({ ...roles, solver: v }), disabled: busy }),
                    ),
                    h('label', { className: 'dsh-ctf-field' },
                      h('span', null, '理论题会话'),
                      h(ModelSelectorRow, { catalog, value: roles.theory, allowDefault: true, defaultLabel: '跟随 DSH 默认', onChange: v => setRoles({ ...roles, theory: v }), disabled: busy }),
                    ),
                    h('label', { className: 'dsh-ctf-field' },
                      h('span', null, '总题解 / WP 汇总'),
                      h(ModelSelectorRow, { catalog, value: roles.report, allowDefault: true, defaultLabel: '跟随 DSH 默认', onChange: v => setRoles({ ...roles, report: v }), disabled: busy }),
                    ),
                  ),
                )
              : null,
            snap?.initialized
              ? h('div', { className: 'dsh-ctf-model-checks' },
                  h('label', { className: 'dsh-ctf-check' },
                    h('input', { type: 'checkbox', checked: applyToActive, onChange: e => setApplyToActive(e.target.checked) }),
                    h('span', null, '立即应用到全部未解题（含休眠/暂停会话）'),
                  ),
                  h('label', { className: 'dsh-ctf-check' },
                    h('input', { type: 'checkbox', checked: syncDshDefault, onChange: e => setSyncDshDefault(e.target.checked) }),
                    h('span', null, '同步保存为 DSH 全局默认模型'),
                  ),
                  h('label', { className: 'dsh-ctf-check' },
                    h('input', { type: 'checkbox', checked: clearOverrides, onChange: e => setClearOverrides(e.target.checked) }),
                    h('span', null, '清除单题模型覆盖'),
                  ),
                  h('label', { className: 'dsh-ctf-check' },
                    h('input', { type: 'checkbox', checked: resumeErrored, onChange: e => setResumeErrored(e.target.checked) }),
                    h('span', null, '顺带续跑报错/异常题'),
                  ),
                  h('label', { className: 'dsh-ctf-check' },
                    h('input', { type: 'checkbox', checked: interruptRunning, onChange: e => setInterruptRunning(e.target.checked) }),
                    h('span', null, '中断正在运行/重试的会话并立即重发'),
                  ),
                )
              : h('div', { className: 'dsh-ctf-effort-hint' }, '当前尚未初始化 CTF 工作区；点击下方按钮将直接更新 DSH 全局默认模型与思考推理等级。'),
          ),

          sessionsList.length > 0
            ? h('section', { className: 'dsh-ctf-set-card' },
                h('div', { className: 'dsh-ctf-model-top' },
                  h('h4', { style: { margin: 0 } }, `实时会话模型明细（${sessionsList.length} 个）`),
                  h('span', { className: 'dsh-ctf-muted dsh-ctf-small' }, '点击右侧「切换」将单题立即切到当前策略目标模型'),
                ),
                h('div', { className: 'dsh-ctf-sess-table' },
                  ...sessionsList.map(row => {
                    const hasIssue = Boolean(row.modelError || row.modelRetry)
                    return h('div', { key: row.id, className: `dsh-ctf-sess-row${hasIssue ? ' is-err' : ''}` },
                      h('span', { className: `dsh-ctf-dot is-${row.running ? 'run' : (hasIssue ? 'error' : (row.live ? 'done' : 'idle'))}`, title: row.running ? '运行中' : (row.live ? '在线空闲' : '休眠会话') }),
                      h('span', { className: 'dsh-ctf-sess-title', title: `${row.category} / ${row.title}` }, `${row.category} / ${row.title}`),
                      h('code', { className: 'dsh-ctf-sess-model', title: row.currentModel ? `${row.currentModel.provider}/${row.currentModel.model}${row.currentModel.reasoningEffort ? ` · ${row.currentModel.reasoningEffort}` : ''}` : '未记录' },
                        row.currentModel ? `${row.currentModel.provider}/${row.currentModel.model}` : '未知'),
                      row.currentModel?.reasoningEffort
                        ? h('span', { className: 'dsh-ctf-eff-tag', title: `思考推理等级：${formatEffortFull(row.currentModel.reasoningEffort)}` }, `思考:${formatEffortShort(row.currentModel.reasoningEffort)}`)
                        : null,
                      row.modelError
                        ? h('span', { className: 'dsh-ctf-tag is-error' }, row.modelError.shortMessage || '异常')
                        : (row.modelRetry
                            ? h('span', { className: 'dsh-ctf-tag is-error' }, `重试#${row.modelRetry.retry || 1}`)
                            : h('span', { className: 'dsh-ctf-tag' }, row.running ? '运行' : (row.live ? '在线' : '休眠'))),
                      h('button', {
                        type: 'button',
                        className: 'dsh-ctf-mini-copy',
                        disabled: busy || switchingRowId === row.id || !activePrimarySelection,
                        onClick: () => { void switchSingleSession(row) },
                      }, switchingRowId === row.id ? '切换中…' : '切换'),
                    )
                  }),
                ),
              )
            : null,

          h('section', { className: 'dsh-ctf-set-card' },
            h('h4', null, '自动备用模型容灾（可选）'),
            h(ToggleSwitchRow, {
              label: '报错或长退避重试时自动切换备用模型并续跑',
              hint: '遇 429 冷却、5xx、余额不足、超时或重试退避 ≥15s 自动按顺序切换下一可用模型（跳过冷却中供应商）',
              checked: autoFailover,
              onChange: setAutoFailover,
            }),
            fallbackModels.length > 0
              ? h('div', { className: 'dsh-ctf-fb-list' },
                  ...fallbackModels.map((fm, idx) => {
                    const fkey = probeKeyOf(fm)
                    return h('div', { key: `${fm.provider}-${fm.model}-${idx}`, className: 'dsh-ctf-fb-item' },
                      h('span', { className: 'dsh-ctf-fb-rank' }, `${idx + 1}`),
                      h('span', { className: 'dsh-ctf-fb-label' }, `${fm.provider} / ${fm.model}${fm.reasoningEffort ? ` · 思考:${formatEffortShort(fm.reasoningEffort)}` : ''}`),
                      h(ProbeBadge, { result: probeResults[fkey], probing: Boolean(probingKeys[fkey]) }),
                      h('div', { className: 'dsh-ctf-fb-ops' },
                        h('button', { type: 'button', className: 'dsh-ctf-mini-copy', disabled: Boolean(probingKeys[fkey]), onClick: () => { void runProbe(fm) } }, '测活'),
                        h('button', { type: 'button', className: 'dsh-ctf-mini-copy', disabled: idx === 0, onClick: () => moveFallback(idx, -1) }, '↑'),
                        h('button', { type: 'button', className: 'dsh-ctf-mini-copy', disabled: idx === fallbackModels.length - 1, onClick: () => moveFallback(idx, 1) }, '↓'),
                        h('button', { type: 'button', className: 'dsh-ctf-mini-copy', onClick: () => removeFallback(idx) }, '删除'),
                      ),
                    )
                  }),
                )
              : h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '尚未添加备用模型。'),
            h('div', { className: 'dsh-ctf-fb-add' },
              h(ModelSelectorRow, { catalog, value: newFallback, onChange: setNewFallback, disabled: busy }),
              h('button', { type: 'button', className: 'dsh-ctf-btn', disabled: busy || !newFallback, onClick: addFallback }, '+ 添加备用'),
            ),
          ),

          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '取消'),
            h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy, onClick: () => { void saveConfig() } }, busy ? '应用中…' : (snap?.initialized ? '保存并应用' : '保存 DSH 默认模型')),
          ),
        ),
      )
    }

    function SettingsDialog({ onClose }) {
      const state = useStoreState()
      const snap = state.snapshot
      const settings = snap?.settings ?? {}
      const adapter = snap?.ctfImport?.adapter ?? null
      const engine = snap?.engine ?? null
      const [fmtDraft, setFmtDraft] = useState(settings.contestFlagFormat || '')
      const [slotDraft, setSlotDraft] = useState(String(settings.maxActiveContainers ?? 1))
      const [busy, setBusy] = useState(false)
      useEffect(() => { setFmtDraft(settings.contestFlagFormat || '') }, [settings.contestFlagFormat])
      useEffect(() => { setSlotDraft(String(settings.maxActiveContainers ?? 1)) }, [settings.maxActiveContainers])

      const maxSlots = Math.max(0, Math.floor(Number(settings.maxActiveContainers ?? 1)))
      const commitSlots = async (val) => {
        const parsed = Math.max(0, Math.min(99, Math.floor(Number(val))))
        if (!Number.isFinite(parsed)) { setSlotDraft(String(maxSlots)); return }
        setSlotDraft(String(parsed))
        if (parsed !== maxSlots) await updateSettingsApi({ maxActiveContainers: parsed })
      }

      async function clearAdapter() {
        if (busy) return
        setBusy(true)
        try {
          const data = await api('/adapter/clear', { method: 'POST', body: {} })
          acceptSnapshot(data)
          addToast('已清除直连适配器缓存，下次将重新探测并回落 agent0', 'info')
        } catch (err) {
          addToast(err?.message ?? String(err), 'warn')
        } finally {
          setBusy(false)
        }
      }

      return h(DialogFrame, { title: 'CTF 设置中心', onClose, wide: true },
        h('div', { className: 'dsh-ctf-settings-grid' },
          h('section', { className: 'dsh-ctf-set-card' },
            h('h4', null, '自动化流程'),
            h(ToggleSwitchRow, {
              label: '自动下载附件',
              hint: '拉题和新建题目时自动通过同源鉴权下载附件到 附件/ 目录',
              checked: settings.autoDownloadAttachments !== false,
              onChange: next => { void setAutoDownload(next) },
            }),
            h(ToggleSwitchRow, {
              label: '自动发车解题',
              hint: '识别到题目立即派发独立 Agent；关闭则停留在“待调”等待手动启动',
              checked: settings.autoStartSolvers !== false,
              onChange: next => { void updateSettingsApi({ autoStartSolvers: next }) },
            }),
            h(ToggleSwitchRow, {
              label: '自动开关容器',
              hint: '自动开启/关闭/轮转靶机容器（严格先提交 Flag 再关容器，按方向配额防争抢）',
              checked: settings.autoManageContainers !== false,
              onChange: next => { void updateSettingsApi({ autoManageContainers: next }) },
            }),
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, '容器调度模式'),
              h('select', {
                value: settings.containerMode || (settings.autoManageContainers === false ? 'sync_only' : 'auto'),
                onChange: e => { void updateSettingsApi({ containerMode: e.target.value }) },
              },
                h('option', { value: 'auto' }, '自动轮转（按需排队、先交后关）'),
                h('option', { value: 'sync_only' }, '仅同步（人工开环境、防争抢，一键同步给 Agent）'),
                h('option', { value: 'manual' }, '纯手动（完全禁止插件自动调容器）'),
              ),
            ),
            h(ToggleSwitchRow, {
              label: '开局预热纯远程题容器',
              hint: '默认关闭防抢占槽位；仅在平台槽位充裕时建议开启',
              checked: Boolean(settings.prewarmContainers),
              onChange: next => { void updateSettingsApi({ prewarmContainers: next }) },
            }),
            h(ToggleSwitchRow, {
              label: '自动提交 Flag',
              hint: '开启后自动提交候选 flag；关闭则仅弹窗等待手动确认',
              checked: Boolean(settings.autoSubmitFlag),
              onChange: next => { void setAutoSubmit(next) },
            }),
          ),

          h('section', { className: 'dsh-ctf-set-card' },
            h('h4', null, '并发与容器槽调度'),
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, 'Agent 并发上限'),
              h('select', {
                value: String(settings.maxConcurrentAgents ?? 0),
                onChange: e => { void updateSettingsApi({ maxConcurrentAgents: Number(e.target.value) }) },
              },
                h('option', { value: '0' }, '不限 · 一题一 Agent'),
                h('option', { value: '4' }, '4 并发'),
                h('option', { value: '8' }, '8 并发'),
                h('option', { value: '16' }, '16 并发'),
              ),
            ),
            h('div', { className: 'dsh-ctf-field' },
              h('span', null, '最大同时容器槽数（0 = 不限）'),
              h('div', { className: 'dsh-ctf-slot-stepper' },
                h('button', { type: 'button', className: 'dsh-ctf-step-btn', onClick: () => { void commitSlots(Math.max(0, maxSlots - 1)) } }, '−'),
                h('input', {
                  type: 'number',
                  min: 0,
                  max: 99,
                  className: 'dsh-ctf-step-input',
                  value: slotDraft,
                  onChange: e => setSlotDraft(e.target.value),
                  onBlur: e => { void commitSlots(e.target.value) },
                  onKeyDown: e => { if (e.key === 'Enter') e.currentTarget.blur() },
                }),
                h('button', { type: 'button', className: 'dsh-ctf-step-btn', onClick: () => { void commitSlots(Math.min(99, maxSlots + 1)) } }, '+'),
                h('button', { type: 'button', className: `dsh-ctf-step-inf${maxSlots === 0 ? ' is-on' : ''}`, onClick: () => { void commitSlots(maxSlots === 0 ? 2 : 0) } }, '不限'),
              ),
            ),
            h('div', { className: 'dsh-ctf-set-actions' },
              h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => {
                void api('/challenge/start-all', { method: 'POST', body: {} }).then(d => {
                  acceptSnapshot(d)
                  addToast((d.started || d.queued) ? `已一键开始 ${d.started ?? 0} 题${d.queued ? `（排队 ${d.queued} 题）` : ''}` : '没有待启动或待续跑的题目', 'info')
                }).catch(e => addToast(e.message, 'warn'))
              } }, h(PlayIcon, { size: 10 }), h('span', null, '一键开始')),
              h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => {
                void api('/challenge/stop-all', { method: 'POST', body: {} }).then(d => {
                  acceptSnapshot(d)
                  addToast((d.stopped ?? 0) > 0 ? `已一键结束 ${d.stopped} 题` : '当前没有运行中的题目', 'info')
                }).catch(e => addToast(e.message, 'warn'))
              } }, h(StopIcon, { size: 10 }), h('span', null, '一键结束')),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', onClick: () => openDialog({ type: 'models' }) }, h(CpuIcon, { size: 11 }), h('span', null, '模型调控')),
            ),
          ),

          h('section', { className: 'dsh-ctf-set-card' },
            h('h4', null, '赛制 Flag 格式与多平台适配器'),
            h('div', { className: 'dsh-ctf-attach-url-row', style: { marginTop: 0 } },
              h('input', {
                type: 'text',
                value: fmtDraft,
                onChange: e => setFmtDraft(e.target.value),
                placeholder: '如 flag{} / DASCTF{} / CISCN{uuid}',
              }),
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn dsh-ctf-btn-primary',
                onClick: async () => {
                  await updateSettingsApi({ contestFlagFormat: fmtDraft.trim() })
                  addToast(`已更新 Flag 格式：${fmtDraft.trim() || '不限制'}`, 'info')
                },
              }, '保存'),
            ),
            h('div', { className: 'dsh-ctf-detect-pills' },
              ...['flag{}', 'DASCTF{}', 'CISCN{}', 'flag{uuid}'].map(preset =>
                h('button', { key: preset, type: 'button', className: 'dsh-ctf-detect-pill', onClick: () => setFmtDraft(preset) }, preset)),
            ),
            h('div', { className: 'dsh-ctf-kv-list' },
              h('div', { className: 'dsh-ctf-kv' }, h('span', null, '适配器状态'), h('strong', null, adapter?.configured ? `${adapter.platformFamily} · ${adapter.fastSubmitReady ? '直连就绪' : 'agent0 模式'}` : '未配置')),
              adapter?.refreshedAt ? h('div', { className: 'dsh-ctf-kv' }, h('span', null, '登录态刷新'), h('span', { className: 'dsh-ctf-muted' }, adapter.refreshedAt)) : null,
            ),
            adapter?.configured
              ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void clearAdapter() } }, '清除适配器缓存')
              : null,
          ),

          h('section', { className: 'dsh-ctf-set-card' },
            h('h4', null, '轻量化原生引擎'),
            h('div', { className: 'dsh-ctf-kv-list' },
              h('div', { className: 'dsh-ctf-kv' }, h('span', null, '核心引擎'), h('strong', null, engine?.available ? 'Rust 原生（dsh-ctf-core）' : 'JS 回退模式')),
              h('div', { className: 'dsh-ctf-kv' }, h('span', null, '核心版本'), h('span', null, engine?.version || CLIENT_VERSION)),
              engine?.available ? h('div', { className: 'dsh-ctf-kv' }, h('span', null, '二进制体积'), h('span', null, formatBytes(engine.bytes))) : null,
              h('div', { className: 'dsh-ctf-kv' }, h('span', null, '同步策略'), h('span', null, 'SSE 事件驱动 + 增量 rev 短路')),
              h('div', { className: 'dsh-ctf-kv' }, h('span', null, '工作区根目录'), h('span', { className: 'dsh-ctf-muted', style: { overflowWrap: 'anywhere' } }, snap?.root || '未初始化')),
            ),
          ),
        ),
        h('div', { className: 'dsh-ctf-form-actions', style: { marginTop: '14px' } },
          h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '完成'),
        ),
      )
    }

    function DialogFrame({ title, onClose, children, wide }) {
      return h('div', {
        className: 'dsh-ctf-modal-backdrop',
        onMouseDown: event => { if (event.target === event.currentTarget) onClose() },
      },
        h('div', {
          className: `dsh-ctf-modal${wide ? ' is-wide' : ''}`,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': title,
        },
          h('div', { className: 'dsh-ctf-modal-head' },
            h('strong', null, title),
            h('button', { type: 'button', className: 'dsh-ctf-modal-close', 'aria-label': '关闭', onClick: onClose }, '×'),
          ),
          h('div', { className: 'dsh-ctf-modal-body' }, children),
        ),
      )
    }

    function ErrorLine({ message }) {
      return message ? h('div', { className: 'dsh-ctf-form-error' }, message) : null
    }

    function InitDialog({ onClose }) {
      const state = useStoreState()
      const [root, setRoot] = useState(state.snapshot?.root || '')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      async function pick() {
        try {
          const picked = await runtimeCtx.uiWorkspace.pickDirectory()
          if (picked) setRoot(picked)
        } catch (err) {
          setError(err?.message ?? String(err))
        }
      }
      async function submit(event) {
        event.preventDefault()
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/init', { method: 'POST', body: { root } })
          acceptSnapshot(data)
          try { localStorage.setItem(LAST_ROOT_KEY, data.root || root) } catch { /* ignore */ }
          onClose()
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      return h(DialogFrame, { title: '初始化 CTF 工作区', onClose },
        h('form', { className: 'dsh-ctf-form', onSubmit: submit },
          h('p', { className: 'dsh-ctf-muted' }, '选一个目录作为 CTF 根目录，下面会创建并注册三个 DSH 工作区：理论题、CTF、最终题解wp。已有文件不会被覆盖。'),
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, 'CTF 根目录'),
            h('div', { className: 'dsh-ctf-path-row' },
              h('input', { type: 'text', value: root, placeholder: '/path/to/ctf', onChange: e => setRoot(e.target.value), autoFocus: true }),
              h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: pick }, '选择目录…'),
            ),
          ),
          h('p', { className: 'dsh-ctf-hint' }, '初始化后，CTF 模式会收起原生侧栏并显示三板块导航；按 Esc 退出。'),
          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '取消'),
            h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy || !root.trim() }, busy ? '初始化中…' : '初始化并进入 CTF 模式'),
          ),
        ),
      )
    }

    function NewChallengeDialog({ onClose }) {
      const state = useStoreState()
      const categories = state.snapshot?.categories?.length ? state.snapshot.categories : ['Web', 'Pwn', 'Re', 'Crypto', 'Misc', 'Forensics', 'AI', 'Mobile', 'OSINT', 'Blockchain', 'Hardware', 'Cloud', 'AWDP']
      const [category, setCategory] = useState(categories[0])
      const [customCategory, setCustomCategory] = useState('')
      const [title, setTitle] = useState('')
      const [description, setDescription] = useState('')
      const [needsRemote, setNeedsRemote] = useState(false)
      const [attachmentUrls, setAttachmentUrls] = useState('')
      const [files, setFiles] = useState([])
      const [autoMeta, setAutoMeta] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const fileRef = useRef(null)

      useEffect(() => {
        if (!title.trim() && !description.trim()) {
          setAutoMeta(null)
          return
        }
        const timer = window.setTimeout(() => {
          api('/challenge/analyze', {
            method: 'POST',
            body: { title, description, filenames: files.map(f => f.name) },
          }).then((data) => {
            if (data?.meta) setAutoMeta(data.meta)
          }).catch(() => {})
        }, 250)
        return () => window.clearTimeout(timer)
      }, [title, description, files.length])
      async function submit(event) {
        event.preventDefault()
        if (busy) return
        const totalBytes = files.reduce((sum, file) => sum + file.size, 0)
        if (totalBytes > 200 * 1024 * 1024) {
          setError('附件总大小不能超过 200 MB')
          return
        }
        setBusy(true)
        setError(null)
        try {
          const selectedCategory = category === CUSTOM_CATEGORY ? customCategory.trim() : category
          const attachments = []
          for (const file of files) {
            attachments.push({ name: file.name, dataBase64: await fileToBase64(file) })
          }
          const urlList = attachmentUrls.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
          const data = await api('/challenge/create', {
            method: 'POST',
            body: { category: selectedCategory, title, description, needsRemote, attachments, attachmentUrls: urlList },
          })
          acceptSnapshot(data)
          addToast(urlList.length ? '题目已创建，附件已尝试自动下载并派发解题会话' : '题目已创建，独立解题会话已派发', 'info')
          onClose()
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      return h(DialogFrame, { title: '新增 CTF 实战题', onClose, wide: true },
        h('form', { className: 'dsh-ctf-form', onSubmit: submit },
          h('p', { className: 'dsh-ctf-muted' }, '代码会在 CTF/<方向>/<题目名>/ 下建立题目目录，并派一个独立解题会话。'),
          h('div', { className: 'dsh-ctf-two-col' },
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, '方向'),
              h('select', { value: category, onChange: e => setCategory(e.target.value) },
                ...categories.map(item => h('option', { key: item, value: item }, item)),
                h('option', { value: CUSTOM_CATEGORY }, '更多（自定义方向）'),
              ),
            ),
            category === CUSTOM_CATEGORY
              ? h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '自定义方向'),
                  h('input', { type: 'text', value: customCategory, onChange: e => setCustomCategory(e.target.value), placeholder: '例如 Blockchain', autoFocus: true }),
                )
              : h('div'),
          ),
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '题目名称'),
            h('input', { type: 'text', value: title, onChange: e => setTitle(e.target.value), placeholder: '题目名称', required: true }),
          ),
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '题目描述'),
            h('textarea', { rows: 8, value: description, onChange: e => setDescription(e.target.value), placeholder: '原始题面、网盘链接/提取码、直链附件、nc 地址、解压密码…（会自动识别）', required: true }),
          ),
          autoMeta && (
            autoMeta.inferredCategory ||
            (autoMeta.cloudLinks?.length ?? 0) > 0 ||
            (autoMeta.directUrls?.length ?? 0) > 0 ||
            (autoMeta.remoteEndpoints?.length ?? 0) > 0 ||
            (autoMeta.archivePasswords?.length ?? 0) > 0 ||
            autoMeta.flagFormat
          )
            ? h('div', { className: 'dsh-ctf-auto-detect-bar' },
                h('div', { className: 'dsh-ctf-toggle-head' }, '自动识别结果'),
                h('div', { className: 'dsh-ctf-detect-pills' },
                  autoMeta.inferredCategory
                    ? h('button', {
                        type: 'button',
                        className: 'dsh-ctf-detect-pill is-cat',
                        onClick: () => setCategory(autoMeta.inferredCategory.category),
                        title: '点击应用推荐方向',
                      }, `建议方向: ${autoMeta.inferredCategory.category}（点击应用）`)
                    : null,
                  ...(autoMeta.cloudLinks ?? []).map((lk, i) => h('span', { key: `cl-${i}`, className: 'dsh-ctf-detect-pill is-cloud' }, `☁️ ${lk.providerLabel}${lk.pwd ? ` (码:${lk.pwd})` : ''}`)),
                  (autoMeta.directUrls?.length ?? 0) > 0
                    ? h('span', { className: 'dsh-ctf-detect-pill is-dl' }, `⬇ ${autoMeta.directUrls.length} 个直链将自动下载`)
                    : null,
                  (autoMeta.remoteEndpoints?.length ?? 0) > 0
                    ? h('button', {
                        type: 'button',
                        className: 'dsh-ctf-detect-pill is-remote',
                        onClick: () => setNeedsRemote(true),
                        title: autoMeta.remoteEndpoints.join(' | '),
                      }, `🌐 检测到远程环境（点击勾选）`)
                    : null,
                  ...(autoMeta.archivePasswords ?? []).map((pw, i) => h('span', { key: `pw-${i}`, className: 'dsh-ctf-detect-pill' }, `🔑 解压密码: ${pw}`)),
                  autoMeta.flagFormat ? h('span', { className: 'dsh-ctf-detect-pill' }, `⚑ 格式: ${autoMeta.flagFormat}`) : null,
                ),
              )
            : null,
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '附件（可多选，大小合计不超过 200 MB）'),
            h('input', {
              ref: fileRef,
              type: 'file',
              multiple: true,
              onChange: e => setFiles(Array.from(e.target.files || [])),
            }),
          ),
          files.length
            ? h('div', { className: 'dsh-ctf-attachment-preview' },
                ...files.map(file => h('span', { key: `${file.name}-${file.size}`, className: 'dsh-ctf-file-chip' }, `${file.name} · ${formatBytes(file.size)}`)),
              )
            : null,
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '附件下载链接（可选，每行一个 URL，自动下载到 附件/）'),
            h('textarea', {
              rows: 2,
              value: attachmentUrls,
              onChange: e => setAttachmentUrls(e.target.value),
              placeholder: 'https://ctf.example.com/files/chall.zip',
            }),
          ),
          h('label', { className: 'dsh-ctf-check' },
            h('input', { type: 'checkbox', checked: needsRemote, onChange: e => setNeedsRemote(e.target.checked) }),
            h('span', null, '需要远程环境'),
          ),
          h('p', { className: 'dsh-ctf-hint' }, '需要远程且有附件：先本地分析；没有附件：直接停下来等。不需要远程：立即开始解题。'),
          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '取消'),
            h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy }, busy ? '创建中…' : '创建题目并派发'),
          ),
        ),
      )
    }

    const AUTH_TYPE_LABELS = {
      password: '账号+密码',
      token: 'API Token',
      cookie: 'Session Cookie',
      password_and_token: '账号+密码+Token',
    }

    function VaultDialog({ onClose }) {
      const state = useStoreState()
      const items = state.snapshot?.vaultList ?? []
      const [editId, setEditId] = useState('')
      const [name, setName] = useState('')
      const [url, setUrl] = useState('')
      const [authType, setAuthType] = useState('password')
      const [account, setAccount] = useState('')
      const [password, setPassword] = useState('')
      const [token, setToken] = useState('')
      const [cookie, setCookie] = useState('')
      const [notes, setNotes] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      function resetForm() {
        setEditId('')
        setName('')
        setUrl('')
        setAuthType('password')
        setAccount('')
        setPassword('')
        setToken('')
        setCookie('')
        setNotes('')
        setError(null)
      }

      function startEdit(entry) {
        setEditId(entry.id)
        setName(entry.name || '')
        setUrl(entry.url || '')
        setAuthType(entry.authType || 'password')
        setAccount(entry.account || '')
        setPassword('')
        setToken('')
        setCookie('')
        setNotes(entry.notes || '')
        setError(null)
      }

      async function save(event) {
        event.preventDefault()
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/vault/save', {
            method: 'POST',
            body: { id: editId || undefined, name, url, authType, account, password, token, cookie, notes },
          })
          acceptSnapshot(data)
          addToast(editId ? '已更新托管平台账号（AES-256-GCM 加密）' : '已保存到加密账号托管库', 'info')
          resetForm()
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      async function remove(id) {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/vault/delete', { method: 'POST', body: { id } })
          acceptSnapshot(data)
          if (editId === id) resetForm()
          addToast('已删除托管账号', 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      async function clearAll() {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/vault/clear', { method: 'POST', body: {} })
          acceptSnapshot(data)
          resetForm()
          addToast('已清空账号托管库', 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      return h(DialogFrame, { title: '🔑 平台账号加密托管库（AES-256-GCM）', onClose, wide: true },
        h('div', { className: 'dsh-ctf-vault' },
          h('p', { className: 'dsh-ctf-hint' }, '所有密码、Token 与 Cookie 均通过 Node crypto AES-256-GCM 加密存于本地 DSH_HOME（前端永不回显明文），仅授权给平台接入会话（agent0）通过 ctf_platform_credentials 按需读取，解题子会话不可见。'),
          items.length === 0
            ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '还没有托管任何平台账号。在下方添加一次，后续比赛可直接下拉一键接入。')
            : h('div', { className: 'dsh-ctf-vault-list' },
                ...items.map(entry => h('div', { key: entry.id, className: 'dsh-ctf-vault-card' },
                  h('div', { className: 'dsh-ctf-vault-main' },
                    h('strong', null, entry.name),
                    h('span', { className: 'dsh-ctf-badge' }, AUTH_TYPE_LABELS[entry.authType] || entry.authType),
                    entry.hasPassword ? h('span', { className: 'dsh-ctf-badge is-solved' }, '已存密码') : null,
                    entry.hasToken ? h('span', { className: 'dsh-ctf-badge is-solved' }, '已存 Token') : null,
                    entry.hasCookie ? h('span', { className: 'dsh-ctf-badge is-solved' }, '已存 Cookie') : null,
                  ),
                  h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, `${entry.url} · ${entry.account || '无账号名'}`),
                  entry.notes ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, entry.notes) : null,
                  h('div', { className: 'dsh-ctf-vault-actions' },
                    h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', onClick: () => openDialog({ type: 'challenge-import', vaultId: entry.id }) }, '接入实战题'),
                    h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => openDialog({ type: 'theory', vaultId: entry.id }) }, '接入理论题'),
                    h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => startEdit(entry) }, '编辑'),
                    h('button', { type: 'button', className: 'dsh-ctf-btn', disabled: busy, onClick: () => { void remove(entry.id) } }, '删除'),
                  ),
                )),
              ),
          h('form', { className: 'dsh-ctf-form dsh-ctf-vault-form', onSubmit: save },
            h('h4', null, editId ? '编辑托管账号（敏感字段留空保留原值）' : '新增托管平台账号'),
            h('div', { className: 'dsh-ctf-two-col' },
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '显示名称'),
                h('input', { type: 'text', value: name, onChange: e => setName(e.target.value), placeholder: '如：DASCTF / XCTF / 校内赛' }),
              ),
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '认证方式'),
                h('select', { value: authType, onChange: e => setAuthType(e.target.value) },
                  h('option', { value: 'password' }, '账号 + 密码'),
                  h('option', { value: 'token' }, 'API Token'),
                  h('option', { value: 'cookie' }, 'Session Cookie'),
                  h('option', { value: 'password_and_token' }, '账号 + 密码 + Token'),
                ),
              ),
            ),
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, '平台地址'),
              h('input', { type: 'url', value: url, onChange: e => setUrl(e.target.value), placeholder: 'https://ctf.example.com', required: true }),
            ),
            h('div', { className: 'dsh-ctf-two-col' },
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '账号 / 用户名（Token/Cookie 模式可选）'),
                h('input', { type: 'text', value: account, onChange: e => setAccount(e.target.value) }),
              ),
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '密码（留空则不改动原值）'),
                h('input', { type: 'password', value: password, onChange: e => setPassword(e.target.value) }),
              ),
            ),
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, 'API Token（可选，如 CTFd Token）'),
              h('input', { type: 'password', value: token, onChange: e => setToken(e.target.value) }),
            ),
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, 'Session Cookie（可选，如 session=...）'),
              h('input', { type: 'password', value: cookie, onChange: e => setCookie(e.target.value) }),
            ),
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, '备注（可选）'),
              h('input', { type: 'text', value: notes, onChange: e => setNotes(e.target.value), placeholder: '如：队名 / 人类赛道 / 需扫码登录' }),
            ),
            h(ErrorLine, { message: error }),
            h('div', { className: 'dsh-ctf-form-actions' },
              items.length > 0 ? h(ConfirmButton, { label: '清空托管库', confirmLabel: '确认清空？', className: 'dsh-ctf-btn', disabled: busy, onConfirm: clearAll }) : null,
              editId ? h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: resetForm }, '取消编辑') : null,
              h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '关闭'),
              h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy }, busy ? '加密保存中…' : (editId ? '更新托管账号' : '加密保存')),
            ),
          ),
          h(BatchImportBox, {
            title: '📥 批量导入平台账号（支持 JSON 数组或 | 分隔行）',
            placeholder: '# 格式：名称 | URL | 认证方式(password/token/cookie) | 账号 | 密码/Token/Cookie\nDASCTF | https://ctf.example.com | password | team01 | pass123\nCTFd | https://ctfd.example.com | token | bot | ctfd_xxx',
            endpoint: '/vault/import-batch',
            onImported: (data) => {
              acceptSnapshot(data)
              addToast(`已批量加密导入 ${(data.imported || []).length} 个平台账号${(data.errors || []).length ? `（${data.errors.length} 条失败）` : ''}`, (data.errors || []).length ? 'warn' : 'success')
            },
          }),
        ),
      )
    }

    function BatchImportBox({ title, placeholder, endpoint, onImported }) {
      const [text, setText] = useState('')
      const [busy, setBusy] = useState(false)
      const [err, setErr] = useState(null)
      async function runImport() {
        if (!text.trim() || busy) return
        setBusy(true); setErr(null)
        try {
          const data = await api(endpoint, { method: 'POST', body: { text } })
          setText('')
          onImported(data)
        } catch (e) {
          setErr(e?.message ?? String(e))
        } finally {
          setBusy(false)
        }
      }
      return h('details', { className: 'dsh-ctf-evidence-fold', style: { marginTop: '6px' } },
        h('summary', null, title),
        h('div', { className: 'dsh-ctf-form', style: { marginTop: '6px' } },
          h('textarea', { rows: 4, value: text, onChange: e => setText(e.target.value), placeholder }),
          h(ErrorLine, { message: err }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle', disabled: busy || !text.trim(), onClick: () => { void runImport() } }, busy ? '导入中…' : '解析并加密导入'),
          ),
        ),
      )
    }

    function ChallengeImportDialog({ onClose, initialVaultId }) {
      const state = useStoreState()
      const vaultList = state.snapshot?.vaultList ?? []
      const [vaultId, setVaultId] = useState(initialVaultId || '')
      const picked = vaultList.find(item => item.id === vaultId) || null
      const [url, setUrl] = useState(() => picked?.url || '')
      const [authType, setAuthType] = useState(() => picked?.authType || 'password')
      const [account, setAccount] = useState(() => picked?.account || '')
      const [password, setPassword] = useState('')
      const [token, setToken] = useState('')
      const [cookie, setCookie] = useState('')
      const [saveToVault, setSaveToVault] = useState(() => !initialVaultId)
      const [profileName, setProfileName] = useState(() => picked?.name || '')
      const [autoDownloadAttachments, setAutoDownloadChecked] = useState(() => state.snapshot?.settings?.autoDownloadAttachments !== false)
      const [autoSubmit, setAutoSubmitChecked] = useState(() => Boolean(state.snapshot?.settings?.autoSubmitFlag))
      const [autoStartSolvers, setAutoStartSolversChecked] = useState(() => state.snapshot?.settings?.autoStartSolvers !== false)
      const [autoManageContainers, setAutoManageContainersChecked] = useState(() => state.snapshot?.settings?.autoManageContainers !== false)
      const [contestFlagFormat, setContestFlagFormat] = useState(() => state.snapshot?.settings?.contestFlagFormat || '')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      function onPickVault(nextId) {
        setVaultId(nextId)
        const entry = vaultList.find(item => item.id === nextId)
        if (entry) {
          setUrl(entry.url || '')
          setAccount(entry.account || '')
          setAuthType(entry.authType || 'password')
          setProfileName(entry.name || '')
          setPassword('')
          setToken('')
          setCookie('')
          setSaveToVault(false)
        }
      }

      async function submit(event) {
        event.preventDefault()
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/challenge/import/start', {
            method: 'POST',
            body: {
              url,
              authType,
              account,
              password,
              token,
              cookie,
              vaultId: vaultId || undefined,
              saveToVault,
              profileName,
              autoDownloadAttachments,
              autoSubmit,
              autoStartSolvers,
              autoManageContainers,
              contestFlagFormat: contestFlagFormat.trim(),
              maxConcurrentAgents: 0,
            },
          })
          acceptSnapshot(data)
          addToast('实战题平台接入会话已启动（凭据已 AES-256-GCM 加密托管）；agent0 会自行拉题并建目录', 'info')
          onClose()
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      return h(DialogFrame, { title: '接入平台并自动拉题', onClose },
        h('form', { className: 'dsh-ctf-form', onSubmit: submit },
          h('p', { className: 'dsh-ctf-muted' }, '可直接选择「加密账号托管库」中已存平台，或现场填写密码 / Token / Cookie。凭据通过专用工具隔离给 agent0，不写入解题子会话。'),
          vaultList.length > 0
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, '从账号托管库一键选择'),
                h('select', { value: vaultId, onChange: e => onPickVault(e.target.value) },
                  h('option', { value: '' }, '（手动输入新平台）'),
                  ...vaultList.map(entry => h('option', { key: entry.id, value: entry.id }, `${entry.name} — ${entry.account || entry.authType} (${entry.url})`)),
                ),
              )
            : null,
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '平台地址'),
            h('input', { type: 'url', value: url, onChange: e => setUrl(e.target.value), placeholder: 'https://ctf.example.com', required: true, autoFocus: true }),
          ),
          h('div', { className: 'dsh-ctf-two-col' },
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, '认证方式'),
              h('select', { value: authType, onChange: e => setAuthType(e.target.value) },
                h('option', { value: 'password' }, '账号 + 密码'),
                h('option', { value: 'token' }, 'API Token'),
                h('option', { value: 'cookie' }, 'Session Cookie'),
                h('option', { value: 'password_and_token' }, '账号 + 密码 + Token'),
              ),
            ),
            (authType === 'password' || authType === 'password_and_token')
              ? h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '账号'),
                  h('input', { type: 'text', value: account, onChange: e => setAccount(e.target.value) }),
                )
              : h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '账号（可选备注）'),
                  h('input', { type: 'text', value: account, onChange: e => setAccount(e.target.value), placeholder: authType === 'cookie' ? 'cookie-session' : 'token-auth' }),
                ),
          ),
          (authType === 'password' || authType === 'password_and_token')
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, picked?.hasPassword ? '密码（已托管，留空直接使用托管密码）' : '密码'),
                h('input', { type: 'password', value: password, onChange: e => setPassword(e.target.value) }),
              )
            : null,
          (authType === 'token' || authType === 'password_and_token')
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, picked?.hasToken ? 'API Token（已托管，留空直接使用）' : 'API Token'),
                h('input', { type: 'password', value: token, onChange: e => setToken(e.target.value) }),
              )
            : null,
          authType === 'cookie'
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, picked?.hasCookie ? 'Session Cookie（已托管，留空直接使用）' : 'Session Cookie'),
                h('input', { type: 'password', value: cookie, onChange: e => setCookie(e.target.value) }),
              )
            : null,
          h('label', { className: 'dsh-ctf-switch' },
            h('input', { type: 'checkbox', checked: saveToVault, onChange: e => setSaveToVault(e.target.checked) }),
            h('span', null, '保存到本地加密账号托管库（AES-256-GCM，下次免重复输入）'),
          ),
          saveToVault
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, '托管备注名（可选）'),
                h('input', { type: 'text', value: profileName, onChange: e => setProfileName(e.target.value), placeholder: '如：DASCTF 2026' }),
              )
            : null,
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '本场提交 Flag 格式（可选，软校验防交错）'),
            h('input', { type: 'text', value: contestFlagFormat, onChange: e => setContestFlagFormat(e.target.value), placeholder: '如 flag{} / DASCTF{} / CISCN{uuid}' }),
            h('div', { className: 'dsh-ctf-detect-pills', style: { marginTop: '4px' } },
              ...['flag{}', 'DASCTF{}', 'CISCN{}', 'flag{uuid}'].map(preset =>
                h('button', { key: preset, type: 'button', className: 'dsh-ctf-detect-pill', onClick: () => setContestFlagFormat(preset) }, preset)),
            ),
          ),
          h('label', { className: 'dsh-ctf-switch' },
            h('input', { type: 'checkbox', checked: autoDownloadAttachments, onChange: e => setAutoDownloadChecked(e.target.checked) }),
            h('span', null, '自动下载附件：拉题时自动通过同源鉴权下载附件到各题 附件/ 目录（默认开启）'),
          ),
          h('label', { className: 'dsh-ctf-switch' },
            h('input', { type: 'checkbox', checked: autoStartSolvers, onChange: e => setAutoStartSolversChecked(e.target.checked) }),
            h('span', null, '自动发车解题：默认开启（一题一 Agent 不限并发）；关闭则先停留在“待调”供你手动调节方向/技能'),
          ),
          h('label', { className: 'dsh-ctf-switch' },
            h('input', { type: 'checkbox', checked: autoManageContainers, onChange: e => setAutoManageContainersChecked(e.target.checked) }),
            h('span', null, '自动开关容器：由 agent0 自动调用平台接口开启/关闭/轮转靶机容器（默认开启）'),
          ),
          h('label', { className: 'dsh-ctf-switch' },
            h('input', { type: 'checkbox', checked: autoSubmit, onChange: e => setAutoSubmitChecked(e.target.checked) }),
            h('span', null, '自动提交 Flag：开启后由 agent0 自动向平台提交候选 flag；关闭则仅本地记录等待手动确认'),
          ),
          h('p', { className: 'dsh-ctf-hint' }, '已打破并发限制：默认不限 Agent（一题一独立 Agent，按题面与附件魔数自动路由最优技能）。以上开关可在左侧「自动化与并发控制台」随时切换。'),
          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => openDialog({ type: 'vault' }) }, '管理托管库'),
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '取消'),
            h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy }, busy ? '启动中…' : '启动拉题'),
          ),
        ),
      )
    }

    function TheoryDialog({ onClose, initialVaultId }) {
      const state = useStoreState()
      const vaultList = state.snapshot?.vaultList ?? []
      const [vaultId, setVaultId] = useState(initialVaultId || '')
      const picked = vaultList.find(item => item.id === vaultId) || null
      const [url, setUrl] = useState(() => picked?.url || '')
      const [authType, setAuthType] = useState(() => picked?.authType || 'password')
      const [account, setAccount] = useState(() => picked?.account || '')
      const [password, setPassword] = useState('')
      const [token, setToken] = useState('')
      const [cookie, setCookie] = useState('')
      const [saveToVault, setSaveToVault] = useState(() => !initialVaultId)
      const [profileName, setProfileName] = useState(() => picked?.name || '')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      function onPickVault(nextId) {
        setVaultId(nextId)
        const entry = vaultList.find(item => item.id === nextId)
        if (entry) {
          setUrl(entry.url || '')
          setAccount(entry.account || '')
          setAuthType(entry.authType || 'password')
          setProfileName(entry.name || '')
          setPassword('')
          setToken('')
          setCookie('')
          setSaveToVault(false)
        }
      }

      async function submit(event) {
        event.preventDefault()
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/theory/start', {
            method: 'POST',
            body: { url, authType, account, password, token, cookie, vaultId: vaultId || undefined, saveToVault, profileName },
          })
          acceptSnapshot(data)
          addToast('理论题平台接入会话已启动（凭据已 AES-256-GCM 加密托管）', 'info')
          onClose()
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      return h(DialogFrame, { title: '接入理论题平台', onClose },
        h('form', { className: 'dsh-ctf-form', onSubmit: submit },
          h('p', { className: 'dsh-ctf-muted' }, 'agent0 会通过加密隔离工具读取凭据并拉题；之后由三个分段作答、一个全卷作答和一个裁决会话协作。'),
          vaultList.length > 0
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, '从账号托管库一键选择'),
                h('select', { value: vaultId, onChange: e => onPickVault(e.target.value) },
                  h('option', { value: '' }, '（手动输入新平台）'),
                  ...vaultList.map(entry => h('option', { key: entry.id, value: entry.id }, `${entry.name} — ${entry.account || entry.authType} (${entry.url})`)),
                ),
              )
            : null,
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '平台地址'),
            h('input', { type: 'url', value: url, onChange: e => setUrl(e.target.value), placeholder: 'https://ctf.example.com', required: true, autoFocus: true }),
          ),
          h('div', { className: 'dsh-ctf-two-col' },
            h('label', { className: 'dsh-ctf-field' },
              h('span', null, '认证方式'),
              h('select', { value: authType, onChange: e => setAuthType(e.target.value) },
                h('option', { value: 'password' }, '账号 + 密码'),
                h('option', { value: 'token' }, 'API Token'),
                h('option', { value: 'cookie' }, 'Session Cookie'),
                h('option', { value: 'password_and_token' }, '账号 + 密码 + Token'),
              ),
            ),
            (authType === 'password' || authType === 'password_and_token')
              ? h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '账号'),
                  h('input', { type: 'text', value: account, onChange: e => setAccount(e.target.value) }),
                )
              : h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '账号（可选备注）'),
                  h('input', { type: 'text', value: account, onChange: e => setAccount(e.target.value), placeholder: authType === 'cookie' ? 'cookie-session' : 'token-auth' }),
                ),
          ),
          (authType === 'password' || authType === 'password_and_token')
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, picked?.hasPassword ? '密码（已托管，留空直接使用）' : '密码'),
                h('input', { type: 'password', value: password, onChange: e => setPassword(e.target.value) }),
              )
            : null,
          (authType === 'token' || authType === 'password_and_token')
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, picked?.hasToken ? 'API Token（已托管，留空直接使用）' : 'API Token'),
                h('input', { type: 'password', value: token, onChange: e => setToken(e.target.value) }),
              )
            : null,
          authType === 'cookie'
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, picked?.hasCookie ? 'Session Cookie（已托管，留空直接使用）' : 'Session Cookie'),
                h('input', { type: 'password', value: cookie, onChange: e => setCookie(e.target.value) }),
              )
            : null,
          h('label', { className: 'dsh-ctf-switch' },
            h('input', { type: 'checkbox', checked: saveToVault, onChange: e => setSaveToVault(e.target.checked) }),
            h('span', null, '保存到本地加密账号托管库（AES-256-GCM）'),
          ),
          saveToVault
            ? h('label', { className: 'dsh-ctf-field' },
                h('span', null, '托管备注名（可选）'),
                h('input', { type: 'text', value: profileName, onChange: e => setProfileName(e.target.value), placeholder: '如：校内理论赛' }),
              )
            : null,
          h('p', { className: 'dsh-ctf-hint' }, '凭据加密保存于本地 .ctf/secrets/theory.enc.json，仅 agent0 可调用 ctf_platform_credentials 获取。'),
          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => openDialog({ type: 'vault' }) }, '管理托管库'),
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '取消'),
            h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy }, busy ? '启动中…' : '启动理论题流程'),
          ),
        ),
      )
    }

    function ReportDialog({ onClose }) {
      const state = useStoreState()
      const solved = (state.snapshot?.challenges ?? []).filter(c => c.status === 'solved')
      const [file, setFile] = useState(null)
      const [overwriteArmed, setOverwriteArmed] = useState(false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      useEffect(() => {
        if (!overwriteArmed) return undefined
        const t = window.setTimeout(() => setOverwriteArmed(false), 5000)
        return () => window.clearTimeout(t)
      }, [overwriteArmed])
      async function submit(event) {
        event.preventDefault()
        if (busy) return
        if (!file) {
          setError('请选择比赛模板文件')
          return
        }
        if (state.snapshot?.report?.outputs && !overwriteArmed) {
          setOverwriteArmed(true)
          return
        }
        setOverwriteArmed(false)
        setBusy(true)
        setError(null)
        try {
          const data = await api('/report/start', {
            method: 'POST',
            body: { templateName: file.name, templateBase64: await fileToBase64(file) },
          })
          acceptSnapshot(data)
          addToast('已开始生成题解；agent0 正在提取模板', 'info')
          onClose()
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      return h(DialogFrame, { title: '生成总题解', onClose },
        h('form', { className: 'dsh-ctf-form', onSubmit: submit },
          h('p', { className: 'dsh-ctf-muted' }, `将把当前 ${solved.length} 道已确认解出的实战题交给写手；每题一个写手。理论题不会写入题解。`),
          h('label', { className: 'dsh-ctf-field' },
            h('span', null, '比赛模板'),
            h('input', {
              type: 'file',
              accept: '.docx,.md,.markdown,.pdf,.txt',
              onChange: e => setFile(e.target.files?.[0] ?? null),
              required: true,
            }),
          ),
          h('p', { className: 'dsh-ctf-hint' }, '不同比赛使用不同模板；模板由你每次上传。也会重新生成总WP.md、总WP.docx、总WP.pdf。'),
          overwriteArmed
            ? h('div', { className: 'dsh-ctf-inline-error' }, '将重新生成并覆盖现有的总WP.md、总WP.docx、总WP.pdf；请再次点击右侧按钮确认。')
            : null,
          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '取消'),
            h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy || !file }, busy ? '启动中…' : (overwriteArmed ? '确认覆盖并生成' : '上传模板并开始')),
          ),
        ),
      )
    }

    function ResetDialog({ onClose }) {
      const state = useStoreState()
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      async function reset() {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/reset', { method: 'POST', body: {} })
          acceptSnapshot(data)
          setStore({ dialog: { type: 'init' } })
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      return h(DialogFrame, { title: '更换 CTF 根目录', onClose },
        h('div', { className: 'dsh-ctf-form' },
          h('p', { className: 'dsh-ctf-muted' }, '这会退出当前 CTF 根目录并回到初始化。旧目录里的文件、三个 DSH 工作区及会话都会保留；重新选择旧目录会恢复原来的状态。'),
          state.snapshot?.root ? h('pre', { className: 'dsh-ctf-description' }, state.snapshot.root) : null,
          h('p', { className: 'dsh-ctf-hint' }, '如果有 CTF 会话仍在运行，需要先等待结束或停止。'),
          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '取消'),
            h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy, onClick: reset }, busy ? '处理中…' : '更换根目录'),
          ),
        ),
      )
    }

    function ChallengeDialog({ challengeId, initialEdit = false, onClose }) {
      const state = useStoreState()
      const challenge = state.snapshot?.challenges?.find(item => item.id === challengeId)
      const allCategories = state.snapshot?.categories?.length ? state.snapshot.categories : ['Web', 'Pwn', 'Re', 'Crypto', 'Misc', 'Forensics', 'AI', 'Mobile', 'OSINT', 'Blockchain', 'Hardware', 'Cloud', 'AWDP']
      const [editMode, setEditMode] = useState(Boolean(initialEdit))
      const [remoteText, setRemoteText] = useState('')
      const [attachUrlText, setAttachUrlText] = useState('')
      const [editTitle, setEditTitle] = useState(() => challenge?.title || '')
      const [editCat, setEditCat] = useState(() => challenge?.category || 'Misc')
      const [editCustomCat, setEditCustomCat] = useState('')
      const [editDesc, setEditDesc] = useState(() => challenge?.description || '')
      const [editNeedsRemote, setEditNeedsRemote] = useState(() => (challenge?.needsRemote === null ? 'null' : (challenge?.needsRemote ? 'true' : 'false')))
      const [editExclude, setEditExclude] = useState(() => Boolean(challenge?.excludeFromAuto))
      const [editSkills, setEditSkills] = useState(() => (challenge?.preferredSkills || []).join(', '))
      const [editFmt, setEditFmt] = useState(() => challenge?.flagFormat || '')
      const [editCompute, setEditCompute] = useState(() => challenge?.preferredCompute || 'local')
      const [editPriority, setEditPriority] = useState(() => challenge?.priority || 'normal')
      const [editNotes, setEditNotes] = useState(() => challenge?.customNotes || '')
      const [editRemoveFiles, setEditRemoveFiles] = useState([])
      const [editAddFiles, setEditAddFiles] = useState([])
      const [notifySolver, setNotifySolver] = useState(true)
      const [modelCatalog, setModelCatalog] = useState(null)
      const [modelPick, setModelPick] = useState(() => challenge?.modelOverride || null)
      const [probingModel, setProbingModel] = useState(false)
      const [localProbe, setLocalProbe] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)
      const addFileRef = useRef(null)
      useEffect(() => {
        if (!challenge) return
        setEditTitle(challenge.title || '')
        setEditCat(challenge.category || 'Misc')
        setEditDesc(challenge.description || '')
        setEditNeedsRemote(challenge.needsRemote === null ? 'null' : (challenge.needsRemote ? 'true' : 'false'))
        setEditExclude(Boolean(challenge.excludeFromAuto))
        setEditSkills((challenge.preferredSkills || []).join(', '))
        setEditFmt(challenge.flagFormat || '')
        setEditCompute(challenge.preferredCompute || 'local')
        setEditPriority(challenge.priority || 'normal')
        setEditNotes(challenge.customNotes || '')
        setEditRemoveFiles([])
      }, [challenge?.id, challenge?.updatedAt])
      useEffect(() => {
        let alive = true
        void api('/models/catalog').then(data => { if (alive) setModelCatalog(data) }).catch(() => {})
        return () => { alive = false }
      }, [])
      useEffect(() => {
        setModelPick(challenge?.modelOverride || null)
      }, [challenge?.modelOverride?.provider, challenge?.modelOverride?.model, challenge?.modelOverride?.reasoningEffort])
      async function probeThisModel() {
        const target = modelPick || challenge?.currentModel || modelCatalog?.defaultSelection
        if (!target?.provider || !target?.model) {
          setError('请先选择一个模型再测活')
          return
        }
        setProbingModel(true); setError(null)
        try {
          const data = await api('/models/probe', { method: 'POST', body: { selection: target } })
          const r = data?.results?.[0]
          setLocalProbe(r ? { ok: Boolean(r.ok), latencyMs: r.latencyMs ?? 0, shortMessage: r.ok ? `可用 · ${r.latencyMs}ms` : (r.error?.shortMessage || '不可用'), preview: r.preview || '' } : null)
          if (data.summary) setStore({ snapshot: { ...(store.snapshot || {}), models: data.summary } })
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setProbingModel(false)
        }
      }
      if (!challenge) {
        return h(DialogFrame, { title: '题目详情', onClose }, h('p', null, '题目不存在或状态已更新。'))
      }
      async function switchThisModel(resume = true) {
        setBusy(true); setError(null)
        try {
          const data = await api('/models/switch-challenge', {
            method: 'POST',
            body: { challengeId, selection: modelPick, resume },
          })
          acceptSnapshot(data)
          addToast(
            data.selection
              ? `已切换本题模型为 ${data.selection.provider}/${data.selection.model}${data.selection.reasoningEffort ? ` · 思考:${formatEffortShort(data.selection.reasoningEffort)}` : ''}${data.resumed ? ' 并续跑' : ''}`
              : '已恢复跟随主控模型策略',
            'success',
          )
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      async function saveTriage(includeCore = false) {
        setBusy(true); setError(null)
        try {
          const finalCat = editCat === CUSTOM_CATEGORY ? (editCustomCat.trim() || challenge.category) : editCat
          const payload = {
            challengeId,
            category: finalCat,
            preferredSkills: editSkills.split(/[,，\s]+/).map(s => s.trim()).filter(Boolean),
            flagFormat: editFmt.trim(),
            preferredCompute: editCompute,
            priority: editPriority,
            customNotes: editNotes,
            excludeFromAuto: editExclude,
          }
          if (includeCore) {
            if (!editTitle.trim()) throw new Error('题目名称不能为空')
            payload.title = editTitle.trim()
            if (editDesc.trim()) payload.description = editDesc
            payload.needsRemote = editNeedsRemote === 'null' ? null : editNeedsRemote === 'true'
            payload.notifySolver = Boolean(notifySolver)
            if (editRemoveFiles.length > 0) payload.removeAttachments = editRemoveFiles
            if (editAddFiles.length > 0) {
              const totalBytes = editAddFiles.reduce((s, f) => s + f.size, 0)
              if (totalBytes > 200 * 1024 * 1024) throw new Error('追加附件总大小不能超过 200 MB')
              payload.addAttachments = []
              for (const f of editAddFiles) {
                payload.addAttachments.push({ name: f.name, dataBase64: await fileToBase64(f) })
              }
            }
          }
          const data = await api('/challenge/update', { method: 'POST', body: payload })
          acceptSnapshot(data)
          if (includeCore) {
            setEditAddFiles([])
            setEditRemoveFiles([])
            setEditMode(false)
            if (addFileRef.current) addFileRef.current.value = ''
            addToast('已保存题目修改', 'success')
          } else {
            addToast('已保存手动调节配置', 'success')
          }
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      async function toggleFreeze() {
        setBusy(true); setError(null)
        try {
          const next = !challenge.excludeFromAuto
          const data = await api('/challenge/update', { method: 'POST', body: { challengeId, excludeFromAuto: next } })
          acceptSnapshot(data)
          addToast(next ? '已冻结本题：不再自动调度或抢占容器' : '已解除冻结', 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      async function deleteThisChallenge() {
        setBusy(true); setError(null)
        try {
          const data = await api('/challenge/delete', { method: 'POST', body: { challengeId } })
          acceptSnapshot(data)
          onClose()
          addToast(data?.dirDeleteWarning || '已删除题目', data?.dirDeleteWarning ? 'warn' : 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      async function triggerContainer(action) {
        setBusy(true); setError(null)
        try {
          const data = await api('/challenge/container', { method: 'POST', body: { challengeId, action } })
          acceptSnapshot(data)
          addToast(action === 'stop' ? '已请求 agent0 关闭容器' : '已请求 agent0 开启容器', 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      async function submitRemote(event) {
        event.preventDefault()
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/challenge/remote', { method: 'POST', body: { challengeId, text: remoteText } })
          acceptSnapshot(data)
          setRemoteText('')
          addToast('远程环境信息已发送，解题会话已唤醒', 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      async function verify(verdict) {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await api('/challenge/verify', { method: 'POST', body: { challengeId, verdict } })
          acceptSnapshot(data)
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }
      async function copyFlag(flag) {
        try {
          await navigator.clipboard.writeText(flag)
          addToast('flag 已复制', 'info')
        } catch (err) {
          setError('复制失败：请手动选中复制')
        }
      }
      const isSolved = challenge.status === 'solved'
      const canValidate = challenge.status === 'candidate' && challenge.candidateFlag
      const autoSubmitOn = Boolean(state.snapshot?.settings?.autoSubmitFlag)
      const hasPlatform = Boolean(state.snapshot?.ctfImport?.sessionId)
      const canManualSubmit = Boolean(canValidate && hasPlatform && !['submitting', 'queued'].includes(challenge.submissionStatus))
      const compact = isSolved || Boolean(canValidate)
      const submissionLine = challenge.submissionStatus === 'submitting'
        ? '提交中：agent0 正在向平台提交，超过 5 分钟会自动回落到手动验证。'
        : challenge.submissionStatus === 'queued'
          ? '已排队，等待 agent0 空闲后提交。'
          : challenge.submissionStatus === 'failed' || challenge.submissionStatus === 'unknown'
            ? `提交未成功：${challenge.submissionMessage || '请手动验证'}`
            : challenge.submissionStatus === 'rejected'
              ? `平台判定错误：${challenge.submissionMessage || 'flag 不正确'}`
              : (canValidate && !autoSubmitOn)
                ? '当前「自动提交 Flag」已关闭：请手动验证后点“正确/不正确”，或点“交给 agent0 提交”做单题提交。'
                : null

      async function runDownloadUrls() {
        const urls = attachUrlText.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
        if (!urls.length || busy) return
        setBusy(true)
        setError(null)
        try {
          const data = await downloadChallengeAttachments(challengeId, urls)
          if (data) setAttachUrlText('')
        } finally {
          setBusy(false)
        }
      }
      return h(DialogFrame, { title: `${challenge.category} / ${challenge.title}`, onClose, wide: !compact },
        h('div', { className: 'dsh-ctf-detail' },
          h('div', { className: 'dsh-ctf-detail-top', style: { flexWrap: 'wrap', gap: '6px' } },
            h('span', { className: `dsh-ctf-badge is-${challengeTone(challenge)}` }, challengeStage(challenge)),
            challenge.excludeFromAuto ? h('span', { className: 'dsh-ctf-badge' }, '已冻结') : null,
            h('span', { className: 'dsh-ctf-detail-path' }, `CTF/${challenge.relativeDir}`),
            h('div', { style: { marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' } },
              h('button', {
                type: 'button',
                className: `dsh-ctf-btn dsh-ctf-btn-subtle${editMode ? ' dsh-ctf-btn-primary' : ''}`,
                disabled: busy,
                onClick: () => setEditMode(v => !v),
              }, h(EditIcon, { size: 10 }), editMode ? '收起编辑' : '编辑题目'),
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                disabled: busy,
                onClick: () => { void toggleFreeze() },
                title: '冻结后“一键开始”和自动容器调度将跳过本题',
              }, challenge.excludeFromAuto ? '解除冻结' : '冻结'),
              h(ConfirmButton, {
                label: '删除题目',
                confirmLabel: '确认删除？',
                icon: h(TrashIcon, { size: 10 }),
                disabled: busy,
                title: '删除题目记录及其本地目录（无弹窗拦截）',
                onConfirm: deleteThisChallenge,
              }),
            ),
          ),
          editMode
            ? h('section', { className: 'dsh-ctf-set-card', style: { marginBottom: '8px' } },
                h('h4', null, '修改题目信息与附件'),
                h('div', { className: 'dsh-ctf-two-col' },
                  h('label', { className: 'dsh-ctf-field' },
                    h('span', null, '题目名称'),
                    h('input', { type: 'text', value: editTitle, onChange: e => setEditTitle(e.target.value), required: true }),
                  ),
                  h('label', { className: 'dsh-ctf-field' },
                    h('span', null, '方向'),
                    h('select', { value: allCategories.includes(editCat) ? editCat : (editCat === CUSTOM_CATEGORY ? CUSTOM_CATEGORY : editCat), onChange: e => setEditCat(e.target.value) },
                      ...allCategories.map(item => h('option', { key: item, value: item }, item)),
                      !allCategories.includes(editCat) && editCat !== CUSTOM_CATEGORY ? h('option', { value: editCat }, editCat) : null,
                      h('option', { value: CUSTOM_CATEGORY }, '自定义方向…'),
                    ),
                  ),
                ),
                editCat === CUSTOM_CATEGORY
                  ? h('label', { className: 'dsh-ctf-field' },
                      h('span', null, '自定义方向名'),
                      h('input', { type: 'text', value: editCustomCat, onChange: e => setEditCustomCat(e.target.value), placeholder: '如 Blockchain / IoT' }),
                    )
                  : null,
                h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '完整题目描述（同步重写 题目描述.md）'),
                  h('textarea', { rows: 6, value: editDesc, onChange: e => setEditDesc(e.target.value) }),
                ),
                h('div', { className: 'dsh-ctf-two-col' },
                  h('label', { className: 'dsh-ctf-field' },
                    h('span', null, '需要远程容器'),
                    h('select', { value: editNeedsRemote, onChange: e => setEditNeedsRemote(e.target.value) },
                      h('option', { value: 'false' }, '否（纯本地/附件题）'),
                      h('option', { value: 'true' }, '是（需要远程靶机）'),
                      h('option', { value: 'null' }, '待定（平台未标明）'),
                    ),
                  ),
                  h('label', { className: 'dsh-ctf-field' },
                    h('span', null, '优先级'),
                    h('select', { value: editPriority, onChange: e => setEditPriority(e.target.value) },
                      h('option', { value: 'high' }, '高优'),
                      h('option', { value: 'normal' }, '普通'),
                      h('option', { value: 'low' }, '低优'),
                    ),
                  ),
                ),
                h('div', { className: 'dsh-ctf-two-col' },
                  h('label', { className: 'dsh-ctf-field' },
                    h('span', null, 'Flag 格式（留空跟随赛制）'),
                    h('input', { type: 'text', value: editFmt, onChange: e => setEditFmt(e.target.value), placeholder: state.snapshot?.settings?.contestFlagFormat || 'flag{}' }),
                  ),
                  h('label', { className: 'dsh-ctf-field' },
                    h('span', null, '推荐算力'),
                    h('select', { value: editCompute, onChange: e => setEditCompute(e.target.value) },
                      h('option', { value: 'local' }, '本机 Windows'),
                      h('option', { value: 'wsl' }, '本地 WSL-Kali'),
                      h('option', { value: 'remote_linux' }, '远程 Linux'),
                      h('option', { value: 'remote_windows' }, '远程 Windows'),
                    ),
                  ),
                ),
                h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '优先技能（逗号分隔）'),
                  h('input', { type: 'text', value: editSkills, onChange: e => setEditSkills(e.target.value) }),
                ),
                h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '人工补充提示'),
                  h('textarea', { rows: 2, value: editNotes, onChange: e => setEditNotes(e.target.value), placeholder: '如：重点看某个端口或附件提示' }),
                ),
                (challenge.attachments ?? []).length > 0
                  ? h('div', { className: 'dsh-ctf-field' },
                      h('span', null, '已有附件（勾选即可在保存时移除）'),
                      h('div', { style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
                        ...(challenge.attachments ?? []).map(f => {
                          const checked = editRemoveFiles.includes(f.file)
                          return h('label', { key: f.file, style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' } },
                            h('input', {
                              type: 'checkbox',
                              checked,
                              onChange: e => setEditRemoveFiles(prev => e.target.checked ? [...prev, f.file] : prev.filter(x => x !== f.file)),
                            }),
                            h('span', { style: checked ? { textDecoration: 'line-through', opacity: 0.6 } : {} }, `${f.file} · ${formatBytes(f.size)}`),
                          )
                        }),
                      ),
                    )
                  : null,
                h('label', { className: 'dsh-ctf-field' },
                  h('span', null, '追加本地附件（可多选，<= 200 MB）'),
                  h('input', { ref: addFileRef, type: 'file', multiple: true, onChange: e => setEditAddFiles(Array.from(e.target.files ?? [])) }),
                ),
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap', fontSize: '12px' } },
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                    h('input', { type: 'checkbox', checked: editExclude, onChange: e => setEditExclude(e.target.checked) }),
                    '冻结本题（不自动启动/开容器）',
                  ),
                  h('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                    h('input', { type: 'checkbox', checked: notifySolver, onChange: e => setNotifySolver(e.target.checked) }),
                    '保存后通知解题会话',
                  ),
                ),
                h('div', { className: 'dsh-ctf-form-actions' },
                  h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: () => setEditMode(false) }, '取消'),
                  h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void saveTriage(true) } }, busy ? '保存中…' : '保存题目修改'),
                ),
              )
            : null,
          challenge.error ? h('div', { className: 'dsh-ctf-form-error' }, challenge.error) : null,

          h('section', { className: 'dsh-ctf-model-box' },
            h('div', { className: 'dsh-ctf-cloud-head' },
              h('strong', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } }, h(CpuIcon, { size: 12 }), '本题模型'),
              h('span', { className: 'dsh-ctf-muted dsh-ctf-small' },
                challenge.currentModel
                  ? `当前：${challenge.currentModel.provider} / ${challenge.currentModel.model}${challenge.currentModel.reasoningEffort ? ` · 思考:${formatEffortShort(challenge.currentModel.reasoningEffort)}` : ''}`
                  : '跟随主控策略'),
            ),
            challenge.modelError
              ? h('div', { className: 'dsh-ctf-inline-error', style: { margin: '2px 0' } }, `模型报错：${challenge.modelError.shortMessage}`)
              : null,
            challenge.modelRetry
              ? h('div', { className: 'dsh-ctf-inline-error', style: { margin: '2px 0' } }, `退避重试中 #${challenge.modelRetry.retry || 1}：${challenge.modelRetry.shortMessage || ''}`)
              : null,
            h('div', { className: 'dsh-ctf-probe-row' },
              h(ModelSelectorRow, {
                catalog: modelCatalog,
                value: modelPick,
                allowDefault: true,
                defaultLabel: '跟随主控默认策略',
                hideEffortSelect: true,
                onChange: setModelPick,
                disabled: busy,
              }),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy || probingModel, onClick: () => { void probeThisModel() } }, probingModel ? '测活中…' : '测活'),
              h(ProbeBadge, { result: localProbe || state.snapshot?.models?.probeResults?.[probeKeyOf(modelPick || challenge?.currentModel)], probing: probingModel }),
            ),
            h(ReasoningEffortPicker, {
              catalog: modelCatalog,
              value: modelPick || challenge.currentModel || modelCatalog?.defaultSelection,
              onChange: setModelPick,
              disabled: busy,
              compact: true,
              label: '本题思考推理等级',
            }),
            h('div', { className: 'dsh-ctf-cloud-actions' },
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void switchThisModel(true) } }, '切换本题模型并续跑'),
              challenge.modelOverride
                ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: () => { setModelPick(null); void api('/models/switch-challenge', { method: 'POST', body: { challengeId, selection: null, resume: false } }).then(d => { acceptSnapshot(d); addToast('已恢复跟随主控模型策略', 'info') }).catch(e => setError(e.message)) } }, '恢复跟随主控')
                : null,
            ),
          ),

          canValidate ? h('div', { className: 'dsh-ctf-candidate' },
            h('div', { className: 'dsh-ctf-candidate-title' }, '候选 flag'),
            h('div', { className: 'dsh-ctf-flag-row' },
              h('code', { className: 'dsh-ctf-flag is-highlight' }, challenge.candidateFlag),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', onClick: () => copyFlag(challenge.candidateFlag) }, '复制'),
            ),
            submissionLine ? h('div', { className: 'dsh-ctf-submit-line' }, submissionLine) : null,
            h('div', { className: 'dsh-ctf-verify-actions' },
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-good', disabled: busy, onClick: () => verify('correct') }, '正确'),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-bad', disabled: busy, onClick: () => verify('incorrect') }, '不正确'),
              canManualSubmit
                ? h('button', {
                    type: 'button',
                    className: 'dsh-ctf-btn dsh-ctf-btn-primary',
                    disabled: busy,
                    onClick: async () => {
                      setBusy(true)
                      setError(null)
                      try { await submitChallengeNow(challengeId) } finally { setBusy(false) }
                    },
                  }, '交给 agent0 提交')
                : null,
            ),
            challenge.candidateEvidence
              ? h('details', { className: 'dsh-ctf-evidence-fold' },
                  h('summary', null, '查看上报理由'),
                  h('pre', { className: 'dsh-ctf-evidence' }, challenge.candidateEvidence),
                )
              : null,
          ) : null,

          isSolved ? h('div', { className: 'dsh-ctf-solvedbox' },
            h('div', { className: 'dsh-ctf-candidate-title' }, '本题已解出'),
            h('div', { className: 'dsh-ctf-flag-row' },
              h('code', { className: 'dsh-ctf-flag is-highlight' }, challenge.finalFlag || ''),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', onClick: () => copyFlag(challenge.finalFlag || '') }, '复制'),
            ),
            submissionLine ? h('div', { className: 'dsh-ctf-submit-line' }, submissionLine) : null,
            h('div', { className: 'dsh-ctf-muted dsh-ctf-small' },
              `wp.md ${challenge.files?.hasWp ? '已生成' : '待补'} · 解题脚本 ${challenge.files?.hasScripts ? '已生成' : '待补'}`),
          ) : null,

          compact ? h('details', { className: 'dsh-ctf-evidence-fold' },
            h('summary', null, `查看题目描述与附件（${(challenge.attachments ?? []).length}）`),
            h('section', { className: 'dsh-ctf-detail-section', style: { marginTop: '8px' } },
              h('pre', { className: 'dsh-ctf-description' }, challenge.description || ''),
              (challenge.attachments ?? []).length
                ? h('ul', { className: 'dsh-ctf-filelist', style: { marginTop: '6px' } }, ...challenge.attachments.map(file => h('li', { key: file.file, title: file.sha256 ? `SHA-256: ${file.sha256}` : '' }, `${file.file} · ${formatBytes(file.size)}`)))
                : h('div', { className: 'dsh-ctf-muted', style: { marginTop: '6px' } }, '本题没有附件。'),
              (challenge.downloadWarnings ?? []).length
                ? h('div', { className: 'dsh-ctf-inline-error' }, (challenge.downloadWarnings ?? []).join('\n'))
                : null,
              h('div', { className: 'dsh-ctf-attach-url-row' },
                h('input', {
                  type: 'text',
                  value: attachUrlText,
                  onChange: e => setAttachUrlText(e.target.value),
                  placeholder: '粘贴附件 URL（同源自动携带托管凭据）',
                }),
                h('button', {
                  type: 'button',
                  className: 'dsh-ctf-btn',
                  disabled: busy || !attachUrlText.trim(),
                  onClick: () => { void runDownloadUrls() },
                }, '自动下载附件'),
              ),
            ),
          ) : null,

          (challenge.cloudLinks ?? []).length > 0
            ? h('section', { className: 'dsh-ctf-cloud-box' },
                h('div', { className: 'dsh-ctf-cloud-head' },
                  h('strong', null, '☁️ 网盘附件联动'),
                  h('button', {
                    type: 'button',
                    className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                    onClick: () => openDialog({ type: 'baidu', challengeId: challenge.id }),
                  }, '从本地网盘目录挑选导入'),
                ),
                ...(challenge.cloudLinks ?? []).map((link, idx) => h('div', { key: `${link.url}-${idx}`, className: 'dsh-ctf-cloud-item' },
                  h('div', { className: 'dsh-ctf-cloud-row' },
                    h('span', { className: 'dsh-ctf-tag is-cloud' }, link.providerLabel || '网盘'),
                    link.pwd ? h('span', { className: 'dsh-ctf-badge is-candidate' }, `提取码: ${link.pwd}`) : null,
                  ),
                  h('code', { className: 'dsh-ctf-cloud-url', title: link.urlWithPwd || link.url }, link.urlWithPwd || link.url),
                  h('div', { className: 'dsh-ctf-cloud-actions' },
                    link.pwd
                      ? h('button', {
                          type: 'button',
                          className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                          onClick: async () => {
                            const ok = await copyTextSafe(link.pwd)
                            addToast(ok ? `已复制提取码：${link.pwd}` : '复制失败', ok ? 'info' : 'warn')
                          },
                        }, '复制提取码')
                      : null,
                    h('button', {
                      type: 'button',
                      className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle',
                      disabled: busy,
                      onClick: async () => {
                        setBusy(true)
                        try {
                          await startBaiduHandoff({
                            challengeId: challenge.id,
                            provider: link.provider,
                            url: link.url,
                            pwd: link.pwd,
                            openClient: true,
                            startWatch: true,
                          })
                        } finally {
                          setBusy(false)
                        }
                      },
                    }, `打开${link.providerLabel || '网盘'}并自动收件`),
                  ),
                )),
              )
            : null,

          ((challenge.archivePasswords ?? []).length > 0 || challenge.flagFormat || (challenge.remoteEndpoints ?? []).length > 0)
            ? h('div', { className: 'dsh-ctf-detect-pills' },
                ...(challenge.archivePasswords ?? []).map((pw, i) => h('span', { key: `cpw-${i}`, className: 'dsh-ctf-detect-pill' }, `🔑 解压密码: ${pw}`)),
                challenge.flagFormat ? h('span', { key: 'cfmt', className: 'dsh-ctf-detect-pill' }, `⚑ ${challenge.flagFormat}`) : null,
                ...(challenge.remoteEndpoints ?? []).map((ep, i) => h('span', { key: `cep-${i}`, className: 'dsh-ctf-detect-pill is-remote' }, `🌐 ${ep}`)),
              )
            : null,

          h('section', { className: 'dsh-ctf-compute-bar' },
            h('div', { className: 'dsh-ctf-cloud-head' },
              h('strong', null, '🖥️ 算力联动'),
              challenge.computeBinding?.workdir
                ? h('span', { className: 'dsh-ctf-detect-pill is-dl', title: challenge.computeBinding.workdir },
                    `已同步：${challenge.computeBinding.target === 'wsl' ? 'WSL-Kali' : (challenge.computeBinding.nodeId || '远程机')}`)
                : h('span', { className: 'dsh-ctf-muted dsh-ctf-small' }, '未同步到 WSL/远程机'),
            ),
            challenge.computeBinding?.workdir
              ? h('code', { className: 'dsh-ctf-cloud-url' }, challenge.computeBinding.workdir)
              : null,
            h('div', { className: 'dsh-ctf-cloud-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                disabled: busy || state.snapshot?.compute?.wslEnabled === false,
                onClick: async () => { setBusy(true); try { await syncChallengeCompute(challenge.id, 'wsl') } finally { setBusy(false) } },
              }, '同步到 WSL-Kali'),
              (state.snapshot?.compute?.remoteExecEnabled !== false && state.snapshot?.compute?.defaultRemoteNodeId)
                ? h('button', {
                    type: 'button',
                    className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle',
                    disabled: busy,
                    onClick: async () => { setBusy(true); try { await syncChallengeCompute(challenge.id, 'remote', state.snapshot.compute.defaultRemoteNodeId) } finally { setBusy(false) } },
                  }, '同步到默认远程机')
                : null,
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                onClick: () => openDialog({ type: 'compute', challengeId: challenge.id }),
              }, '算力中心'),
              hasPlatform
                ? h('button', {
                    type: 'button',
                    className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                    disabled: busy,
                    onClick: () => { void triggerContainer(challenge.container?.status === 'running' ? 'stop' : 'start') },
                  }, challenge.container?.status === 'running' ? '🐳 关闭容器' : (challenge.container?.status === 'no_scene' ? '🐳 强制尝试开容器' : '🐳 自动开启容器'))
                : null,
            ),
            challenge.container?.status === 'no_scene'
              ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, challenge.container.message || '平台标注本题无远程靶机容器')
              : null,
            challenge.container?.endpoint
              ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, `容器(${challenge.container.status}${challenge.container.startedAt ? ` · ${formatElapsedShort(challenge.container.startedAt)}` : ''})：${challenge.container.endpoint}`)
              : null,
          ),

          h('details', { className: 'dsh-ctf-evidence-fold', open: ['staged', 'paused'].includes(challenge.status) },
            h('summary', null, `⚙️ 手动调节与最优技能路由（${challenge.routing?.archetypeLabel || challenge.category}）`),
            h('div', { className: 'dsh-ctf-form', style: { marginTop: '8px' } },
              challenge.routing?.strategyHint
                ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, `💡 自动策略：${challenge.routing.strategyHint}`)
                : null,
              h('div', { className: 'dsh-ctf-two-col' },
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '方向'), h('input', { type: 'text', value: editCat, onChange: e => setEditCat(e.target.value) })),
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '优先级'),
                  h('select', { value: editPriority, onChange: e => setEditPriority(e.target.value) },
                    h('option', { value: 'high' }, '高优'),
                    h('option', { value: 'normal' }, '普通'),
                    h('option', { value: 'low' }, '低优'),
                  ),
                ),
              ),
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '优先技能（逗号分隔，自动路由可手工覆盖）'),
                h('input', { type: 'text', value: editSkills, onChange: e => setEditSkills(e.target.value), placeholder: '如 sqli-sql-injection, ctf-web' }),
              ),
              h('div', { className: 'dsh-ctf-two-col' },
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '本题 Flag 格式（留空用赛制格式）'), h('input', { type: 'text', value: editFmt, onChange: e => setEditFmt(e.target.value), placeholder: state.snapshot?.settings?.contestFlagFormat || 'flag{}' })),
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '推荐算力'),
                  h('select', { value: editCompute, onChange: e => setEditCompute(e.target.value) },
                    h('option', { value: 'local' }, '本机 Windows'),
                    h('option', { value: 'wsl' }, '本地 WSL-Kali'),
                    h('option', { value: 'remote_linux' }, '远程 Linux'),
                    h('option', { value: 'remote_windows' }, '远程 Windows'),
                  ),
                ),
              ),
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '补充人工提示（注入解题 Agent 提示词）'),
                h('textarea', { rows: 2, value: editNotes, onChange: e => setEditNotes(e.target.value), placeholder: '如：重点看 /api/v2/export 或使用远端 GPU' }),
              ),
              h('div', { className: 'dsh-ctf-form-actions' },
                h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void saveTriage(false) } }, '保存调节'),
                !isSolved
                  ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: async () => { setBusy(true); try { acceptSnapshot(await api('/challenge/start', { method: 'POST', body: { challengeId, force: true } })); addToast('已启动本题独立 Agent', 'success') } catch (e) { setError(e.message) } finally { setBusy(false) } } }, '▶ 启动/重发车')
                  : null,
                challenge.solverRunning
                  ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: async () => { setBusy(true); try { acceptSnapshot(await api('/challenge/stop', { method: 'POST', body: { challengeId } })); addToast('已暂停本题 Agent', 'info') } catch (e) { setError(e.message) } finally { setBusy(false) } } }, '⏹ 暂停')
                  : null,
                h(ConfirmButton, {
                  label: '删除',
                  confirmLabel: '确认删除？',
                  disabled: busy,
                  onConfirm: deleteThisChallenge,
                }),
              ),
            ),
          ),

          compact ? null : h('section', { className: 'dsh-ctf-detail-section' },
            h('h4', null, '题目描述'),
            h('pre', { className: 'dsh-ctf-description' }, challenge.description || ''),
          ),

          compact ? null : h('section', { className: 'dsh-ctf-detail-section' },
            h('h4', null, '附件'),
            (challenge.attachments ?? []).length
              ? h('ul', { className: 'dsh-ctf-filelist' }, ...challenge.attachments.map(file => h('li', { key: file.file, title: file.sha256 ? `SHA-256: ${file.sha256}` : '' }, `${file.file} · ${formatBytes(file.size)}`)))
              : h('div', { className: 'dsh-ctf-muted' }, '本题没有附件（题目描述中会标明）。'),
            (challenge.downloadWarnings ?? []).length
              ? h('div', { className: 'dsh-ctf-inline-error' }, (challenge.downloadWarnings ?? []).join('\n'))
              : null,
            h('div', { className: 'dsh-ctf-attach-url-row' },
              h('input', {
                type: 'text',
                value: attachUrlText,
                onChange: e => setAttachUrlText(e.target.value),
                placeholder: '粘贴附件 URL（同源自动携带托管凭据）',
              }),
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn',
                disabled: busy || !attachUrlText.trim(),
                onClick: () => { void runDownloadUrls() },
              }, '自动下载附件'),
            ),
          ),

          compact ? null : h('section', { className: 'dsh-ctf-detail-section' },
            h('h4', null, '进度'),
            h('div', { className: 'dsh-ctf-progress-grid' },
              h('span', null, '解题脚本'), h('strong', null, challenge.files?.hasScripts ? '已生成' : '待补'),
              h('span', null, 'wp.md'), h('strong', null, challenge.files?.hasWp ? '已生成' : '待补'),
              h('span', null, '本题flag.txt'), h('strong', null, challenge.files?.hasFlag ? '已生成' : '待确认'),
            ),
            challenge.remoteText ? h('div', { className: 'dsh-ctf-remote-note' },
              h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '已提供的远程环境'),
              h('pre', null, challenge.remoteText),
            ) : null,
          ),

          !compact && (challenge.needsRemote || challenge.status === 'waiting_remote')
            ? h('form', { className: 'dsh-ctf-remote-form', onSubmit: submitRemote },
                h('h4', null, '提供远程环境'),
                challenge.remoteReason ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, `解题会话：${challenge.remoteReason}`) : null,
                h('textarea', {
                  rows: 3,
                  value: remoteText,
                  onChange: e => setRemoteText(e.target.value),
                  placeholder: '贴入 URL、host:port、连接说明或凭据；例如 http://… 或 nc host 1234',
                }),
                h('div', { className: 'dsh-ctf-form-actions' },
                  h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy || !remoteText.trim() }, busy ? '提交中…' : '已开启远程环境并继续'),
                ),
              )
            : null,

          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', {
              type: 'button',
              className: 'dsh-ctf-btn dsh-ctf-btn-primary',
              disabled: !challenge.solverSessionId,
              onClick: () => { onClose(); void openSession(challenge.solverSessionId) },
            }, '打开解题会话'),
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    function WpDocIcon() {
      return h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M4 2.5h5l3 3v8H4z' }),
        h('path', { d: 'M9 2.5v3h3' }),
        h('path', { d: 'M5.8 8.2h4.4M5.8 10.6h4.4' }),
      )
    }

    function TreeIcon() {
      return h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M2.5 3.5h4v3h-4zM9.5 2.5h4v3h-4zM9.5 8h4v3h-4zM9.5 13h4' }),
        h('path', { d: 'M6.5 5h1.5M11.5 5.5V8M11.5 11v1.5M4.5 6.5V13h4' }),
      )
    }

    function CaretIcon() {
      return h('svg', { width: 11, height: 11, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M6 3.5L10.5 8 6 12.5' }),
      )
    }

    function FolderIcon({ open }) {
      return h('svg', { width: 13, height: 13, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M2 4.2c0-.4.3-.7.7-.7h3.1l1.2 1.4h6.3c.4 0 .7.3.7.7v1.1H2z' }),
        open ? h('path', { d: 'M2 6.7h12l-1.1 5.6H3.1z' }) : h('path', { d: 'M2 6.7h12v5.6H3.1c-.6 0-1.1-.5-1.1-1.1z' }),
      )
    }

    function FileLeafIcon() {
      return h('svg', { width: 12, height: 12, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M4 2.5h5l3 3v8H4z' }),
        h('path', { d: 'M9 2.5v3h3' }),
      )
    }

    const FILE_STATUS_LABEL = {
      solved: '已解出',
      candidate: '候选',
      solving: '解题中',
      waiting_remote: '等待远程',
      error: '出错',
      creating: '准备中',
    }

    function fileGroupKey(root, kind, id) { return `dsh-ctf-filegroup:${root ?? ''}:${kind}:${id}` }

    function readFileGroupOpen(root, kind, id, fallback) {
      try {
        const value = sessionStorage.getItem(fileGroupKey(root, kind, id))
        return value === null ? fallback : value === '1'
      } catch { return fallback }
    }

    function useFileGroupOpen(root, kind, id, fallback) {
      const [open, setOpen] = useState(() => readFileGroupOpen(root, kind, id, fallback))
      useEffect(() => { setOpen(readFileGroupOpen(root, kind, id, fallback)) }, [root, kind, id])
      const toggle = () => {
        const next = !open
        setOpen(next)
        try { sessionStorage.setItem(fileGroupKey(root, kind, id), next ? '1' : '0') } catch { /* ignore */ }
      }
      return [open, toggle]
    }

    function FileTreeNode({ node, depth, onReveal, root }) {
      const isDir = node.type === 'directory'
      const [open, toggleOpen] = useFileGroupOpen(root, 'tree', node.path, depth <= 2)
      const statusLabel = node.status ? (FILE_STATUS_LABEL[node.status] ?? node.status) : null
      return h('div', { className: 'dsh-ctf-ftree-node' },
        h('div', { className: 'dsh-ctf-ftree-row', style: { paddingLeft: `${depth * 12}px` } },
          isDir
            ? h('button', {
                type: 'button',
                className: `dsh-ctf-caret dsh-ctf-ftree-caret${open ? ' is-open' : ''}`,
                'aria-label': open ? `折叠 ${node.name}` : `展开 ${node.name}`,
                'aria-expanded': open,
                onClick: toggleOpen,
              }, h(CaretIcon))
            : h('span', { className: 'dsh-ctf-ftree-caret is-leaf', 'aria-hidden': true }, ''),
          h('button', {
            type: 'button',
            className: 'dsh-ctf-ftree-label',
            title: isDir ? `在文件管理器中打开：${node.path}` : `打开所在目录：${node.path}`,
            onClick: () => onReveal(node.path),
          },
            h('span', { className: `dsh-ctf-ftree-icon${isDir ? ' is-dir' : ''}`, 'aria-hidden': true },
              isDir ? h(FolderIcon, { open }) : h(FileLeafIcon),
            ),
            h('span', { className: `dsh-ctf-ftree-name${node.name === 'wp.md' ? ' is-wp' : ''}` }, node.name),
            statusLabel ? h('span', { className: `dsh-ctf-ftree-status is-${node.status}` }, statusLabel) : null,
            node.wp && isDir ? h('span', { className: 'dsh-ctf-ftree-wp' }, 'wp') : null,
          ),
        ),
        isDir && open && (node.children?.length ?? 0) > 0
          ? h('div', null, ...node.children.map(child => h(FileTreeNode, {
              key: child.path,
              node: child,
              depth: depth + 1,
              onReveal,
              root,
            })))
          : null,
        isDir && open && node.truncated
          ? h('div', { className: 'dsh-ctf-ftree-truncated', style: { paddingLeft: `${(depth + 1) * 12}px` } }, '… 还有更多条目未显示')
          : null,
      )
    }

    function WpGroup({ root, id, title, count, entries, onReveal }) {
      const [open, toggleOpen] = useFileGroupOpen(root, 'wp', id, false)
      return h('div', { className: 'dsh-ctf-wpgroup' },
        h('button', {
          type: 'button',
          className: 'dsh-ctf-wpgroup-head',
          'aria-expanded': open,
          onClick: toggleOpen,
        },
          h('span', { className: `dsh-ctf-caret${open ? ' is-open' : ''}`, 'aria-hidden': true }, h(CaretIcon)),
          h('span', { className: 'dsh-ctf-wpgroup-badge', 'aria-hidden': true }, title === '总题解' ? 'WP' : String(title).slice(0, 2).toUpperCase()),
          h('span', { className: 'dsh-ctf-wpgroup-title' }, title),
          h('span', { className: 'dsh-ctf-group-count' }, String(count)),
        ),
        open
          ? h('div', { className: 'dsh-ctf-wpgroup-body' }, ...entries.map(entry => h('button', {
              key: entry.id,
              type: 'button',
              className: 'dsh-ctf-wp-entry',
              title: `打开所在目录：${entry.path}`,
              onClick: () => onReveal(entry.path),
            },
              h('span', { className: 'dsh-ctf-wp-entry-label' }, entry.label),
              entry.status ? h('span', { className: `dsh-ctf-ftree-status is-${entry.status}` }, FILE_STATUS_LABEL[entry.status] ?? entry.status) : null,
              h('span', { className: 'dsh-ctf-wp-entry-open', 'aria-hidden': true }, '↗'),
            )))
          : null,
      )
    }

    function FilePanel({ state, onCollapse }) {
      const [files, setFiles] = useState(null)
      const [error, setError] = useState(null)
      const [loading, setLoading] = useState(false)
      const updatedAt = state.snapshot?.updatedAt ?? null
      useEffect(() => {
        let alive = true
        setLoading(true)
        api('/files').then((data) => {
          if (!alive) return
          setFiles(data.files)
          setError(null)
        }).catch((err) => {
          if (alive) setError(err?.message ?? String(err))
        }).finally(() => {
          if (alive) setLoading(false)
        })
        return () => { alive = false }
      }, [updatedAt, state.active])

      const wpIndex = files?.wpIndex ?? []
      const tree = files?.tree
      const root = state.snapshot?.root ?? ''
      const categories = state.snapshot?.categories ?? []
      const reportEntries = wpIndex.filter(entry => entry.kind === 'report')
      const byCategory = new Map()
      for (const entry of wpIndex) {
        if (entry.kind !== 'challenge') continue
        const category = entry.category ?? '未分类'
        if (!byCategory.has(category)) byCategory.set(category, [])
        byCategory.get(category).push(entry)
      }
      const orderedCategories = [
        ...categories.filter(category => byCategory.has(category)),
        ...[...byCategory.keys()].filter(category => !categories.includes(category)),
      ]
      const hasWpIndex = reportEntries.length > 0 || byCategory.size > 0
      const [wpSectionOpen, toggleWpSection] = useFileGroupOpen(root, 'section', 'wp', true)
      const [treeSectionOpen, toggleTreeSection] = useFileGroupOpen(root, 'section', 'tree', true)
      return h('aside', { className: 'dsh-ctf-filepanel', 'aria-label': '文件与目录' },
        h('div', { className: 'dsh-ctf-filepanel-head' },
          h('div', { className: 'dsh-ctf-filepanel-title' }, '文件与目录'),
          h('button', {
            type: 'button',
            className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
            title: '收起文件侧边栏',
            onClick: onCollapse,
          }, '收起 →'),
        ),
        h('div', { className: 'dsh-ctf-filepanel-body' },
          error ? h('div', { className: 'dsh-ctf-inline-error' }, error) : null,
          h('section', { className: 'dsh-ctf-filepanel-section is-wp' },
            h('button', {
              type: 'button',
              className: 'dsh-ctf-filepanel-section-toggle',
              'aria-expanded': wpSectionOpen,
              onClick: toggleWpSection,
            },
              h('span', { className: `dsh-ctf-caret${wpSectionOpen ? ' is-open' : ''}`, 'aria-hidden': true }, h(CaretIcon)),
              h('span', { className: 'dsh-ctf-filepanel-section-icon', 'aria-hidden': true }, h(WpDocIcon)),
              h('span', { className: 'dsh-ctf-filepanel-section-title' }, 'WP 索引'),
              h('span', { className: 'dsh-ctf-filepanel-section-count' }, String(wpIndex.length)),
            ),
            wpSectionOpen
              ? h(React.Fragment, null,
                  h('div', { className: 'dsh-ctf-filepanel-section-desc' }, '已生成的 WriteUp · 点击条目在文件管理器中打开所在目录'),
                  !files
                  ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '正在读取…')
                  : hasWpIndex
                    ? h('div', { className: 'dsh-ctf-wp-tree' },
                        reportEntries.length
                          ? h(WpGroup, {
                              root,
                              id: 'report',
                              title: '总题解',
                              count: reportEntries.length,
                              entries: reportEntries,
                              onReveal: (target) => { void revealPath(target) },
                            })
                          : null,
                        ...orderedCategories.map(category => h(WpGroup, {
                          key: category,
                          root,
                          id: `cat:${category}`,
                          title: category,
                          count: byCategory.get(category).length,
                          entries: byCategory.get(category),
                          onReveal: (target) => { void revealPath(target) },
                        })),
                      )
                    : h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '还没有生成 wp。'),
                )
              : null,
          ),
          h('section', { className: 'dsh-ctf-filepanel-section is-tree' },
            h('button', {
              type: 'button',
              className: 'dsh-ctf-filepanel-section-toggle',
              'aria-expanded': treeSectionOpen,
              onClick: toggleTreeSection,
            },
              h('span', { className: `dsh-ctf-caret${treeSectionOpen ? ' is-open' : ''}`, 'aria-hidden': true }, h(CaretIcon)),
              h('span', { className: 'dsh-ctf-filepanel-section-icon', 'aria-hidden': true }, h(TreeIcon)),
              h('span', { className: 'dsh-ctf-filepanel-section-title' }, '目录结构'),
            ),
            treeSectionOpen
              ? h(React.Fragment, null,
                  h('div', { className: 'dsh-ctf-filepanel-section-desc' }, '可视化目录 · 点击名称打开所在目录，▸/▾ 展开收起'),
                  loading && !files
                  ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '正在读取目录…')
                  : tree
                    ? h('div', { className: 'dsh-ctf-ftree' }, h(FileTreeNode, {
                        node: tree,
                        depth: 0,
                        root,
                        onReveal: (target) => { void revealPath(target) },
                      }))
                    : h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '暂无目录'),
                )
              : null,
          ),
        ),
      )
    }

    function HeaderFilesButton() {
      const state = useStoreState()
      if (!state.active || !state.snapshot?.initialized) return null
      return h('button', {
        type: 'button',
        className: 'dsh-ctf-header-files',
        title: '打开/收起 CTF 文件与目录侧边栏',
        'aria-pressed': Boolean(state.filePanel),
        onClick: () => toggleFilePanel(),
      }, '▤ 目录')
    }

    function FlagAlertCard({ alert }) {
      const [copied, setCopied] = useState(false)
      const [busy, setBusy] = useState(false)
      const isSolved = alert.kind === 'solved'
      const isRejected = alert.kind === 'rejected'
      const isFailed = alert.kind === 'failed' || (!isSolved && ['failed', 'unknown'].includes(alert.submissionStatus))
      const badgeText = isSolved
        ? `Flag 已确认解出${alert.source === 'fast-http' ? ' · 直连' : ''}`
        : isRejected
          ? '平台判定错误 · 已继续解题'
          : isFailed
            ? '自动提交未成功 · 请手动处理'
            : alert.autoSubmitFlag
              ? (alert.submissionStatus === 'submitting' ? '发现 Flag · 正在提交…' : '发现 Flag · 已排队提交')
              : '发现 Flag · 待手动提交'
      const toneClass = isSolved ? 'solved' : isRejected ? 'rejected' : isFailed ? 'failed' : 'candidate'
      const canManualSubmit = !isSolved && !isRejected && Boolean(alert.flag) && alert.hasPlatform && !['submitting', 'queued'].includes(alert.submissionStatus)

      async function onCopy() {
        const ok = await copyTextSafe(alert.flag)
        if (ok) {
          setCopied(true)
          window.setTimeout(() => setCopied(false), 1800)
          addToast('flag 已复制', 'info')
        } else {
          addToast('复制失败，请手动选中复制', 'warn')
        }
      }

      async function onVerify(verdict) {
        if (busy) return
        setBusy(true)
        try {
          const data = await api('/challenge/verify', { method: 'POST', body: { challengeId: alert.challengeId, verdict } })
          acceptSnapshot(data)
          if (verdict === 'incorrect') dismissFlagAlert(alert.id)
        } catch (err) {
          addToast(err?.message ?? String(err), 'warn')
        } finally {
          setBusy(false)
        }
      }

      async function onSubmitNow() {
        if (busy) return
        setBusy(true)
        try {
          await submitChallengeNow(alert.challengeId)
        } finally {
          setBusy(false)
        }
      }

      return h('div', {
        className: `dsh-ctf-flag-card is-${toneClass}`,
        role: 'alertdialog',
        'aria-label': `${alert.category} / ${alert.title} ${badgeText}`,
      },
        h('div', { className: 'dsh-ctf-flag-card-head' },
          h('span', { className: `dsh-ctf-badge is-${isSolved ? 'solved' : (isRejected || isFailed ? 'error' : 'candidate')}` }, badgeText),
          h('button', {
            type: 'button',
            className: 'dsh-ctf-toast-close',
            'aria-label': '关闭弹窗',
            onClick: () => dismissFlagAlert(alert.id),
          }, '×'),
        ),
        h('div', { className: 'dsh-ctf-flag-card-title' }, `${alert.category} / ${alert.title}`),
        alert.flagFormatCheck?.configured
          ? h('div', { className: `dsh-ctf-detect-pill ${alert.flagFormatCheck.matched ? 'is-dl' : 'is-remote'}` },
              alert.flagFormatCheck.matched ? `✓ 符合格式 ${alert.flagFormatCheck.expected}` : `⚠ ${alert.flagFormatCheck.warning}`)
          : null,
        alert.flag
          ? h('div', { className: 'dsh-ctf-flag-row' },
              h('code', { className: 'dsh-ctf-flag is-highlight dsh-ctf-flag-big' }, alert.flag),
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn dsh-ctf-btn-primary',
                onClick: () => { void onCopy() },
              }, copied ? '✓ 已复制' : '复制 Flag'),
            )
          : null,
        alert.submissionMessage
          ? h('div', { className: `dsh-ctf-flag-msg${isRejected || isFailed ? ' is-err' : ''}` }, alert.submissionMessage)
          : null,
        (!isSolved && !isRejected)
          ? h('div', { className: 'dsh-ctf-flag-card-actions' },
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-good', disabled: busy, onClick: () => { void onVerify('correct') } }, '✓ 正确'),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-bad', disabled: busy, onClick: () => { void onVerify('incorrect') } }, '✗ 不正确'),
              canManualSubmit
                ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy, onClick: () => { void onSubmitNow() } }, '交给 agent0 提交')
                : null,
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', onClick: () => openChallengeDialog(alert.challengeId) }, '详情'),
              alert.solverSessionId
                ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', onClick: () => { void openSession(alert.solverSessionId) } }, '打开会话')
                : null,
            )
          : h('div', { className: 'dsh-ctf-flag-card-actions' },
              alert.solverSessionId
                ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', onClick: () => { void openSession(alert.solverSessionId) } }, '打开会话')
                : null,
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', onClick: () => dismissFlagAlert(alert.id) }, '关闭'),
            ),
      )
    }

    function BaiduPanDialog({ onClose, initialChallengeId }) {
      const state = useStoreState()
      const snap = state.snapshot
      const challenges = snap?.challenges ?? []
      const cloudChallenges = challenges.filter(c => (c.cloudLinks ?? []).length > 0)
      const [targetCid, setTargetCid] = useState(() => initialChallengeId || cloudChallenges[0]?.id || challenges[0]?.id || '')
      const [scanItems, setScanItems] = useState([])
      const [baiduInfo, setBaiduInfo] = useState(() => snap?.baidu ?? null)
      const [dirInput, setDirInput] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      async function reloadScan(cid = targetCid) {
        try {
          const data = await api(`/baidu/scan${cid ? `?challengeId=${encodeURIComponent(cid)}` : ''}`)
          setBaiduInfo(data.baidu || snap?.baidu || null)
          setScanItems(data.items || [])
          setError(null)
        } catch (err) {
          setError(err?.message ?? String(err))
        }
      }

      useEffect(() => {
        if (snap?.initialized) void reloadScan(targetCid)
      }, [targetCid, snap?.initialized])

      async function addDir() {
        const next = dirInput.trim()
        if (!next || busy) return
        setBusy(true)
        setError(null)
        try {
          const cur = snap?.settings?.baiduDownloadDirs ?? []
          const data = await api('/baidu/dirs', { method: 'POST', body: { dirs: [...cur, next] } })
          acceptSnapshot(data)
          setDirInput('')
          await reloadScan(targetCid)
          addToast('已添加本地网盘下载目录', 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      async function pickDir() {
        try {
          const picked = await runtimeCtx.uiWorkspace.pickDirectory()
          if (picked) setDirInput(picked)
        } catch (err) {
          setError(err?.message ?? String(err))
        }
      }

      const watch = snap?.baidu?.watch
      const installedClients = baiduInfo?.installedClients ?? []
      return h(DialogFrame, { title: '☁️ 全网盘联动中心（百度 / 夸克 / 阿里 / 123 / 蓝奏 / 国际网盘）', onClose, wide: true },
        h('div', { className: 'dsh-ctf-baidu-panel' },
          h('div', { className: 'dsh-ctf-cloud-box' },
            h('div', { className: 'dsh-ctf-cloud-head' },
              h('strong', null, '已检测到的本地网盘客户端与下载目录'),
              h('span', { className: `dsh-ctf-badge ${installedClients.length ? 'is-solved' : ''}` },
                installedClients.length ? `已检测到 ${installedClients.length} 个客户端` : '未检测到客户端（仍可监听目录）'),
            ),
            installedClients.length > 0
              ? h('div', { className: 'dsh-ctf-detect-pills' },
                  ...installedClients.map(cl => h('span', { key: cl.provider, className: 'dsh-ctf-detect-pill is-dl', title: cl.exePath || '' }, `${cl.label} ✓`)),
                )
              : null,
            h('div', { className: 'dsh-ctf-muted dsh-ctf-small' },
              `监听目录（${(baiduInfo?.downloadDirs ?? []).length}）：${(baiduInfo?.downloadDirs ?? []).join(' · ') || '未发现'}`),
            h('div', { className: 'dsh-ctf-attach-url-row' },
              h('input', { type: 'text', value: dirInput, onChange: e => setDirInput(e.target.value), placeholder: '添加自定义下载目录，例如 E:\\BaiduNetdiskDownload' }),
              h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => { void pickDir() } }, '浏览…'),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy || !dirInput.trim(), onClick: () => { void addDir() } }, '添加目录'),
            ),
            watch?.active
              ? h('div', { className: 'dsh-ctf-watch-banner', style: { marginTop: '6px' } },
                  h('span', { className: 'dsh-ctf-watch-text' }, `正在自动监听收件目标：${watch.challengeTitle}`),
                  h('button', { type: 'button', className: 'dsh-ctf-mini-copy', onClick: () => { void stopBaiduWatch() } }, '停止监听'),
                )
              : null,
          ),

          cloudChallenges.length > 0
            ? h('section', { className: 'dsh-ctf-detail-section' },
                h('h4', null, `已识别到网盘链接的题目（${cloudChallenges.length}）`),
                h('div', { className: 'dsh-ctf-vault-list' },
                  ...cloudChallenges.map(ch => h('div', { key: ch.id, className: 'dsh-ctf-vault-card' },
                    h('div', { className: 'dsh-ctf-vault-main' },
                      h('strong', null, `${ch.category} / ${ch.title}`),
                      ...(ch.cloudLinks ?? []).map((lk, i) => h('span', { key: i, className: 'dsh-ctf-tag is-cloud' }, `${lk.providerLabel}${lk.pwd ? ` · 码:${lk.pwd}` : ''}`)),
                    ),
                    h('div', { className: 'dsh-ctf-vault-actions' },
                      h('button', {
                        type: 'button',
                        className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle',
                        disabled: busy,
                        onClick: async () => {
                          setBusy(true)
                          try {
                            const lk = ch.cloudLinks[0]
                            await startBaiduHandoff({ challengeId: ch.id, provider: lk.provider, url: lk.url, pwd: lk.pwd, openClient: true, startWatch: true })
                          } finally { setBusy(false) }
                        },
                      }, `打开${ch.cloudLinks[0]?.providerLabel || '网盘'}并自动收件`),
                      h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', onClick: () => setTargetCid(ch.id) }, '设为导入目标'),
                    ),
                  )),
                ),
              )
            : null,

          h('section', { className: 'dsh-ctf-detail-section' },
            h('div', { className: 'dsh-ctf-cloud-head' },
              h('h4', { style: { margin: 0 } }, '本地网盘目录最新文件（自动跳过未完成下载）'),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', onClick: () => { void reloadScan(targetCid) } }, '刷新'),
            ),
            challenges.length > 0
              ? h('label', { className: 'dsh-ctf-field', style: { marginTop: '6px' } },
                  h('span', null, '导入目标题目'),
                  h('select', { value: targetCid, onChange: e => setTargetCid(e.target.value) },
                    ...challenges.map(ch => h('option', { key: ch.id, value: ch.id }, `${ch.category} / ${ch.title}`)),
                  ),
                )
              : null,
            scanItems.length === 0
              ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small', style: { marginTop: '6px' } }, '未扫描到已完成下载的文件或文件夹。')
              : h('div', { className: 'dsh-ctf-scan-list' },
                  ...scanItems.map(item => h('div', { key: item.path, className: `dsh-ctf-scan-item${item.matchesTitle ? ' is-match' : ''}` },
                    h('div', { className: 'dsh-ctf-scan-meta' },
                      h('strong', { className: 'dsh-ctf-scan-name', title: item.path }, `${item.isDir ? '📁 ' : '📄 '}${item.name}`),
                      h('span', { className: 'dsh-ctf-muted dsh-ctf-small' }, `${formatBytes(item.size)}${item.isDir ? ` · ${item.fileCount} 文件` : ''} · ${item.dirRoot}`),
                    ),
                    h('button', {
                      type: 'button',
                      className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle',
                      disabled: busy || !targetCid,
                      onClick: async () => {
                        setBusy(true)
                        try {
                          await importFromBaidu(targetCid, [item.path])
                        } finally { setBusy(false) }
                      },
                    }, '导入到该题'),
                  )),
                ),
          ),

          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    function ComputeDialog({ onClose, initialChallengeId }) {
      const state = useStoreState()
      const snap = state.snapshot
      const compute = snap?.compute ?? {}
      const challenges = snap?.challenges ?? []
      const [wslDistro, setWslDistro] = useState(compute.wslDistro || 'Kali-Linux')
      const [wslWorkRoot, setWslWorkRoot] = useState(compute.wslWorkRoot || '/tmp/ctf-work')
      const [autoOffloadRamGb, setAutoOffloadRamGb] = useState(String(compute.autoOffloadRamGb ?? 6))
      const [maxLocalWorkers, setMaxLocalWorkers] = useState(String(compute.maxLocalWorkers ?? 0))
      const [maxConcurrentSolvers, setMaxConcurrentSolvers] = useState(String(compute.maxConcurrentSolvers ?? 0))
      const [liveTel, setLiveTel] = useState(compute.telemetry || null)
      const [syncCid, setSyncCid] = useState(initialChallengeId || challenges[0]?.id || '')
      const [syncTarget, setSyncTarget] = useState('wsl')
      const [syncNodeId, setSyncNodeId] = useState(compute.defaultRemoteNodeId || compute.nodes?.[0]?.id || '')
      const [pullPath, setPullPath] = useState('')
      const [pullSubdir, setPullSubdir] = useState('分析')
      const [editingId, setEditingId] = useState('')
      const [form, setForm] = useState({
        name: '', osType: 'linux', host: '', port: '22', user: 'root', authType: 'ssh_key',
        alias: '', identityFile: '', password: '', passphrase: '', proxyJump: '',
        workdir: '/tmp/ctf-work', publicHost: '', tags: '', notes: '',
      })
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      useEffect(() => {
        let cancelled = false
        void (async () => {
          try {
            const data = await api('/compute/status?fresh=1')
            if (!cancelled && data?.compute) {
              setWslDistro(data.compute.wslDistro || 'Kali-Linux')
              setWslWorkRoot(data.compute.wslWorkRoot || '/tmp/ctf-work')
              setAutoOffloadRamGb(String(data.compute.autoOffloadRamGb ?? 6))
              setMaxLocalWorkers(String(data.compute.maxLocalWorkers ?? 0))
              setMaxConcurrentSolvers(String(data.compute.maxConcurrentSolvers ?? 0))
              if (data.compute.telemetry) setLiveTel(data.compute.telemetry)
              if (!syncNodeId && (data.compute.defaultRemoteNodeId || data.compute.nodes?.[0]?.id)) {
                setSyncNodeId(data.compute.defaultRemoteNodeId || data.compute.nodes[0].id)
              }
            }
          } catch { /* ignore */ }
        })()
        const pollTel = setInterval(() => {
          void api('/compute/telemetry')
            .then(res => { if (!cancelled && res?.telemetry) setLiveTel(res.telemetry) })
            .catch(() => {})
        }, 5000)
        return () => { cancelled = true; clearInterval(pollTel) }
      }, [])

      async function saveSettings(patch) {
        setBusy(true); setError(null)
        try {
          const data = await api('/compute/settings', { method: 'POST', body: patch })
          acceptSnapshot(data)
          if (data?.compute) {
            setAutoOffloadRamGb(String(data.compute.autoOffloadRamGb ?? 6))
            setMaxLocalWorkers(String(data.compute.maxLocalWorkers ?? 0))
            setMaxConcurrentSolvers(String(data.compute.maxConcurrentSolvers ?? 0))
            if (data.compute.telemetry) setLiveTel(data.compute.telemetry)
          }
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      async function runProbe(target, nodeId = '') {
        setBusy(true); setError(null)
        try {
          const data = await api('/compute/probe', { method: 'POST', body: { target, distro: wslDistro, nodeId } })
          acceptSnapshot(data)
          const p = data?.probe
          if (p?.ok) addToast(`探测成功：${target === 'wsl' ? `WSL-Kali (${p.cpu_cores}C / ${p.mem_avail_mb}MB)` : `${p.hostname} (${p.cpu_cores}C / ${p.mem_avail_mb}MB)`}`, 'success')
          else setError(p?.error || '探测失败')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      async function onSaveNode(ev) {
        ev.preventDefault()
        setBusy(true); setError(null)
        try {
          const data = await api('/compute/node/save', {
            method: 'POST',
            body: { ...form, id: editingId || undefined, port: Number(form.port) || (form.authType === 'winrm' ? 5985 : 22) },
          })
          acceptSnapshot(data)
          setEditingId('')
          setForm({
            name: '', osType: 'linux', host: '', port: '22', user: 'root', authType: 'ssh_key',
            alias: '', identityFile: '', password: '', passphrase: '', proxyJump: '',
            workdir: '/tmp/ctf-work', publicHost: '', tags: '', notes: '',
          })
          addToast('远程服务器节点已加密保存（AES-256-GCM）', 'success')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      async function onDeleteNode(id) {
        setBusy(true); setError(null)
        try {
          const data = await api('/compute/node/delete', { method: 'POST', body: { id } })
          acceptSnapshot(data)
          addToast('已删除远程节点', 'info')
        } catch (err) {
          setError(err?.message ?? String(err))
        } finally {
          setBusy(false)
        }
      }

      function loadEdit(n) {
        setEditingId(n.source === 'vault' ? n.id : '')
        setForm({
          name: n.name || '', osType: n.osType || 'linux', host: n.host || '', port: String(n.port || 22), user: n.user || 'root',
          authType: n.authType || 'ssh_key', alias: n.alias || '', identityFile: n.identityFile || '',
          password: '', passphrase: '', proxyJump: n.proxyJump || '',
          workdir: n.workdir || (n.osType === 'windows' ? 'C:/ctf-work' : '/tmp/ctf-work'), publicHost: n.publicHost || '',
          tags: (n.tags || []).join(', '), notes: n.notes || '',
        })
      }

      const wslProbe = compute.probes?.[`wsl:${wslDistro}`]
      const wslToolCount = wslProbe?.tools ? Object.values(wslProbe.tools).filter(Boolean).length : 0
      const distros = compute.wslDistros || []
      const savedNodes = compute.savedNodes || []
      const sshNodes = compute.sshConfigNodes || []
      const allNodes = compute.nodes || []

      const tel = liveTel || compute.telemetry || null
      const curProfile = compute.perfProfile || tel?.perfProfile || 'auto'
      const perfChoices = [
        { id: 'auto', label: '自动 (推荐)', tip: '按剩余内存动态调节并发并在紧张时自动卸载至远程节点' },
        { id: 'eco', label: '节能防卡', tip: '限制本机线程与并发，优先保障系统流畅响应' },
        { id: 'balanced', label: '均衡', tip: '半核并发，稳健平衡速度与内存占用' },
        { id: 'turbo', label: '全速极速', tip: '释放本机全部核心并发（仅极限低内存触发安全保护）' },
      ]
      const pressureTone = tel?.pressure === 'critical' ? 'is-bad' : (tel?.pressure === 'high' ? 'is-warn' : 'is-solved')

      return h(DialogFrame, { title: '🖥️ 算力联动中心（动态性能调控 / WSL-Kali / 远程服务器）', onClose, wide: true },
        h('div', { className: 'dsh-ctf-compute-panel' },
          h('section', { className: 'dsh-ctf-cloud-box dsh-ctf-perf-box' },
            h('div', { className: 'dsh-ctf-cloud-head' },
              h('strong', null, '⚡ 本机动态性能调控与智能卸载'),
              h('span', { className: `dsh-ctf-badge ${pressureTone}` },
                tel ? `${tel.pressureLabel} · 剩余 ${tel.freeRamGb}/${tel.totalRamGb} GB` : '采样中…'),
            ),
            tel
              ? h('div', { className: 'dsh-ctf-detect-pills' },
                  h('span', { className: 'dsh-ctf-detect-pill is-dl' }, `内存占用 ${tel.ramLoadPct}%`),
                  h('span', { className: 'dsh-ctf-detect-pill is-dl' }, `CPU ${tel.cpuThreads}T${tel.cpuLoadPct !== null && tel.cpuLoadPct !== undefined ? ` (${tel.cpuLoadPct}%)` : ''}`),
                  h('span', { className: 'dsh-ctf-detect-pill is-cat' }, `工具动态并发 ${tel.effectiveLocalWorkers}`),
                  h('span', { className: 'dsh-ctf-detect-pill is-cat' }, `Agent 并发 ${tel.recommendedSolverCap > 0 ? `上限 ${tel.recommendedSolverCap}` : '不限'}`),
                  tel.offloadRecommended ? h('span', { className: 'dsh-ctf-detect-pill is-warn' }, '建议重算力卸载至远程节点') : null,
                )
              : null,
            h('div', { className: 'dsh-ctf-perf-modes' },
              ...perfChoices.map(p => h('button', {
                key: p.id,
                type: 'button',
                disabled: busy,
                title: p.tip,
                className: `dsh-ctf-perf-choice${curProfile === p.id ? ' is-on' : ''}`,
                onClick: () => { void saveSettings({ perfProfile: p.id }) },
              }, p.label)),
            ),
            h('div', { className: 'dsh-ctf-three-col' },
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '卸载空闲内存阈值 (GB)'),
                h('input', { type: 'number', min: 1, max: 64, step: 0.5, value: autoOffloadRamGb, onChange: e => setAutoOffloadRamGb(e.target.value) }),
              ),
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '本机工具线程上限 (0=自动)'),
                h('input', { type: 'number', min: 0, max: 32, step: 1, value: maxLocalWorkers, onChange: e => setMaxLocalWorkers(e.target.value) }),
              ),
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '并发解题 Agent 上限 (0=自动)'),
                h('input', { type: 'number', min: 0, max: 32, step: 1, value: maxConcurrentSolvers, onChange: e => setMaxConcurrentSolvers(e.target.value) }),
              ),
            ),
            h('div', { className: 'dsh-ctf-cloud-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle',
                disabled: busy,
                onClick: () => {
                  const ramN = Number(autoOffloadRamGb)
                  const wrkN = Number(maxLocalWorkers)
                  const slvN = Number(maxConcurrentSolvers)
                  void saveSettings({
                    autoOffloadRamGb: Number.isFinite(ramN) ? ramN : 6,
                    maxLocalWorkers: Number.isFinite(wrkN) ? wrkN : 0,
                    maxConcurrentSolvers: Number.isFinite(slvN) ? slvN : 0,
                  })
                },
              }, '保存性能策略'),
              h('button', {
                type: 'button',
                className: 'dsh-ctf-btn dsh-ctf-btn-subtle',
                disabled: busy,
                onClick: () => {
                  void api('/compute/telemetry').then(r => { if (r?.telemetry) setLiveTel(r.telemetry) }).catch(() => {})
                },
              }, '立即刷新采样'),
            ),
          ),

          h('section', { className: 'dsh-ctf-cloud-box' },
            h('div', { className: 'dsh-ctf-cloud-head' },
              h('strong', null, '🐧 本地 WSL-Kali'),
              h('span', { className: `dsh-ctf-badge ${wslProbe?.ok ? 'is-solved' : ''}` },
                wslProbe?.ok ? `已就绪 · ${wslProbe.cpu_cores}C / ${wslProbe.mem_avail_mb}MB · ${wslToolCount} 工具` : (distros.length ? `发现 ${distros.length} 个发行版` : '待探测')),
            ),
            h(ToggleSwitchRow, {
              label: '启用 WSL-Kali 联动',
              hint: '开启后可在解题中自动使用 wsl_safe_run 与附件 /tmp 原生高速工作区',
              checked: compute.wslEnabled !== false,
              onChange: next => { void saveSettings({ wslEnabled: next }) },
            }),
            h('div', { className: 'dsh-ctf-two-col' },
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, '发行版'),
                distros.length > 0
                  ? h('select', { value: wslDistro, onChange: e => setWslDistro(e.target.value) },
                      ...distros.map(d => h('option', { key: d.name, value: d.name }, `${d.name} (${d.state})`)),
                    )
                  : h('input', { type: 'text', value: wslDistro, onChange: e => setWslDistro(e.target.value) }),
              ),
              h('label', { className: 'dsh-ctf-field' },
                h('span', null, 'WSL 工作根目录'),
                h('input', { type: 'text', value: wslWorkRoot, onChange: e => setWslWorkRoot(e.target.value) }),
              ),
            ),
            h('div', { className: 'dsh-ctf-cloud-actions' },
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle', disabled: busy || compute.wslEnabled === false, onClick: () => { void runProbe('wsl') } }, '探测 WSL-Kali'),
              h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void saveSettings({ wslDistro, wslWorkRoot }) } }, '保存 WSL 设置'),
            ),
            wslProbe?.ok
              ? h('div', { className: 'dsh-ctf-detect-pills' },
                  ...Object.entries(wslProbe.tools || {}).filter(([, ok]) => ok).slice(0, 14).map(([k]) =>
                    h('span', { key: k, className: 'dsh-ctf-detect-pill is-dl' }, k)),
                )
              : null,
          ),

          h('section', { className: 'dsh-ctf-cloud-box' },
            h('div', { className: 'dsh-ctf-cloud-head' },
              h('strong', null, '🌐 远程服务器（SSH / WinRM · AES-256-GCM 托管）'),
              h('span', { className: 'dsh-ctf-badge' }, sshNodes.length > 0 ? `托管 ${savedNodes.length} · SSH配置 ${sshNodes.length}` : `已配置 ${savedNodes.length} 台`),
            ),
            h(ToggleSwitchRow, {
              label: '允许联动远程服务器',
              hint: '关闭后所有 remote_server_ops、探测与同步操作均被硬拦截',
              checked: compute.remoteExecEnabled !== false,
              onChange: next => { void saveSettings({ remoteExecEnabled: next }) },
            }),
            h(ToggleSwitchRow, {
              label: '自动扫描本机 ~/.ssh/config 主机',
              hint: '关闭时仅显示上方已验证托管的远程服务器（不修改本机 .ssh/config）',
              checked: compute.discoverSshConfig === true,
              onChange: next => { void saveSettings({ discoverSshConfig: next }) },
            }),
            allNodes.length === 0
              ? h('div', { className: 'dsh-ctf-muted dsh-ctf-small' }, '暂无远程节点。可在下方新增，或开启 ~/.ssh/config 自动扫描。')
              : h('div', { className: 'dsh-ctf-vault-list' },
                  ...allNodes.map(n => {
                    const pr = compute.probes?.[n.id]
                    const isDef = compute.defaultRemoteNodeId === n.id
                    return h('div', { key: n.id, className: 'dsh-ctf-vault-card' },
                      h('div', { className: 'dsh-ctf-vault-main' },
                        h('strong', null, n.name),
                        h('span', { className: `dsh-ctf-tag ${n.osType === 'windows' ? 'is-skill' : 'is-cloud'}` }, n.osType === 'windows' ? '🪟 Win' : (n.osType === 'auto' ? 'Auto' : '🐧 Linux')),
                        h('span', { className: 'dsh-ctf-tag' }, n.source === 'ssh_config' ? 'ssh_config' : n.authType),
                        isDef ? h('span', { className: 'dsh-ctf-badge is-solved' }, '默认') : null,
                        n.publicHost ? h('span', { className: 'dsh-ctf-tag is-cloud' }, `OOB:${n.publicHost}`) : null,
                        h('span', { className: 'dsh-ctf-muted dsh-ctf-small' }, `${n.user}@${n.host}:${n.port}`),
                      ),
                      pr?.ok
                        ? h('div', { className: 'dsh-ctf-detect-pills' },
                            h('span', { className: 'dsh-ctf-detect-pill is-dl' }, `${pr.hostname} · ${pr.cpu_cores}C / ${pr.mem_avail_mb}MB`),
                            pr.gpu && pr.gpu !== 'none' ? h('span', { className: 'dsh-ctf-detect-pill is-cat' }, pr.gpu) : null,
                          )
                        : (pr?.error ? h('div', { className: 'dsh-ctf-inline-error' }, pr.error) : null),
                      h('div', { className: 'dsh-ctf-vault-actions' },
                        h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary dsh-ctf-btn-subtle', disabled: busy || compute.remoteExecEnabled === false, onClick: () => { void runProbe('remote', n.id) } }, '测试连通'),
                        !isDef
                          ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void saveSettings({ defaultRemoteNodeId: n.id }) } }, '设为默认')
                          : null,
                        h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-subtle', onClick: () => loadEdit(n) }, n.source === 'vault' ? '编辑' : '导入编辑'),
                        n.source === 'vault'
                          ? h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-bad dsh-ctf-btn-subtle', disabled: busy, onClick: () => { void onDeleteNode(n.id) } }, '删除')
                          : null,
                      ),
                    )
                  }),
                ),
            h('form', { className: 'dsh-ctf-form dsh-ctf-vault-form', onSubmit: onSaveNode },
              h('h4', null, editingId ? '编辑托管远程节点' : '新增托管远程节点'),
              h('div', { className: 'dsh-ctf-two-col' },
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '节点名称'), h('input', { type: 'text', value: form.name, onChange: e => setForm({ ...form, name: e.target.value }), placeholder: '如 GPU-Hashcat / Win-RE' })),
                h('div', { className: 'dsh-ctf-two-col' },
                  h('label', { className: 'dsh-ctf-field' }, h('span', null, '系统类型'),
                    h('select', {
                      value: form.osType,
                      onChange: e => {
                        const ot = e.target.value
                        setForm({
                          ...form,
                          osType: ot,
                          user: form.user === 'root' && ot === 'windows' ? 'Administrator' : (form.user === 'Administrator' && ot === 'linux' ? 'root' : form.user),
                          workdir: (form.workdir === '/tmp/ctf-work' || form.workdir === 'C:/ctf-work') ? (ot === 'windows' ? 'C:/ctf-work' : '/tmp/ctf-work') : form.workdir,
                        })
                      },
                    },
                      h('option', { value: 'linux' }, '🐧 Linux (Bash)'),
                      h('option', { value: 'windows' }, '🪟 Windows (PowerShell)'),
                      h('option', { value: 'auto' }, '自动探测'),
                    ),
                  ),
                  h('label', { className: 'dsh-ctf-field' }, h('span', null, '认证方式'),
                    h('select', {
                      value: form.authType,
                      onChange: e => {
                        const at = e.target.value
                        setForm({
                          ...form,
                          authType: at,
                          osType: at === 'winrm' ? 'windows' : form.osType,
                          port: at === 'winrm' ? (form.port === '22' || !form.port ? '5985' : form.port) : (form.port === '5985' ? '22' : form.port),
                          user: at === 'winrm' && form.user === 'root' ? 'Administrator' : form.user,
                          workdir: at === 'winrm' && form.workdir === '/tmp/ctf-work' ? 'C:/ctf-work' : form.workdir,
                        })
                      },
                    },
                      h('option', { value: 'ssh_key' }, 'SSH 密钥'),
                      h('option', { value: 'password' }, 'SSH 密码'),
                      h('option', { value: 'winrm' }, 'WinRM 密码 (Windows 5985)'),
                      h('option', { value: 'ssh_config' }, 'ssh_config'),
                    ),
                  ),
                ),
              ),
              form.authType === 'ssh_config'
                ? h('label', { className: 'dsh-ctf-field' }, h('span', null, 'SSH Config 别名 (Alias)'), h('input', { type: 'text', value: form.alias, onChange: e => setForm({ ...form, alias: e.target.value }), placeholder: '如 oracle-server' }))
                : h('div', { className: 'dsh-ctf-two-col' },
                    h('label', { className: 'dsh-ctf-field' }, h('span', null, '主机地址 (Host)'), h('input', { type: 'text', value: form.host, onChange: e => setForm({ ...form, host: e.target.value }), placeholder: 'IP 或域名' })),
                    h('div', { className: 'dsh-ctf-two-col' },
                      h('label', { className: 'dsh-ctf-field' }, h('span', null, '端口'), h('input', { type: 'text', value: form.port, onChange: e => setForm({ ...form, port: e.target.value }) })),
                      h('label', { className: 'dsh-ctf-field' }, h('span', null, '用户'), h('input', { type: 'text', value: form.user, onChange: e => setForm({ ...form, user: e.target.value }) })),
                    ),
                  ),
              (form.authType === 'password' || form.authType === 'winrm')
                ? h('label', { className: 'dsh-ctf-field' }, h('span', null, editingId ? (form.authType === 'winrm' ? 'WinRM 密码（留空保持不变）' : 'SSH 密码（留空保持不变）') : (form.authType === 'winrm' ? 'WinRM 密码' : 'SSH 密码')), h('input', { type: 'password', value: form.password, onChange: e => setForm({ ...form, password: e.target.value }) }))
                : (form.authType === 'ssh_key'
                    ? h('div', { className: 'dsh-ctf-two-col' },
                        h('label', { className: 'dsh-ctf-field' }, h('span', null, '私钥路径（可选）'), h('input', { type: 'text', value: form.identityFile, onChange: e => setForm({ ...form, identityFile: e.target.value }), placeholder: 'C:\\Users\\...\\id_ed25519' })),
                        h('label', { className: 'dsh-ctf-field' }, h('span', null, '私钥口令（可选）'), h('input', { type: 'password', value: form.passphrase, onChange: e => setForm({ ...form, passphrase: e.target.value }) })),
                      )
                    : null),
              h('div', { className: 'dsh-ctf-two-col' },
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '远端工作目录'), h('input', { type: 'text', value: form.workdir, onChange: e => setForm({ ...form, workdir: e.target.value }) })),
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '公网 OOB/回连地址（可选）'), h('input', { type: 'text', value: form.publicHost, onChange: e => setForm({ ...form, publicHost: e.target.value }), placeholder: '1.2.3.4' })),
              ),
              h('div', { className: 'dsh-ctf-two-col' },
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '标签（逗号分隔）'), h('input', { type: 'text', value: form.tags, onChange: e => setForm({ ...form, tags: e.target.value }), placeholder: 'gpu, oob, pwn' })),
                h('label', { className: 'dsh-ctf-field' }, h('span', null, '跳板机 ProxyJump（可选）'), h('input', { type: 'text', value: form.proxyJump, onChange: e => setForm({ ...form, proxyJump: e.target.value }) })),
              ),
              h('div', { className: 'dsh-ctf-form-actions' },
                editingId ? h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: () => setEditingId('') }, '取消编辑') : null,
                h('button', { type: 'submit', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy }, editingId ? '保存修改' : '加密保存节点'),
              ),
            ),
            h(BatchImportBox, {
              title: '📥 批量导入远程 Linux / Windows 服务器（JSON 或 | 分隔行）',
              placeholder: '# 格式：名称 | linux/windows | 主机 | 端口 | 用户 | ssh_key/password | 密钥路径或密码 | 公网OOB | 标签\nGPU-Linux | linux | 10.0.0.2 | 22 | root | password | pass123 | 1.2.3.4 | gpu,oob\nWin-RE | windows | 10.0.0.3 | 22 | Administrator | password | pass456 | | re,pe',
              endpoint: '/compute/node/import-batch',
              onImported: (data) => {
                acceptSnapshot(data)
                addToast(`已批量加密导入 ${(data.imported || []).length} 台远程服务器${(data.errors || []).length ? `（${data.errors.length} 条失败）` : ''}`, (data.errors || []).length ? 'warn' : 'success')
              },
            }),
          ),

          challenges.length > 0
            ? h('section', { className: 'dsh-ctf-detail-section' },
                h('h4', null, '单题快速同步 / 拉回产物'),
                h('div', { className: 'dsh-ctf-two-col' },
                  h('label', { className: 'dsh-ctf-field' }, h('span', null, '目标题目'),
                    h('select', { value: syncCid, onChange: e => setSyncCid(e.target.value) },
                      ...challenges.map(ch => h('option', { key: ch.id, value: ch.id }, `${ch.category} / ${ch.title}`)),
                    ),
                  ),
                  h('label', { className: 'dsh-ctf-field' }, h('span', null, '目标节点'),
                    h('select', { value: syncTarget === 'wsl' ? '__wsl__' : syncNodeId, onChange: e => {
                      if (e.target.value === '__wsl__') setSyncTarget('wsl')
                      else { setSyncTarget('remote'); setSyncNodeId(e.target.value) }
                    } },
                      h('option', { value: '__wsl__' }, `🐧 WSL-Kali (${wslDistro})`),
                      ...allNodes.map(n => h('option', { key: n.id, value: n.id }, `🌐 ${n.name}`)),
                    ),
                  ),
                ),
                h('div', { className: 'dsh-ctf-attach-url-row' },
                  h('input', { type: 'text', value: pullPath, onChange: e => setPullPath(e.target.value), placeholder: '要拉回的远端/WSL 路径（如 out.bin 或 /tmp/ctf-work/...）' }),
                  h('select', { value: pullSubdir, onChange: e => setPullSubdir(e.target.value) },
                    h('option', { value: '分析' }, '分析/'),
                    h('option', { value: '解题脚本' }, '解题脚本/'),
                  ),
                ),
                h('div', { className: 'dsh-ctf-form-actions' },
                  h('button', { type: 'button', className: 'dsh-ctf-btn dsh-ctf-btn-primary', disabled: busy || !syncCid, onClick: async () => { setBusy(true); try { await syncChallengeCompute(syncCid, syncTarget, syncNodeId) } finally { setBusy(false) } } }, '同步附件到节点'),
                  h('button', { type: 'button', className: 'dsh-ctf-btn', disabled: busy || !syncCid || !pullPath.trim(), onClick: async () => { setBusy(true); try { await pullChallengeCompute(syncCid, syncTarget, syncNodeId, pullPath.trim(), pullSubdir) } finally { setBusy(false) } } }, '拉回产物'),
                ),
              )
            : null,

          h(ErrorLine, { message: error }),
          h('div', { className: 'dsh-ctf-form-actions' },
            h('button', { type: 'button', className: 'dsh-ctf-btn', onClick: onClose }, '关闭'),
          ),
        ),
      )
    }

    function Overlay() {
      const state = useStoreState()
      let dialog = null
      if (state.dialog?.type === 'init') dialog = h(InitDialog, { onClose: closeDialog })
      else if (state.dialog?.type === 'new-challenge') dialog = h(NewChallengeDialog, { onClose: closeDialog })
      else if (state.dialog?.type === 'vault') dialog = h(VaultDialog, { onClose: closeDialog })
      else if (state.dialog?.type === 'baidu') dialog = h(BaiduPanDialog, { onClose: closeDialog, initialChallengeId: state.dialog?.challengeId })
      else if (state.dialog?.type === 'compute') dialog = h(ComputeDialog, { onClose: closeDialog, initialChallengeId: state.dialog?.challengeId })
      else if (state.dialog?.type === 'models') dialog = h(ModelControlDialog, { onClose: closeDialog })
      else if (state.dialog?.type === 'settings') dialog = h(SettingsDialog, { onClose: closeDialog })
      else if (state.dialog?.type === 'challenge-import') dialog = h(ChallengeImportDialog, { onClose: closeDialog, initialVaultId: state.dialog?.vaultId })
      else if (state.dialog?.type === 'theory') dialog = h(TheoryDialog, { onClose: closeDialog, initialVaultId: state.dialog?.vaultId })
      else if (state.dialog?.type === 'report') dialog = h(ReportDialog, { onClose: closeDialog })
      else if (state.dialog?.type === 'challenge') dialog = h(ChallengeDialog, { key: `${state.dialog.challengeId}:${state.dialog.initialEdit ? 'edit' : 'view'}`, challengeId: state.dialog.challengeId, initialEdit: Boolean(state.dialog.initialEdit), onClose: closeDialog })
      else if (state.dialog?.type === 'reset') dialog = h(ResetDialog, { onClose: closeDialog })
      return h(React.Fragment, null,
        h(Style),
        state.active && state.filePanel && state.snapshot?.initialized
          ? h(FilePanel, { state, onCollapse: () => toggleFilePanel(false) })
          : null,
        state.flagAlerts.length > 0
          ? h('div', { className: 'dsh-ctf-flag-stack', 'aria-live': 'assertive' },
              state.flagAlerts.length >= 2
                ? h('div', { className: 'dsh-ctf-flag-stack-bar' },
                    h('span', { className: 'dsh-ctf-small', style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } }, h(FlagIcon, { size: 12 }), `${state.flagAlerts.length} 条 Flag 提醒`),
                    h('button', { type: 'button', className: 'dsh-ctf-mini-copy', onClick: dismissAllFlagAlerts }, '全部关闭'),
                  )
                : null,
              ...state.flagAlerts.map(alert => h(FlagAlertCard, { key: alert.id, alert })),
            )
          : null,
        h('div', { className: 'dsh-ctf-toasts', 'aria-live': 'polite' },
          ...state.toasts.map(toast => h('div', {
            key: toast.id,
            className: `dsh-ctf-toast is-${toast.kind}`,
            role: toast.kind === 'candidate' || toast.kind === 'solved' ? 'status' : 'status',
            onClick: () => {
              if (toast.challengeId) openChallengeDialog(toast.challengeId)
              dismissToast(toast.id)
            },
          },
            h('div', { className: 'dsh-ctf-toast-text' }, toast.text),
            h('button', {
              type: 'button',
              className: 'dsh-ctf-toast-close',
              'aria-label': '关闭提醒',
              onClick: event => { event.stopPropagation(); dismissToast(toast.id) },
            }, '×'),
          )),
        ),
        dialog,
      )
    }

    const CSS = `
.dsh-ctf-sidebar { box-sizing:border-box; position:relative; height:100%; max-height:100%; min-height:0; width:100%; min-width:0; display:flex; flex-direction:column; background:var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-base)); color:var(--dsw-alias-label-primary); font-family:inherit; font-size:13px; overflow:hidden; -webkit-app-region:no-drag; }
.dsh-ctf-sidebar.is-collapsed { align-items:center; justify-content:flex-start; padding-top:12px; }
.dsh-ctf-collapsed-btn { width:34px; height:34px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); cursor:pointer; }
.dsh-ctf-sidebar-head { display:flex; flex-direction:column; gap:6px; padding:8px 10px 6px; flex:0 0 auto; }
.dsh-ctf-head-row { display:flex; align-items:center; justify-content:space-between; gap:8px; height:32px; }
.dsh-ctf-head-title-wrap { display:flex; align-items:center; gap:7px; min-width:0; }
.dsh-ctf-brand-mark { display:inline-flex; align-items:center; justify-content:center; color:var(--dsw-alias-brand-primary); flex:0 0 auto; }
.dsh-ctf-head-counter { font-size:11px; color:var(--dsw-alias-label-secondary); font-variant-numeric:tabular-nums; padding:1px 6px; border-radius:999px; background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-head-icons { display:flex; align-items:center; gap:2px; flex:0 0 auto; }
.dsh-ctf-icon-btn { display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; padding:0; border:0; border-radius:50%; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; }
.dsh-ctf-icon-btn:hover:not(:disabled) { background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color:var(--dsw-alias-label-primary); }
.dsh-ctf-icon-btn.is-active { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
.dsh-ctf-icon-btn:disabled { opacity:.4; cursor:not-allowed; }
.dsh-ctf-primary-row { display:flex; gap:6px; }
.dsh-ctf-bar-btn { display:inline-flex; align-items:center; justify-content:center; gap:5px; height:34px; padding:0 11px; border:1px solid var(--dsw-alias-border-l2); border-radius:10px; background:var(--dsw-alias-button-elevated-fill, var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-label-primary); font:inherit; font-size:12.5px; font-weight:500; cursor:pointer; white-space:nowrap; }
.dsh-ctf-bar-btn.is-main, .dsh-ctf-bar-btn.is-primary { flex:1 1 auto; min-width:0; }
.dsh-ctf-bar-btn.is-primary { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-label-primary-foreground); }
.dsh-ctf-bar-btn:hover:not(:disabled) { filter:brightness(0.98); background:var(--dsw-alias-button-floating-hover, var(--dsw-alias-bg-layer-2)); }
.dsh-ctf-bar-btn.is-primary:hover:not(:disabled) { background:var(--dsw-alias-button-primary-hover); }
.dsh-ctf-bar-btn:disabled { opacity:.55; cursor:not-allowed; }
.dsh-ctf-inline-zap { display:inline-flex; align-items:center; color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-slot-strip { display:flex; align-items:center; justify-content:space-between; gap:8px; height:28px; padding:0 2px; }
.dsh-ctf-slot-left { display:flex; align-items:center; gap:5px; min-width:0; font-size:11.5px; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-container-mode-sel { flex:1 1 auto; min-width:0; height:22px; padding:0 4px; border:1px solid var(--dsw-alias-border-l1); border-radius:6px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:10.5px; }
.dsh-ctf-slot-icon { display:inline-flex; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-slot-label { font-variant-numeric:tabular-nums; white-space:nowrap; }
.dsh-ctf-slot-q { padding:0 5px; border-radius:999px; font-size:10px; color:var(--dsw-alias-state-business-primary); background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent); }
.dsh-ctf-seg-bar { display:flex; align-items:center; gap:2px; padding:2px; border-radius:8px; background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-seg-btn { flex:1 1 auto; min-width:0; padding:3px 4px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10.5px; white-space:nowrap; cursor:pointer; font-variant-numeric:tabular-nums; }
.dsh-ctf-seg-btn:hover { color:var(--dsw-alias-label-primary); }
.dsh-ctf-seg-btn.is-on { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font-weight:600; box-shadow:0 1px 2px rgba(0,0,0,.08); }
.dsh-ctf-search-wrap { position:relative; display:flex; align-items:center; }
.dsh-ctf-search-icon { position:absolute; left:8px; display:inline-flex; color:var(--dsw-alias-label-secondary); pointer-events:none; }
.dsh-ctf-search-wrap .dsh-ctf-search-input { width:100%; margin:0; padding:5px 24px 5px 26px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-base); }
.dsh-ctf-search-clear { position:absolute; right:5px; width:18px; height:18px; padding:0; border:0; border-radius:50%; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; display:inline-flex; align-items:center; justify-content:center; }
.dsh-ctf-meta-strip { display:flex; align-items:center; flex-wrap:wrap; gap:4px; margin:0 2px 6px; }
.dsh-ctf-agent0-wrap { display:flex; flex-direction:column; gap:6px; margin:2px 2px 10px; }
.dsh-ctf-agent0-card { box-sizing:border-box; width:100%; display:flex; flex-direction:column; gap:7px; padding:12px 13px; border:1px solid var(--dsw-alias-border-l2); border-left:3.5px solid var(--dsw-alias-brand-primary); border-radius:11px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; text-align:left; cursor:pointer; transition:background .15s ease, border-color .15s ease, box-shadow .15s ease; }
.dsh-ctf-agent0-card:hover { background:var(--dsw-alias-bg-layer-2); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 55%, var(--dsw-alias-border-l2)); box-shadow:0 3px 10px rgba(0,0,0,.09); }
.dsh-ctf-agent0-card.is-run { border-left-color:var(--dsw-alias-state-business-primary); background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 7%, var(--dsw-alias-bg-layer-1)); }
.dsh-ctf-agent0-card.is-done { border-left-color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-agent0-card.is-error { border-left-color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, var(--dsw-alias-border-l2)); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, var(--dsw-alias-bg-layer-1)); }
.dsh-ctf-agent0-top { display:flex; align-items:center; justify-content:space-between; gap:8px; width:100%; }
.dsh-ctf-agent0-title-group { display:flex; align-items:center; gap:8px; min-width:0; }
.dsh-ctf-dot.is-lg { width:9px; height:9px; }
.dsh-ctf-agent0-title { font-size:13.5px; font-weight:650; line-height:1.25; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.dsh-ctf-agent0-state-group { display:flex; align-items:center; gap:5px; flex:0 0 auto; }
.dsh-ctf-agent0-badge { padding:2px 8px; border-radius:999px; font-size:10.5px; font-weight:600; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); border:1px solid var(--dsw-alias-border-l1); white-space:nowrap; }
.dsh-ctf-agent0-badge.is-run { color:var(--dsw-alias-state-business-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-business-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, var(--dsw-alias-bg-base)); }
.dsh-ctf-agent0-badge.is-done { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, var(--dsw-alias-bg-base)); }
.dsh-ctf-agent0-badge.is-error { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, var(--dsw-alias-bg-base)); }
.dsh-ctf-agent0-arrow { color:var(--dsw-alias-label-secondary); font-size:15px; line-height:1; }
.dsh-ctf-agent0-sub { display:flex; align-items:center; flex-wrap:wrap; gap:6px; font-size:11.5px; color:var(--dsw-alias-label-secondary); line-height:1.35; }
.dsh-ctf-agent0-host { max-width:145px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:11px; }
.dsh-ctf-agent0-fast { display:inline-flex; align-items:center; gap:3px; padding:1px 6px; border-radius:999px; font-size:10px; font-weight:600; color:var(--dsw-alias-state-success-primary); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 12%, transparent); }
.dsh-ctf-agent0-model { max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10.5px; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-agent0-pills { display:flex; align-items:center; flex-wrap:wrap; gap:5px; padding-top:2px; border-top:1px solid color-mix(in srgb, var(--dsw-alias-border-l1) 70%, transparent); }
.dsh-ctf-agent0-errbtn { width:100%; display:inline-flex; align-items:center; justify-content:center; gap:6px; padding:7px 10px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 50%, transparent); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 11%, var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-state-error-primary); font:inherit; font-size:11.5px; font-weight:600; cursor:pointer; }
.dsh-ctf-agent0-errbtn:hover { background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 18%, var(--dsw-alias-bg-layer-1)); }
.dsh-ctf-link-chip { display:inline-flex; align-items:center; gap:5px; padding:2px 7px; border:0; border-radius:999px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font:inherit; font-size:10.5px; cursor:pointer; }
.dsh-ctf-link-chip:hover { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-meta-pill { padding:1px 6px; border-radius:999px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font-size:10px; }
.dsh-ctf-meta-pill.is-run { color:var(--dsw-alias-state-business-primary); background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent); }
.dsh-ctf-meta-pill.is-error { border:0; cursor:pointer; font:inherit; font-size:10px; color:var(--dsw-alias-state-error-primary); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); font-weight:600; }
.dsh-ctf-row-actions { display:flex; align-items:center; gap:2px; padding-right:2px; flex:0 0 auto; opacity:.72; }
.dsh-ctf-challenge:hover .dsh-ctf-row-actions { opacity:1; }
.dsh-ctf-row-btn { display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; padding:0; border:0; border-radius:5px; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; }
.dsh-ctf-row-btn:hover { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-brand-primary); }
.dsh-ctf-dock { flex:0 0 auto; display:flex; flex-direction:column; border-top:1px solid var(--dsw-alias-border-l1); padding:6px 10px 8px; gap:5px; }
.dsh-ctf-submodes { display:flex; gap:5px; }
.dsh-ctf-submode-btn { flex:1 1 0; min-width:0; display:inline-flex; align-items:center; justify-content:center; gap:4px; height:25px; padding:0 6px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font:inherit; font-size:10.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; cursor:pointer; }
.dsh-ctf-submode-btn:hover:not(:disabled) { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l2); }
.dsh-ctf-submode-btn:disabled { opacity:.42; cursor:not-allowed; }
.dsh-ctf-util-grid { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:3px; }
.dsh-ctf-util-btn { display:inline-flex; flex-direction:column; align-items:center; justify-content:center; gap:2px; padding:5px 2px; border:0; border-radius:7px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10px; cursor:pointer; }
.dsh-ctf-util-btn:hover:not(:disabled) { background:var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-bg-layer-2)); color:var(--dsw-alias-label-primary); }
.dsh-ctf-util-btn.is-active { color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); }
.dsh-ctf-util-btn:disabled { opacity:.4; cursor:not-allowed; }
.dsh-ctf-step-input::-webkit-inner-spin-button, .dsh-ctf-step-input::-webkit-outer-spin-button { -webkit-appearance:none; margin:0; }
.dsh-ctf-settings-grid { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
.dsh-ctf-set-card { padding:12px 13px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:8px; }
.dsh-ctf-set-card h4 { margin:0 0 2px; font-size:12.5px; font-weight:650; }
.dsh-ctf-set-actions { display:flex; gap:6px; margin-top:2px; }
.dsh-ctf-kv-list { display:flex; flex-direction:column; gap:5px; font-size:11.5px; }
.dsh-ctf-kv { display:flex; align-items:center; justify-content:space-between; gap:10px; }
.dsh-ctf-kv > span:first-child { color:var(--dsw-alias-label-secondary); flex:0 0 auto; }
.dsh-ctf-head-top { display:flex; align-items:flex-start; justify-content:space-between; gap:8px; }
.dsh-ctf-head-brand { min-width:0; }
.dsh-ctf-kicker { font-size:9.5px; letter-spacing:.12em; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-title { font-size:14.5px; line-height:1.25; font-weight:650; white-space:nowrap; }
.dsh-ctf-esc-hint { padding:2px 7px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px; font-size:10px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.dsh-ctf-quickbar { display:grid; grid-template-columns:repeat(2, minmax(0, 1fr)); gap:5px; }
.dsh-ctf-quickbtn { display:inline-flex; align-items:center; justify-content:center; gap:4px; min-width:0; height:26px; padding:0 6px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; white-space:nowrap; cursor:pointer; }
.dsh-ctf-quickbtn:hover:not(:disabled) { border-color:var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-quickbtn.is-active { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
.dsh-ctf-quickbtn:disabled { opacity:.45; cursor:not-allowed; }
.dsh-ctf-action-grid { display:grid; grid-template-columns:1fr 1fr; gap:6px; margin:0 2px 8px; }
.dsh-ctf-action-grid .dsh-ctf-btn { min-width:0; width:100%; padding:5px 8px; }
.dsh-ctf-filter-bar { display:flex; flex-wrap:wrap; gap:4px; margin:2px 2px 6px; }
.dsh-ctf-filter-pill { padding:2px 7px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10px; cursor:pointer; white-space:nowrap; }
.dsh-ctf-filter-pill:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l2); }
.dsh-ctf-filter-pill.is-on { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); font-weight:600; }
.dsh-ctf-search-input { box-sizing:border-box; width:calc(100% - 4px); margin:0 2px 6px; padding:5px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; }
.dsh-ctf-watch-banner { display:flex; align-items:center; justify-content:space-between; gap:6px; margin:0 2px 8px; padding:5px 8px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 45%, transparent); border-radius:7px; background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent); font-size:11px; }
.dsh-ctf-watch-text { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dsh-ctf-tag.is-cloud { color:var(--dsw-alias-state-business-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-business-primary) 45%, transparent); }
.dsh-ctf-cloud-box { padding:10px 11px; border:1px solid var(--dsw-alias-border-l1); border-left:3px solid var(--dsw-alias-state-business-primary); border-radius:9px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:7px; }
.dsh-ctf-cloud-head { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; }
.dsh-ctf-cloud-item { display:flex; flex-direction:column; gap:5px; padding-top:6px; border-top:1px solid var(--dsw-alias-border-l1); }
.dsh-ctf-cloud-row { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.dsh-ctf-cloud-url { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10.5px; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; user-select:all; }
.dsh-ctf-cloud-actions { display:flex; flex-wrap:wrap; gap:6px; }
.dsh-ctf-baidu-panel, .dsh-ctf-compute-panel { display:flex; flex-direction:column; gap:12px; }
.dsh-ctf-perf-bar { box-sizing:border-box; width:100%; display:flex; align-items:center; justify-content:space-between; gap:6px; margin:0 2px 6px; padding:5px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font:inherit; font-size:10.5px; cursor:pointer; }
.dsh-ctf-perf-bar:hover { border-color:var(--dsw-alias-border-l2); color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-perf-bar.is-high { border-color:color-mix(in srgb, #d97706 45%, var(--dsw-alias-border-l1)); }
.dsh-ctf-perf-bar.is-crit { border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, var(--dsw-alias-border-l1)); color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-perf-left, .dsh-ctf-perf-right { display:inline-flex; align-items:center; gap:5px; min-width:0; }
.dsh-ctf-perf-dot { width:7px; height:7px; border-radius:50%; flex:0 0 auto; background:var(--dsw-alias-state-success-primary); }
.dsh-ctf-perf-dot.is-elev { background:#eab308; }
.dsh-ctf-perf-dot.is-high { background:#f97316; }
.dsh-ctf-perf-dot.is-crit { background:var(--dsw-alias-state-error-primary); }
.dsh-ctf-perf-offload { padding:0 5px; border-radius:999px; font-size:9.5px; font-weight:600; color:#f97316; background:color-mix(in srgb, #f97316 14%, transparent); }
.dsh-ctf-perf-mode { padding:0 6px; border-radius:999px; font-size:9.5px; font-weight:600; color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 11%, transparent); }
.dsh-ctf-perf-box { border-left-color:var(--dsw-alias-brand-primary); }
.dsh-ctf-perf-modes { display:grid; grid-template-columns:repeat(4, minmax(0, 1fr)); gap:6px; }
.dsh-ctf-perf-choice { height:30px; padding:0 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); font:inherit; font-size:11.5px; cursor:pointer; }
.dsh-ctf-perf-choice:hover:not(:disabled) { border-color:var(--dsw-alias-border-l2); color:var(--dsw-alias-label-primary); }
.dsh-ctf-perf-choice.is-on { border-color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 13%, var(--dsw-alias-bg-base)); color:var(--dsw-alias-brand-primary); font-weight:650; }
.dsh-ctf-three-col { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:8px; }
.dsh-ctf-badge.is-bad { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 11%, transparent); }
.dsh-ctf-badge.is-warn { color:#d97706; border-color:color-mix(in srgb, #d97706 45%, transparent); background:color-mix(in srgb, #d97706 11%, transparent); }
.dsh-ctf-detect-pill.is-warn { color:#d97706; border-color:color-mix(in srgb, #d97706 45%, transparent); background:color-mix(in srgb, #d97706 11%, transparent); }
.dsh-ctf-compute-bar { padding:9px 11px; border:1px solid var(--dsw-alias-border-l1); border-left:3px solid var(--dsw-alias-brand-primary); border-radius:9px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:6px; }
.dsh-ctf-fmt-bar { display:flex; align-items:center; justify-content:space-between; gap:6px; padding:3px 6px; border-radius:6px; background:var(--dsw-alias-bg-base); }
.dsh-ctf-fmt-edit { display:flex; flex-direction:column; gap:5px; padding:4px 2px; }
.dsh-ctf-fmt-edit input { box-sizing:border-box; width:100%; padding:4px 7px; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; }
.dsh-ctf-bulk-bar { display:flex; align-items:center; justify-content:space-between; gap:6px; margin:2px 2px 6px; flex-wrap:wrap; }
.dsh-ctf-bulk-actions { display:flex; gap:4px; }
.dsh-ctf-tag.is-skill { color:var(--dsw-alias-state-done-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-done-primary) 45%, transparent); }
.dsh-ctf-scan-list { display:flex; flex-direction:column; gap:6px; max-height:240px; overflow-y:auto; margin-top:6px; }
.dsh-ctf-scan-item { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:7px 9px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-scan-item.is-match { border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 50%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, var(--dsw-alias-bg-layer-1)); }
.dsh-ctf-scan-meta { display:flex; flex-direction:column; gap:2px; min-width:0; flex:1 1 auto; }
.dsh-ctf-scan-name { font-size:12px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dsh-ctf-auto-detect-bar { padding:8px 10px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 35%, transparent); border-radius:8px; background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 6%, var(--dsw-alias-bg-layer-1)); display:flex; flex-direction:column; gap:5px; }
.dsh-ctf-detect-pills { display:flex; flex-wrap:wrap; gap:5px; }
.dsh-ctf-detect-pill { display:inline-flex; align-items:center; gap:3px; padding:2px 7px; border:1px solid var(--dsw-alias-border-l2); border-radius:999px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:10.5px; line-height:1.4; }
button.dsh-ctf-detect-pill { cursor:pointer; }
button.dsh-ctf-detect-pill:hover { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
.dsh-ctf-detect-pill.is-cloud { color:var(--dsw-alias-state-business-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-business-primary) 45%, transparent); }
.dsh-ctf-detect-pill.is-dl { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); }
.dsh-ctf-detect-pill.is-remote { color:var(--dsw-alias-state-warn-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
.dsh-ctf-detect-pill.is-cat { color:var(--dsw-alias-brand-primary); border-color:color-mix(in srgb, var(--dsw-alias-brand-primary) 45%, transparent); }
.dsh-ctf-sidebar-scroll::-webkit-scrollbar { width:10px; height:10px; }
.dsh-ctf-sidebar-scroll::-webkit-scrollbar-track { background:transparent; }
.dsh-ctf-sidebar-scroll::-webkit-scrollbar-thumb { border-radius:999px; border:2px solid transparent; background-clip:content-box; background-color:color-mix(in srgb, var(--dsw-alias-label-secondary) 42%, transparent); }
.dsh-ctf-sidebar-scroll::-webkit-scrollbar-thumb:hover { background-color:color-mix(in srgb, var(--dsw-alias-label-secondary) 62%, transparent); }
.dsh-ctf-sidebar-scroll::-webkit-scrollbar-thumb:active { background-color:color-mix(in srgb, var(--dsw-alias-label-primary) 72%, transparent); }
.dsh-ctf-modal-body::-webkit-scrollbar, .dsh-ctf-scan-list::-webkit-scrollbar, .dsh-ctf-vault-list::-webkit-scrollbar { width:6px; height:6px; }
.dsh-ctf-modal-body::-webkit-scrollbar-thumb, .dsh-ctf-scan-list::-webkit-scrollbar-thumb, .dsh-ctf-vault-list::-webkit-scrollbar-thumb { border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-label-secondary) 28%, transparent); }
.dsh-ctf-sidebar-scroll { flex:1 1 0; min-height:0; overflow-y:auto; overflow-x:hidden; margin-right:6px; padding:8px 6px 20px 10px; scrollbar-gutter:stable; overscroll-behavior:contain; -webkit-app-region:no-drag; }
.dsh-ctf-section-compact { padding:7px 2px 8px !important; }
.dsh-ctf-compact-row { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:0 4px; }
.dsh-ctf-slot-card { margin:2px 2px 7px; padding:6px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:5px; }
.dsh-ctf-slot-head { display:flex; align-items:center; justify-content:space-between; gap:6px; min-width:0; }
.dsh-ctf-slot-title { font-size:11px; font-weight:650; white-space:nowrap; }
.dsh-ctf-slot-badges { display:flex; align-items:center; gap:4px; flex-wrap:nowrap; }
.dsh-ctf-slot-stepper { display:flex; align-items:center; gap:4px; }
.dsh-ctf-step-btn { flex:0 0 auto; width:24px; height:24px; padding:0; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:14px; line-height:1; cursor:pointer; }
.dsh-ctf-step-btn:hover { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
.dsh-ctf-step-input { flex:1 1 auto; min-width:0; width:44px; height:24px; padding:0 4px; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; font-weight:600; text-align:center; -moz-appearance:textfield; appearance:textfield; }
.dsh-ctf-step-inf { flex:0 0 auto; height:24px; padding:0 8px; border:1px solid var(--dsw-alias-border-l2); border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10.5px; cursor:pointer; white-space:nowrap; }
.dsh-ctf-step-inf.is-on { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 12%, transparent); font-weight:600; }
.dsh-ctf-active-chips { display:flex; flex-wrap:wrap; gap:4px; }
.dsh-ctf-active-chip { display:inline-flex; align-items:center; gap:3px; max-width:100%; padding:1px 4px 1px 6px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-business-primary) 42%, transparent); border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent); font-size:10px; }
.dsh-ctf-active-chip-name { max-width:110px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dsh-ctf-active-chip-time { color:var(--dsw-alias-label-secondary); font-size:9.5px; }
.dsh-ctf-active-chip-stop { width:14px; height:14px; padding:0; border:0; border-radius:50%; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:12px; line-height:1; cursor:pointer; }
.dsh-ctf-active-chip-stop:hover { background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 20%, transparent); color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-drawer-head { width:100%; display:flex; align-items:center; justify-content:space-between; gap:6px; padding:2px 2px; border:0; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; cursor:pointer; }
.dsh-ctf-drawer-head:hover { color:var(--dsw-alias-label-primary); }
.dsh-ctf-drawer-body { display:flex; flex-direction:column; gap:4px; padding-top:4px; border-top:1px solid var(--dsw-alias-border-l1); }
.dsh-ctf-mini-pills { display:flex; flex-wrap:wrap; gap:3px; padding:2px 0 0; cursor:pointer; }
.dsh-ctf-mini-pill { padding:1px 5px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px; font-size:9.5px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.dsh-ctf-mini-pill.is-on { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 42%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 8%, transparent); }
.dsh-ctf-sidebar-empty { padding:22px 16px; }
.dsh-ctf-rootpath { padding:3px 5px 10px; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10px; line-height:1.5; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.dsh-ctf-section { padding:11px 2px 14px; border-top:1px solid var(--dsw-alias-border-l1); }
.dsh-ctf-section:first-of-type { border-top:0; }
.dsh-ctf-section-head { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0 4px 9px; }
.dsh-ctf-section-title { font-weight:650; font-size:13px; }
.dsh-ctf-count { color:var(--dsw-alias-label-secondary); font-size:11px; white-space:nowrap; }
.dsh-ctf-plus { border:0; background:transparent; color:var(--dsw-alias-brand-primary); font-size:12px; cursor:pointer; padding:2px 3px; }
.dsh-ctf-btn { box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center; gap:5px; min-height:29px; padding:5px 11px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; line-height:1.3; cursor:pointer; white-space:nowrap; }
.dsh-ctf-btn:hover:not(:disabled) { border-color:var(--dsw-alias-border-l2); }
.dsh-ctf-btn:disabled { opacity:.5; cursor:not-allowed; }
.dsh-ctf-btn-primary { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-label-primary-foreground); }
.dsh-ctf-btn-primary:hover:not(:disabled) { background:var(--dsw-alias-button-primary-hover); border-color:var(--dsw-alias-button-primary-hover); }
.dsh-ctf-btn-subtle { min-height:25px; padding:3px 9px; font-size:11px; }
.dsh-ctf-btn-good { border-color:var(--dsw-alias-state-success-primary); color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-btn-bad { border-color:var(--dsw-alias-state-error-primary); color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-full { width:100%; }
.dsh-ctf-muted { color:var(--dsw-alias-label-secondary); line-height:1.6; }
.dsh-ctf-small { font-size:11px; }
.dsh-ctf-hint { margin:2px 0 8px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.6; }
.dsh-ctf-empty { padding:4px 5px 8px; font-size:12px; }
.dsh-ctf-inline-error { margin:5px 4px 8px; padding:7px 9px; border-radius:7px; color:var(--dsw-alias-state-error-primary); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); font-size:11px; line-height:1.55; overflow-wrap:anywhere; }
.dsh-ctf-phase { margin:0 4px 7px; font-size:12px; font-weight:600; color:var(--dsw-alias-label-primary); }
.dsh-ctf-theory { display:flex; flex-direction:column; gap:3px; }
.dsh-ctf-role { width:100%; display:flex; align-items:center; gap:6px; padding:5px 6px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; text-align:left; cursor:pointer; }
.dsh-ctf-role:hover { background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-dot { width:6px; height:6px; border-radius:50%; background:var(--dsw-alias-state-idle-primary); flex:0 0 auto; }
.dsh-ctf-dot.is-run { background:var(--dsw-alias-state-business-primary); animation:dsh-ctf-pulse 1.8s ease-in-out infinite; }
.dsh-ctf-dot.is-done { background:var(--dsw-alias-state-success-primary); }
.dsh-ctf-dot.is-warn { background:var(--dsw-alias-state-warn-primary); }
.dsh-ctf-dot.is-error { background:var(--dsw-alias-state-error-primary); }
.dsh-ctf-group { margin:6px 0 8px; }
.dsh-ctf-group-head { width:100%; display:flex; align-items:center; gap:5px; padding:4px 5px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10px; font-weight:650; letter-spacing:.04em; text-align:left; cursor:pointer; }
.dsh-ctf-group-head:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.dsh-ctf-group-title { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dsh-ctf-group-count { flex:0 0 auto; padding:0 5px; border-radius:999px; background:var(--dsw-alias-bg-layer-2); font-size:9px; font-weight:600; }
.dsh-ctf-group-body { padding-left:6px; }
 .dsh-ctf-caret { display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto; width:18px; height:18px; border:1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius:5px; background:color-mix(in srgb, currentColor 10%, transparent); color:var(--dsw-alias-label-secondary); font-size:9px; transition:transform .12s ease, background .12s ease; }
.dsh-ctf-caret.is-open { transform:rotate(90deg); }
.dsh-ctf-caret:hover { background:color-mix(in srgb, currentColor 22%, transparent); }
.dsh-ctf-filepanel-section.is-wp .dsh-ctf-caret { color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-filepanel-section.is-tree .dsh-ctf-caret { color:var(--dsw-alias-state-business-primary); }
.dsh-ctf-wpgroup-head .dsh-ctf-caret { color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-switch { display:flex; align-items:center; gap:7px; margin:6px 4px; padding:5px 7px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font-size:11px; line-height:1.4; cursor:pointer; }
.dsh-ctf-switch input { flex:0 0 auto; accent-color:var(--dsw-alias-state-business-primary); }
.dsh-ctf-toggle-card { margin:4px 3px 10px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:5px; }
.dsh-ctf-toggle-head { font-size:10px; font-weight:650; letter-spacing:.06em; color:var(--dsw-alias-label-secondary); padding:0 2px 1px; }
.dsh-ctf-toggle-row { width:100%; display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 6px; border:1px solid transparent; border-radius:7px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; cursor:pointer; text-align:left; }
.dsh-ctf-toggle-row:hover { background:var(--dsw-alias-bg-layer-2); border-color:var(--dsw-alias-border-l1); }
.dsh-ctf-toggle-meta { display:flex; align-items:center; gap:6px; min-width:0; }
.dsh-ctf-toggle-label { font-weight:550; white-space:nowrap; }
.dsh-ctf-toggle-state { padding:0 5px; border-radius:999px; font-size:9.5px; border:1px solid var(--dsw-alias-border-l1); color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.dsh-ctf-toggle-state.is-on { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.dsh-ctf-toggle-pill { position:relative; flex:0 0 auto; width:30px; height:17px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-label-secondary) 28%, transparent); transition:background .15s ease; }
.dsh-ctf-toggle-pill.is-on { background:var(--dsw-alias-state-success-primary); }
.dsh-ctf-toggle-thumb { position:absolute; top:2px; left:2px; width:13px; height:13px; border-radius:50%; background:#fff; box-shadow:0 1px 2px rgba(0,0,0,.22); transition:transform .15s ease; }
.dsh-ctf-toggle-pill.is-on .dsh-ctf-toggle-thumb { transform:translateX(13px); }
.dsh-ctf-attach-url-row { display:flex; gap:6px; margin-top:7px; }
.dsh-ctf-attach-url-row input { flex:1 1 auto; min-width:0; padding:6px 8px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; }
.dsh-ctf-submit-line { margin:6px 2px 4px; color:var(--dsw-alias-label-secondary); font-size:11px; line-height:1.55; }
.dsh-ctf-flag.is-highlight { border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); font-size:13px; font-weight:600; }
.dsh-ctf-evidence-fold { margin-top:6px; font-size:11px; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-evidence-fold summary { cursor:pointer; }
.dsh-ctf-evidence-fold pre { margin:5px 0 0; }
.dsh-ctf-role-label { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dsh-ctf-role-status { flex:0 0 auto; color:var(--dsw-alias-label-secondary); font-size:10px; }
.dsh-ctf-category { margin:8px 0 10px; }
.dsh-ctf-category-name { padding:0 4px 4px; font-size:10px; letter-spacing:.06em; color:var(--dsw-alias-label-secondary); font-weight:650; }
.dsh-ctf-challenge { display:flex; flex-direction:column; margin:3px 0; border:1px solid transparent; border-left:3px solid transparent; border-radius:7px; background:transparent; }
.dsh-ctf-challenge-top { display:flex; align-items:stretch; width:100%; }
.dsh-ctf-inline-flag { display:flex; align-items:center; gap:5px; padding:0 6px 6px 8px; }
.dsh-ctf-inline-flag code { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; padding:2px 5px; border:1px solid var(--dsw-alias-border-l1); border-radius:5px; background:var(--dsw-alias-bg-base); font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10px; user-select:all; }
.dsh-ctf-mini-copy { flex:0 0 auto; padding:1px 6px; border:1px solid var(--dsw-alias-border-l2); border-radius:5px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:10px; cursor:pointer; }
.dsh-ctf-mini-copy:hover { border-color:var(--dsw-alias-brand-primary); color:var(--dsw-alias-brand-primary); }
.dsh-ctf-flag-stack { position:fixed; z-index:1760; top:52px; right:16px; left:auto; transform:none; -webkit-app-region:no-drag; display:flex; flex-direction:column; gap:8px; width:min(410px, calc(100vw - 310px)); max-height:calc(100vh - 88px); overflow-y:auto; pointer-events:none !important; }
.dsh-ctf-flag-stack-bar { pointer-events:auto !important; -webkit-app-region:no-drag; display:flex; align-items:center; justify-content:space-between; gap:8px; padding:5px 10px; border:1px solid var(--dsw-alias-border-l2); border-radius:9px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); box-shadow:0 8px 24px rgba(0,0,0,.22); }
.dsh-ctf-flag-card { pointer-events:auto !important; -webkit-app-region:no-drag; display:flex; flex-direction:column; gap:7px; padding:11px 12px; border:1px solid var(--dsw-alias-border-l2); border-left:4px solid var(--dsw-alias-state-warn-primary); border-radius:11px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); box-shadow:0 16px 44px rgba(0,0,0,.32); animation:dsh-ctf-pop .16s ease-out; }
.dsh-ctf-flag-card.is-solved { border-left-color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-flag-card.is-rejected, .dsh-ctf-flag-card.is-failed { border-left-color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-flag-msg { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.dsh-ctf-flag-msg.is-err { color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-flag-card-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.dsh-ctf-flag-card-title { font-size:13px; font-weight:650; line-height:1.4; overflow-wrap:anywhere; }
.dsh-ctf-flag-big { font-size:13.5px; padding:7px 9px; }
.dsh-ctf-flag-card-actions { display:flex; flex-wrap:wrap; gap:6px; }
@media (prefers-reduced-motion: no-preference) { @keyframes dsh-ctf-pop { from { opacity:0; transform:translateY(-8px) scale(.98); } to { opacity:1; transform:translateY(0) scale(1); } } }
.dsh-ctf-challenge:hover { background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-challenge.is-solved { border-left-color:var(--dsw-alias-state-success-primary); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.dsh-ctf-challenge.is-candidate { border-left-color:var(--dsw-alias-state-warn-primary); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 10%, transparent); }
.dsh-ctf-challenge.is-submitting { border-left-color:var(--dsw-alias-state-business-primary); background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 9%, transparent); }
.dsh-ctf-challenge.is-solving { border-left-color:var(--dsw-alias-state-business-primary); }
.dsh-ctf-challenge.is-attention { border-left-color:var(--dsw-alias-state-warn-primary); }
.dsh-ctf-challenge.is-waiting { border-left-color:var(--dsw-alias-state-done-primary); }
.dsh-ctf-challenge.is-error { border-left-color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-challenge-main { flex:1 1 auto; min-width:0; display:flex; flex-direction:column; gap:4px; padding:7px 4px 7px 8px; border:0; background:transparent; color:var(--dsw-alias-label-primary); text-align:left; font:inherit; cursor:pointer; }
.dsh-ctf-challenge-main:disabled { cursor:default; }
.dsh-ctf-challenge-title { font-size:12px; line-height:1.45; font-weight:550; overflow-wrap:anywhere; }
.dsh-ctf-challenge-meta { display:flex; flex-wrap:wrap; align-items:center; gap:5px; color:var(--dsw-alias-label-secondary); font-size:10px; }
.dsh-ctf-stage { white-space:nowrap; }
.dsh-ctf-tag { padding:0 5px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px; }
.dsh-ctf-flagmark { color:var(--dsw-alias-state-success-primary); font-size:12px; line-height:1; }
.dsh-ctf-detail-btn { flex:0 0 auto; align-self:center; width:25px; height:25px; margin-right:3px; border:0; border-radius:5px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:17px; cursor:pointer; }
.dsh-ctf-detail-btn:hover { background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); }
.dsh-ctf-report { display:flex; flex-direction:column; gap:4px; }
.dsh-ctf-outputs { margin-top:6px; padding:7px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-output-title { font-size:11px; font-weight:600; margin-bottom:3px; }
.dsh-ctf-output-line { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10px; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.dsh-ctf-output-line.is-clickable { display:block; width:100%; padding:1px 0; border:0; background:transparent; text-align:left; cursor:pointer; }
.dsh-ctf-output-line.is-clickable:hover { text-decoration:underline; }
.dsh-ctf-sidebar-foot { flex:0 0 auto; display:flex; align-items:center; gap:5px; padding:2px 0 0; }
.dsh-ctf-sound-btn { flex:0 0 auto; display:flex; align-items:center; justify-content:center; width:22px; height:22px; border:1px solid var(--dsw-alias-border-l1); border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); cursor:pointer; }
.dsh-ctf-sound-btn:hover { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-border-l2); }
@media (prefers-reduced-motion: no-preference) { @keyframes dsh-ctf-pulse { 0%,100% { opacity:1; } 50% { opacity:.45; } } }
.dsh-ctf-exit-btn { flex:1 1 auto; min-width:0; padding:6px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11.5px; text-align:center; white-space:nowrap; cursor:pointer; }
.dsh-ctf-exit-btn:hover { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-footer-action { display:flex; align-items:center; gap:7px; min-height:29px; padding:4px 8px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:12px; cursor:pointer; }
.dsh-ctf-footer-action:hover { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-footer-glyph { display:inline-flex; align-items:center; justify-content:center; width:15px; color:var(--dsw-alias-brand-primary); font-size:15px; line-height:1; }
.dsh-ctf-dock-anchor { display:flex; }
.dsh-ctf-toasts { position:fixed; z-index:1700; bottom:18px; right:20px; -webkit-app-region:no-drag; display:flex; flex-direction:column-reverse; align-items:flex-end; gap:8px; pointer-events:none; max-width:min(380px, calc(100vw - 32px)); }
.dsh-ctf-toast { pointer-events:auto; -webkit-app-region:no-drag; display:flex; align-items:flex-start; gap:10px; max-width:100%; padding:10px 12px; border:1px solid var(--dsw-alias-border-l2); border-left:3px solid var(--dsw-alias-brand-primary); border-radius:9px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); box-shadow:var(--dsw-elevation-prominent, 0 8px 28px rgba(0,0,0,.18)); font-size:12px; line-height:1.55; cursor:pointer; }
.dsh-ctf-toast.is-solved, .dsh-ctf-toast.is-success { border-left-color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-toast.is-candidate, .dsh-ctf-toast.is-warn { border-left-color:var(--dsw-alias-state-warn-primary); }
.dsh-ctf-toast-text { flex:1 1 auto; overflow-wrap:anywhere; }
.dsh-ctf-toast-close { flex:0 0 auto; width:22px; height:22px; padding:0; border:0; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:17px; line-height:1; cursor:pointer; }
.dsh-ctf-modal-backdrop { position:fixed; inset:0; z-index:1650; -webkit-app-region:no-drag; display:flex; align-items:center; justify-content:center; padding:22px; background:var(--dsw-alias-bg-mask-1, rgba(10,14,20,.48)); }
.dsh-ctf-modal { -webkit-app-region:no-drag; display:flex; flex-direction:column; max-width:560px; width:100%; max-height:88vh; overflow:hidden; border:1px solid var(--dsw-alias-border-l2); border-radius:var(--dsw-radius-panel, 12px); background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); box-shadow:var(--dsw-elevation-prominent, 0 18px 60px rgba(0,0,0,.28)); font-family:inherit; }
.dsh-ctf-modal.is-wide { max-width:760px; }
.dsh-ctf-modal-head { display:flex; align-items:center; justify-content:space-between; gap:12px; flex:0 0 auto; padding:13px 16px; border-bottom:1px solid var(--dsw-alias-border-l1); font-size:14px; }
.dsh-ctf-modal-close { width:26px; height:26px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font-size:22px; line-height:1; cursor:pointer; }
.dsh-ctf-modal-close:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.dsh-ctf-modal-body { flex:1 1 auto; overflow:auto; padding:15px 16px 17px; font-size:12px; line-height:1.6; }
.dsh-ctf-form { display:flex; flex-direction:column; gap:11px; }
.dsh-ctf-field { display:flex; flex-direction:column; gap:4px; font-size:12px; }
.dsh-ctf-field > span { font-weight:550; }
.dsh-ctf-field input[type=text], .dsh-ctf-field input[type=url], .dsh-ctf-field input[type=password], .dsh-ctf-field select, .dsh-ctf-field textarea, .dsh-ctf-remote-form textarea { box-sizing:border-box; width:100%; min-width:0; padding:7px 8px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; line-height:1.55; }
.dsh-ctf-field textarea { resize:vertical; }
.dsh-ctf-field input[type=file] { font:inherit; font-size:12px; }
.dsh-ctf-path-row { display:flex; gap:6px; }
.dsh-ctf-path-row input { flex:1 1 auto; }
.dsh-ctf-two-col { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
.dsh-ctf-check { display:flex; align-items:center; gap:7px; font-size:12px; }
.dsh-ctf-check input { margin:0; }
.dsh-ctf-form-actions { display:flex; justify-content:flex-end; flex-wrap:wrap; gap:7px; margin-top:4px; }
.dsh-ctf-form-error { padding:7px 9px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 40%, transparent); border-radius:7px; background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 9%, transparent); color:var(--dsw-alias-state-error-primary); font-size:11px; overflow-wrap:anywhere; }
.dsh-ctf-attachment-preview { display:flex; flex-wrap:wrap; gap:5px; }
.dsh-ctf-file-chip { padding:2px 6px; border:1px solid var(--dsw-alias-border-l1); border-radius:6px; font-size:10px; color:var(--dsw-alias-label-secondary); overflow-wrap:anywhere; }
.dsh-ctf-detail { display:flex; flex-direction:column; gap:12px; }
.dsh-ctf-detail-top { display:flex; align-items:center; flex-wrap:wrap; gap:8px; }
.dsh-ctf-detail-path { color:var(--dsw-alias-label-secondary); font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10px; overflow-wrap:anywhere; }
.dsh-ctf-badge { display:inline-flex; align-items:center; padding:2px 7px; border:1px solid var(--dsw-alias-border-l1); border-radius:999px; font-size:11px; white-space:nowrap; }
.dsh-ctf-badge.is-solved { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); }
.dsh-ctf-badge.is-candidate { color:var(--dsw-alias-state-warn-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
.dsh-ctf-badge.is-error { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); }
.dsh-ctf-candidate, .dsh-ctf-solvedbox, .dsh-ctf-remote-form { padding:10px 11px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-candidate { border-left:3px solid var(--dsw-alias-state-warn-primary); }
.dsh-ctf-solvedbox { border-left:3px solid var(--dsw-alias-state-success-primary); }
.dsh-ctf-candidate-title { font-weight:650; margin-bottom:6px; }
.dsh-ctf-flag-row { display:flex; align-items:center; flex-wrap:wrap; gap:7px; }
.dsh-ctf-flag { flex:1 1 auto; min-width:0; padding:5px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:6px; background:var(--dsw-alias-bg-base); font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:11px; overflow-wrap:anywhere; user-select:all; }
.dsh-ctf-evidence { margin:7px 0 0; padding:7px 8px; border-radius:6px; background:var(--dsw-alias-bg-base); white-space:pre-wrap; overflow-wrap:anywhere; font-size:11px; max-height:180px; overflow:auto; }
.dsh-ctf-verify-actions { display:flex; flex-wrap:wrap; gap:7px; }
.dsh-ctf-detail-section h4, .dsh-ctf-remote-form h4 { margin:0 0 5px; font-size:12px; }
.dsh-ctf-description { margin:0; padding:9px 10px; max-height:300px; overflow:auto; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-base); white-space:pre-wrap; overflow-wrap:anywhere; font:inherit; font-size:12px; line-height:1.65; }
.dsh-ctf-filelist { margin:0; padding-left:18px; }
.dsh-ctf-progress-grid { display:grid; grid-template-columns:max-content 1fr; gap:3px 10px; font-size:11px; }
.dsh-ctf-progress-grid span { color:var(--dsw-alias-label-secondary); }
.dsh-ctf-remote-note pre { margin:4px 0 0; padding:7px 8px; border-radius:6px; background:var(--dsw-alias-bg-base); white-space:pre-wrap; overflow-wrap:anywhere; font-size:11px; }
.dsh-ctf-remote-form { display:flex; flex-direction:column; gap:8px; }
@media (prefers-reduced-motion: no-preference) { .dsh-ctf-btn, .dsh-ctf-role, .dsh-ctf-challenge { transition: background .12s ease, border-color .12s ease; } }
.dsh-ctf-header-files { display:inline-flex; align-items:center; gap:4px; padding:3px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:6px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:11px; cursor:pointer; white-space:nowrap; -webkit-app-region:no-drag; }
.dsh-ctf-header-files:hover { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); }
.dsh-ctf-header-files[aria-pressed=true] { border-color:var(--dsw-alias-state-business-primary); color:var(--dsw-alias-state-business-primary); }
.dsh-ctf-filepanel { position:fixed; z-index:1500; -webkit-app-region:no-drag; top:52px; right:14px; bottom:14px; width:min(350px, calc(100vw - 40px)); display:flex; flex-direction:column; border:1px solid var(--dsw-alias-border-l2); border-radius:12px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-primary); box-shadow:var(--dsw-elevation-prominent, 0 18px 60px rgba(0,0,0,.28)); font-size:12px; overflow:hidden; }
.dsh-ctf-filepanel-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:10px 12px; border-bottom:1px solid var(--dsw-alias-border-l1); flex:0 0 auto; }
.dsh-ctf-filepanel-title { font-weight:650; font-size:13px; }
.dsh-ctf-filepanel-body { flex:1 1 auto; overflow:auto; padding:8px 10px 14px; }
.dsh-ctf-filepanel-section { margin:0 0 12px; padding:6px 8px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-filepanel-section.is-wp { border-left:3px solid var(--dsw-alias-state-success-primary); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 6%, var(--dsw-alias-bg-layer-1)); }
.dsh-ctf-filepanel-section.is-tree { border-left:3px solid var(--dsw-alias-state-business-primary); background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 6%, var(--dsw-alias-bg-layer-1)); }
.dsh-ctf-filepanel-section-title { font-size:10px; letter-spacing:.08em; font-weight:650; color:var(--dsw-alias-label-secondary); margin:4px 2px 6px; }
.dsh-ctf-filepanel-section-toggle { display:flex; align-items:center; gap:5px; width:100%; padding:4px 2px; margin:0 0 2px; border:0; border-radius:5px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; text-align:left; cursor:pointer; }
.dsh-ctf-filepanel-section-toggle:hover { background:color-mix(in srgb, var(--dsw-alias-label-primary) 6%, transparent); }
.dsh-ctf-filepanel-section-toggle .dsh-ctf-filepanel-section-title { margin:0; flex:1 1 auto; }
.dsh-ctf-filepanel-section-icon { display:inline-flex; align-items:center; justify-content:center; flex:0 0 auto; }
.dsh-ctf-filepanel-section.is-wp .dsh-ctf-filepanel-section-icon { color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-filepanel-section.is-tree .dsh-ctf-filepanel-section-icon { color:var(--dsw-alias-state-business-primary); }
.dsh-ctf-filepanel-section-count { flex:0 0 auto; padding:0 5px; border-radius:999px; background:var(--dsw-alias-bg-layer-1); font-size:9px; font-weight:600; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-filepanel-section.is-wp .dsh-ctf-filepanel-section-count { background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-filepanel-section-desc { margin:0 2px 6px; font-size:10px; line-height:1.5; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-wpgroup-badge { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; min-width:20px; height:16px; padding:0 4px; border-radius:4px; font-size:8.5px; font-weight:700; letter-spacing:.02em; background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent); color:var(--dsw-alias-state-success-primary); }
.dsh-ctf-ftree-icon { flex:0 0 auto; display:inline-flex; align-items:center; justify-content:center; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-ftree-icon.is-dir { color:var(--dsw-alias-state-business-primary); }
.dsh-ctf-wp-tree { display:flex; flex-direction:column; gap:2px; }
.dsh-ctf-wpgroup-head { width:100%; display:flex; align-items:center; gap:5px; padding:4px 5px; border:0; border-radius:6px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; font-weight:600; text-align:left; cursor:pointer; }
.dsh-ctf-wpgroup-head:hover { background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-wpgroup-title { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.dsh-ctf-wpgroup-body { padding-left:16px; display:flex; flex-direction:column; gap:1px; }
.dsh-ctf-wp-entry { display:flex; align-items:center; gap:5px; width:100%; padding:3px 6px; border:0; border-radius:5px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; text-align:left; cursor:pointer; }
.dsh-ctf-wp-entry:hover { background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-wp-entry-label { flex:1 1 auto; min-width:0; overflow-wrap:anywhere; }
.dsh-ctf-wp-entry-open { flex:0 0 auto; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-ftree { font-size:11px; }
.dsh-ctf-ftree-row { display:flex; align-items:center; gap:3px; min-height:22px; }
.dsh-ctf-head-actions { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
.dsh-ctf-vault { display:flex; flex-direction:column; gap:10px; }
.dsh-ctf-vault-list { display:flex; flex-direction:column; gap:8px; max-height:220px; overflow:auto; }
.dsh-ctf-vault-card { padding:8px 10px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:4px; }
.dsh-ctf-vault-main { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
.dsh-ctf-vault-actions { display:flex; flex-wrap:wrap; gap:6px; margin-top:4px; }
.dsh-ctf-vault-form { border-top:1px solid var(--dsw-alias-border-l1); padding-top:10px; }
.dsh-ctf-vault-form h4 { margin:0 0 4px; font-size:12px; }
.dsh-ctf-ftree-caret { cursor:pointer; padding:0; color:var(--dsw-alias-state-business-primary); }
.dsh-ctf-ftree-caret:hover { background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 22%, transparent); }
.dsh-ctf-ftree-caret.is-leaf { display:inline-flex; align-items:center; justify-content:center; width:18px; height:18px; flex:0 0 auto; cursor:default; }
.dsh-ctf-ftree-label { flex:1 1 auto; min-width:0; display:flex; align-items:center; gap:5px; padding:2px 4px; border:0; border-radius:4px; background:transparent; color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; text-align:left; cursor:pointer; }
.dsh-ctf-ftree-label:hover { background:var(--dsw-alias-bg-base); }
.dsh-ctf-ftree-name { overflow-wrap:anywhere; }
.dsh-ctf-ftree-name.is-wp { color:var(--dsw-alias-state-success-primary); font-weight:600; }
.dsh-ctf-ftree-status { flex:0 0 auto; padding:0 5px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); font-size:9px; white-space:nowrap; }
.dsh-ctf-ftree-status.is-solved { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); }
.dsh-ctf-ftree-status.is-candidate { color:var(--dsw-alias-state-warn-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 45%, transparent); }
.dsh-ctf-ftree-status.is-solving { color:var(--dsw-alias-state-business-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-business-primary) 45%, transparent); }
.dsh-ctf-ftree-status.is-waiting_remote { color:var(--dsw-alias-state-done-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-done-primary) 45%, transparent); }
.dsh-ctf-ftree-status.is-error { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); }
.dsh-ctf-ftree-wp { flex:0 0 auto; padding:0 5px; border-radius:999px; background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 16%, transparent); color:var(--dsw-alias-state-success-primary); font-size:9px; }
.dsh-ctf-ftree-truncated { color:var(--dsw-alias-label-secondary); font-size:10px; padding-top:2px; padding-bottom:2px; }
.dsh-ctf-icon-btn.is-warn { color:var(--dsw-alias-state-error-primary); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent); }
.dsh-ctf-batch-row { display:grid; grid-template-columns:1fr 1fr; gap:6px; }
.dsh-ctf-batch-btn { display:inline-flex; align-items:center; justify-content:center; gap:5px; height:26px; padding:0 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:11.5px; font-weight:550; cursor:pointer; white-space:nowrap; }
.dsh-ctf-batch-btn.is-start:hover:not(:disabled) { border-color:var(--dsw-alias-state-success-primary); color:var(--dsw-alias-state-success-primary); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.dsh-ctf-batch-btn.is-stop:hover:not(:disabled) { border-color:var(--dsw-alias-state-error-primary); color:var(--dsw-alias-state-error-primary); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.dsh-ctf-batch-btn:disabled { opacity:.42; cursor:not-allowed; }
.dsh-ctf-model-strip { width:100%; display:flex; align-items:center; justify-content:space-between; gap:6px; height:26px; padding:0 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); font:inherit; font-size:11px; cursor:pointer; }
.dsh-ctf-model-strip:hover { border-color:var(--dsw-alias-border-l2); background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-model-strip.is-error { border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 55%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-model-left { display:flex; align-items:center; gap:5px; min-width:0; flex:1 1 auto; }
.dsh-ctf-model-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10.5px; }
.dsh-ctf-model-badge { flex:0 0 auto; padding:1px 6px; border-radius:999px; font-size:10px; color:var(--dsw-alias-label-secondary); background:var(--dsw-alias-bg-base); white-space:nowrap; }
.dsh-ctf-model-badge.is-error { color:var(--dsw-alias-state-error-primary); font-weight:600; }
.dsh-ctf-seg-btn.is-err { color:var(--dsw-alias-state-error-primary); }
.dsh-ctf-tag.is-error { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.dsh-ctf-model-dialog { display:flex; flex-direction:column; gap:12px; }
.dsh-ctf-model-top { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; }
.dsh-ctf-model-alert { padding:10px 12px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); border-left:3px solid var(--dsw-alias-state-error-primary); border-radius:10px; background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 7%, var(--dsw-alias-bg-layer-1)); display:flex; flex-direction:column; gap:8px; }
.dsh-ctf-model-alert-head { display:flex; align-items:center; gap:6px; color:var(--dsw-alias-state-error-primary); font-size:12.5px; }
.dsh-ctf-model-err-list { display:flex; flex-direction:column; gap:4px; max-height:140px; overflow-y:auto; font-size:11.5px; }
.dsh-ctf-model-err-item { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:3px 7px; border-radius:6px; background:var(--dsw-alias-bg-base); }
.dsh-ctf-model-err-item > span { color:var(--dsw-alias-state-error-primary); font-size:11px; white-space:nowrap; }
.dsh-ctf-model-sel-row { display:flex; gap:6px; width:100%; }
.dsh-ctf-model-sel-main { flex:1 1 auto; min-width:0; padding:6px 8px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; }
.dsh-ctf-model-sel-eff { flex:0 0 132px; min-width:0; padding:6px 6px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-size:12px; }
.dsh-ctf-effort-box { display:flex; flex-direction:column; gap:6px; padding:8px 10px; margin-top:4px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-base); }
.dsh-ctf-effort-box.is-compact { padding:6px 8px; gap:5px; }
.dsh-ctf-effort-head { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.dsh-ctf-effort-label { font-size:11.5px; font-weight:600; color:var(--dsw-alias-label-primary); }
.dsh-ctf-effort-bar { display:flex; flex-wrap:wrap; gap:5px; }
.dsh-ctf-effort-btn { flex:1 1 0; min-width:48px; padding:4px 8px; border:1px solid var(--dsw-alias-border-l2); border-radius:7px; background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-secondary); font:inherit; font-size:11.5px; font-weight:550; cursor:pointer; white-space:nowrap; transition:all .12s ease; }
.dsh-ctf-effort-btn:hover:not(:disabled) { color:var(--dsw-alias-label-primary); border-color:var(--dsw-alias-brand-primary); }
.dsh-ctf-effort-btn.is-on { border-color:var(--dsw-alias-brand-primary); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-base)); color:var(--dsw-alias-brand-primary); font-weight:650; }
.dsh-ctf-effort-btn:disabled { opacity:.5; cursor:not-allowed; }
.dsh-ctf-effort-hint { font-size:11px; line-height:1.45; color:var(--dsw-alias-label-secondary); }
.dsh-ctf-eff-tag { flex:0 0 auto; padding:1px 6px; border-radius:999px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 35%, transparent); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); color:var(--dsw-alias-brand-primary); font-size:10px; font-weight:600; white-space:nowrap; }
.dsh-ctf-eff-pill { flex:0 0 auto; padding:0 5px; border-radius:999px; border:1px solid color-mix(in srgb, var(--dsw-alias-brand-primary) 38%, transparent); background:color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, transparent); color:var(--dsw-alias-brand-primary); font-size:9.5px; font-weight:600; white-space:nowrap; }
.dsh-ctf-effort-quickbar { display:flex; align-items:center; gap:3px; padding:2px 4px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; background:var(--dsw-alias-bg-layer-1); }
.dsh-ctf-effort-qlabel { flex:0 0 auto; padding:0 4px 0 3px; font-size:10px; font-weight:600; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.dsh-ctf-effort-qbtn { flex:1 1 0; min-width:0; height:21px; padding:0 4px; border:0; border-radius:5px; background:transparent; color:var(--dsw-alias-label-secondary); font:inherit; font-size:10px; font-weight:550; cursor:pointer; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.dsh-ctf-effort-qbtn:hover:not(:disabled) { color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-2); }
.dsh-ctf-effort-qbtn.is-on { background:var(--dsw-alias-bg-base); color:var(--dsw-alias-brand-primary); font-weight:650; box-shadow:0 1px 2px rgba(0,0,0,.08); }
.dsh-ctf-effort-qbtn:disabled { opacity:.45; cursor:not-allowed; }
.dsh-ctf-role-models { display:grid; grid-template-columns:1fr 1fr; gap:8px; }
.dsh-ctf-model-checks { display:flex; flex-wrap:wrap; gap:10px 16px; padding-top:4px; border-top:1px solid var(--dsw-alias-border-l1); }
.dsh-ctf-fb-list { display:flex; flex-direction:column; gap:5px; }
.dsh-ctf-fb-item { display:flex; align-items:center; gap:8px; padding:5px 8px; border:1px solid var(--dsw-alias-border-l1); border-radius:7px; background:var(--dsw-alias-bg-base); font-size:11.5px; }
.dsh-ctf-fb-rank { flex:0 0 18px; height:18px; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; font-size:10px; font-weight:700; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
.dsh-ctf-fb-label { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:11px; }
.dsh-ctf-fb-ops { display:flex; gap:4px; flex:0 0 auto; }
.dsh-ctf-fb-add { display:flex; gap:6px; align-items:center; }
.dsh-ctf-fb-add .dsh-ctf-model-sel-row { flex:1 1 auto; }
.dsh-ctf-model-box { padding:9px 11px; border:1px solid var(--dsw-alias-border-l1); border-radius:9px; background:var(--dsw-alias-bg-layer-1); display:flex; flex-direction:column; gap:7px; }
.dsh-ctf-version-warn { display:flex; align-items:center; gap:7px; padding:8px 11px; border-radius:8px; border:1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 12%, var(--dsw-alias-bg-layer-1)); color:var(--dsw-alias-state-warn-primary); font-size:12px; font-weight:550; }
.dsh-ctf-probe-row { display:flex; align-items:center; gap:6px; width:100%; flex-wrap:nowrap; }
.dsh-ctf-probe-row .dsh-ctf-model-sel-row { flex:1 1 auto; min-width:0; }
.dsh-ctf-probe-pill { flex:0 0 auto; padding:2px 7px; border-radius:999px; font-size:10.5px; font-weight:600; white-space:nowrap; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); }
.dsh-ctf-probe-pill.is-ok { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 10%, transparent); }
.dsh-ctf-probe-pill.is-bad { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent); }
.dsh-ctf-dist-row, .dsh-ctf-health-row { display:flex; align-items:center; flex-wrap:wrap; gap:5px; }
.dsh-ctf-dist-pill { padding:2px 8px; border-radius:999px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); font:inherit; font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:10.5px; cursor:pointer; }
.dsh-ctf-dist-pill:hover, .dsh-ctf-dist-pill.is-on { border-color:var(--dsw-alias-state-business-primary); color:var(--dsw-alias-state-business-primary); background:color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, transparent); }
.dsh-ctf-migrate-bar { display:flex; align-items:center; gap:6px; padding-top:6px; border-top:1px solid var(--dsw-alias-border-l1); flex-wrap:wrap; }
.dsh-ctf-migrate-bar .dsh-ctf-model-sel-row { flex:1 1 220px; min-width:180px; }
.dsh-ctf-health-chip { padding:2px 7px; border-radius:999px; font-size:10.5px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-secondary); white-space:nowrap; }
.dsh-ctf-health-chip.is-ok { color:var(--dsw-alias-state-success-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-success-primary) 45%, transparent); }
.dsh-ctf-health-chip.is-cooldown, .dsh-ctf-health-chip.is-error { color:var(--dsw-alias-state-error-primary); border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); background:color-mix(in srgb, var(--dsw-alias-state-error-primary) 8%, transparent); }
.dsh-ctf-sess-table { display:flex; flex-direction:column; gap:3px; max-height:190px; overflow-y:auto; padding-right:2px; }
.dsh-ctf-sess-row { display:flex; align-items:center; gap:7px; padding:4px 7px; border-radius:6px; background:var(--dsw-alias-bg-base); border:1px solid var(--dsw-alias-border-l1); font-size:11px; }
.dsh-ctf-sess-row.is-err { border-color:color-mix(in srgb, var(--dsw-alias-state-error-primary) 45%, transparent); }
.dsh-ctf-sess-title { flex:1 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight:550; }
.dsh-ctf-sess-model { flex:0 1 190px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:10px; color:var(--dsw-alias-label-secondary); }
`

    return {
      inject: ['slots', 'uiWorkspace', 'layout'],
      apply(ctx) {
        runtimeCtx = ctx
        ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
          name: 'sidebar.footer.action',
          id: 'ctf-mode',
          order: 20,
          label: () => 'CTF 模式',
        }, FooterAction))
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'ctf-files',
          order: 30,
          label: () => 'CTF 目录',
        }, HeaderFilesButton))
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'ctf-overlay',
          order: 0,
          label: () => 'CTF',
        }, Overlay))
        ctx.slots.inject('sidebar', () => {
          installCtfSidebar()
          return () => uninstallCtfSidebar()
        })

        ctx.effect(() => {
          sseDisposed = false
          connectEventStream()
          // Event-driven sync: when SSE is healthy, only send a 38-byte ?rev= heartbeat every 15s!
          const timer = window.setInterval(() => {
            if (document.hidden || (!store.active && !store.snapshot?.initialized)) return
            void refreshState()
          }, 15000)
          const onVis = () => {
            if (!document.hidden && (store.active || store.snapshot?.initialized)) {
              if (!sseConnected) connectEventStream()
              void refreshState()
            }
          }
          document.addEventListener('visibilitychange', onVis)
          return () => {
            sseDisposed = true
            disconnectEventStream()
            window.clearInterval(timer)
            document.removeEventListener('visibilitychange', onVis)
            if (rootRetryTimer) window.clearTimeout(rootRetryTimer)
            uninstallCtfSidebar()
          }
        }, 'dsh-ctf: event-driven SSE and low-frequency rev heartbeat')

        ctx.effect(() => {
          const onKeyDown = (event) => {
            if (event.key !== 'Escape' || event.metaKey || event.ctrlKey || event.altKey) return
            if (store.dialog) {
              event.preventDefault()
              event.stopPropagation()
              closeDialog()
              return
            }
            if (!store.active) return
            const target = event.target
            const tag = target && target.tagName ? String(target.tagName) : ''
            if (target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return
            if (document.querySelector('[role="dialog"][aria-modal="true"]')) return
            if (store.filePanel) {
              event.preventDefault()
              event.stopPropagation()
              toggleFilePanel(false)
              return
            }
            event.preventDefault()
            event.stopPropagation()
            exitMode()
          }
          window.addEventListener('keydown', onKeyDown, true)
          return () => window.removeEventListener('keydown', onKeyDown, true)
        }, 'dsh-ctf: escape exits CTF mode')

        ctx.effect(() => {
          const unlock = () => unlockSolvedAudio()
          window.addEventListener('pointerdown', unlock)
          window.addEventListener('keydown', unlock)
          return () => {
            window.removeEventListener('pointerdown', unlock)
            window.removeEventListener('keydown', unlock)
          }
        }, 'dsh-ctf: unlock solved sound')

        ctx.effect(() => {
          void refreshState().then((data) => {
            if (store.active && data && !data.initialized && !store.dialog) openDialog({ type: 'init' })
          })
          return () => {}
        }, 'dsh-ctf: initial state')

        if (store.active) {
          installCtfSidebar()
          rootRetryTimer = window.setTimeout(() => installCtfSidebar(), 450)
        }
      },
    }
  },
})
