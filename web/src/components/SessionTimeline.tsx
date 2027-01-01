import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  Check, ChevronDown, ChevronRight, CircleAlert, Copy, FilePenLine, GripVertical, Info, Terminal,
} from 'lucide-react'
import { formatDuration, formatTime, formatToolArgs, toolLabel, toolSummary } from '../format'
import type { TimelineEntry, TimelineTool } from '../types'
import { AgentMark } from './status'
import { Markdown, CopyButton } from './Markdown'
import { Spinner } from './ui'

function LongBlock({ children, className = '' }: { children: ReactNode; className?: string }) {
  const [expanded, setExpanded] = useState(false)
  const [canExpand, setCanExpand] = useState(false)
  const contentRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    const measure = () => {
      if (expanded) return
      setCanExpand(element.scrollHeight > element.clientHeight + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const timer = window.setTimeout(measure, 80)
    return () => {
      observer.disconnect()
      window.clearTimeout(timer)
    }
  }, [children, expanded])
  return (
    <div className={`long-block ${className}`}>
      <div ref={contentRef} className={`long-content ${expanded ? 'expanded' : canExpand ? 'collapsed truncated' : 'collapsed'}`}>{children}</div>
      {canExpand || expanded ? (
        !expanded
          ? <button type="button" className="long-expand" onClick={() => setExpanded(true)}>展开全文 <ChevronDown size={13} /></button>
          : <button type="button" className="long-collapse" onClick={() => setExpanded(false)}>收起 <ChevronRight size={13} /></button>
      ) : null}
    </div>
  )
}

export function ToolCallCard({ tool }: { tool: TimelineTool }) {
  const [open, setOpen] = useState(false)
  const argumentsText = formatToolArgs(tool.arguments)
  const duration = tool.durationMs !== undefined
    ? formatDuration(tool.durationMs)
    : tool.status === 'running' ? '进行中' : ''
  return (
    <div className={`tool-card tool-${tool.status}`}>
      <button type="button" className="tool-head" aria-expanded={open} onClick={() => setOpen(value => !value)}>
        <span className="tool-state">
          {tool.status === 'running' ? <Spinner size={14} /> : tool.status === 'error' ? <CircleAlert size={15} /> : <Check size={15} />}
        </span>
        <span className="tool-name">{toolLabel(tool.name)}</span>
        <span className="tool-summary">{toolSummary(tool)}</span>
        <span className="tool-time">{duration}</span>
        <span className="tool-chevron">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
      </button>
      {open ? (
        <div className="tool-detail">
          <div className="tool-detail-block">
            <div className="tool-detail-head">
              <span><GripVertical size={13} /> 参数</span>
              <CopyButton text={argumentsText} label="复制参数" />
            </div>
            <pre className="tool-args">{argumentsText || '{}'}</pre>
          </div>
          {tool.result !== undefined ? (
            <div className="tool-detail-block">
              <div className="tool-detail-head">
                <span>{tool.status === 'error' ? <><CircleAlert size={13} /> 执行错误</> : <><Terminal size={13} /> 执行结果</>}</span>
                <CopyButton text={tool.result || ''} label="复制结果" />
              </div>
              <pre className={`tool-result ${tool.status === 'error' ? 'error' : ''}`}>{tool.result || '(empty)'}</pre>
            </div>
          ) : (
            <div className="tool-running-note"><Spinner size={13} /> 等待执行结果…</div>
          )}
          {tool.fileChanges?.length ? (
            <div className="tool-detail-block">
              <div className="tool-detail-head"><span><FilePenLine size={13} /> 文件变更</span></div>
              {tool.fileChanges.map(change => (
                <div className="file-change" key={change.path + change.action}>
                  <span className="change-action">{change.action === 'write' ? '写入' : change.action}</span>
                  <code>{change.path}</code>
                </div>
              ))}
            </div>
          ) : null}
          <div className="tool-detail-meta">
            <span>工具 ID：{tool.id}</span>
            {tool.step ? <span>步骤 {tool.step}</span> : null}
            {tool.at ? <span>{formatTime(tool.at)}</span> : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}

function reasonText(reason: any): { text: string; tone: 'ok' | 'error' | 'muted' } {
  if (!reason) return { text: '本轮结束', tone: 'muted' }
  if (reason.kind === 'completed') return { text: reason.note === 'max_steps' ? '达到单轮最大步骤数，本轮结束' : reason.note === 'truncated' ? '输出达到长度上限，本轮结束' : '本轮完成', tone: 'ok' }
  if (reason.kind === 'paused') return { text: reason.note || '已暂停', tone: 'error' }
  if (reason.kind === 'aborted') return { text: '本轮已中止', tone: 'muted' }
  if (reason.kind === 'error') return { text: `模型错误：${reason.error?.message || reason.error?.shortMessage || '未知错误'}`, tone: 'error' }
  return { text: String(reason.kind || '本轮结束'), tone: 'muted' }
}

export function SessionTimeline({ entries, streaming, running }: { entries: TimelineEntry[]; streaming: string; running: boolean }) {
  // Mark the last assistant reply before a completed turn as the final output of that turn.
  let finalIndex = -1
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    if (entry.kind === 'turn-end' && entry.reason?.kind === 'completed') {
      for (let back = index - 1; back >= 0; back -= 1) {
        if (entries[back].kind === 'assistant') { finalIndex = back; break }
        if (entries[back].kind === 'user') break
      }
      break
    }
    if (entry.kind === 'user') break
  }

  if (!entries.length && !streaming) {
    return (
      <div className="timeline-empty">
        <div className="timeline-empty-mark"><AgentMark size={22} /></div>
        <strong>{running ? 'Agent 已开始工作' : '等待开始'}</strong>
        <p>{running ? '模型正在生成第一步，工作记录会实时出现在这里。' : '开始任务或发送一条消息后，对话会显示在这里。命令和输出可以在「执行记录」中查看。'}</p>
      </div>
    )
  }

  return (
    <div className="timeline">
      {entries.map((entry, index) => {
        if (entry.kind === 'user') {
          return (
            <div className="timeline-user" key={`u-${entry.seq}-${entry.id}`}>
              <div className="user-message">
                <div className="message-meta"><span>你</span>{entry.at ? <time>{formatTime(entry.at)}</time> : null}</div>
                <LongBlock className="user-text">
                  <div className="user-text-inner">{entry.text}</div>
                </LongBlock>
              </div>
            </div>
          )
        }
        if (entry.kind === 'assistant') {
          if (!entry.text.trim()) return null
          return (
            <div className={`timeline-assistant ${index === finalIndex ? 'is-final' : ''}`} key={`a-${entry.seq}-${entry.id}`}>
              <div className="message-avatar"><AgentMark size={15} /></div>
              <div className="assistant-message">
                <div className="message-meta">
                  <span className="assistant-brand-name">CUST <small>CTF</small></span>
                  {index === finalIndex ? <span className="final-badge">最终输出</span> : null}
                  {entry.at ? <time>{formatTime(entry.at)}</time> : null}
                </div>
                <LongBlock className="message-long">
                  <Markdown content={entry.text} />
                </LongBlock>
                {entry.text ? <div className="message-actions"><CopyButton text={entry.text} label="复制消息" /></div> : null}
              </div>
            </div>
          )
        }
        if (entry.kind === 'tool') return null
        if (entry.reason?.kind === 'completed' && !entry.reason.note) return null
        const reason = reasonText(entry.reason)
        return (
          <div className={`turn-divider turn-${reason.tone}`} key={`e-${entry.seq}`}>
            <span className="turn-line" />
            <span className="turn-label">{reason.tone === 'error' ? <CircleAlert size={13} /> : reason.tone === 'ok' ? <Check size={12} /> : <Info size={12} />}{reason.text}</span>
            {entry.at ? <span className="turn-time">{formatTime(entry.at)}</span> : null}
            <span className="turn-line" />
          </div>
        )
      })}
      {streaming ? (
        <div className="timeline-assistant streaming">
          <div className="message-avatar"><AgentMark size={15} /></div>
          <div className="assistant-message">
            <div className="message-meta"><span className="assistant-brand-name">CUST <small>CTF</small></span><span className="streaming-label"><Spinner size={12} /> 正在回复</span></div>
            <Markdown content={streaming} />
            <span className="stream-cursor" />
          </div>
        </div>
      ) : running && !entries.some(entry => entry.kind === 'turn-end' && entries[entries.length - 1]?.kind === 'assistant') ? (
        <div className="agent-thinking"><Spinner size={14} /><span>模型正在处理下一步…</span></div>
      ) : null}
    </div>
  )
}
