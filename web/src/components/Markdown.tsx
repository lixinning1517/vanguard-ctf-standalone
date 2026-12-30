import { isValidElement, useMemo, useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { Check, Copy } from 'lucide-react'

function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (isValidElement<any>(node)) return nodeText(node.props?.children)
  return ''
}

export function CopyButton({ text, label = '复制', className = '' }: { text: string; label?: string; className?: string }) {
  const [copied, setCopied] = useState(false)
  async function copy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text)
      } else {
        const textarea = document.createElement('textarea')
        textarea.value = text
        textarea.style.position = 'fixed'
        textarea.style.opacity = '0'
        document.body.appendChild(textarea)
        textarea.select()
        document.execCommand('copy')
        textarea.remove()
      }
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch { /* clipboard unavailable */ }
  }
  return (
    <button type="button" className={`copy-btn ${className}`} onClick={copy} title={label}>
      {copied ? <Check size={13} /> : <Copy size={13} />}
      <span>{copied ? '已复制' : label}</span>
    </button>
  )
}

export function Markdown({ content, className = '' }: { content: string; className?: string }) {
  const components = useMemo(() => ({
    pre({ children }: { children?: ReactNode }) {
      let language = ''
      if (isValidElement<any>(children)) {
        const match = /language-([\w-]+)/.exec(children.props?.className || '')
        if (match) language = match[1]
      }
      return (
        <div className="code-block">
          <div className="code-block-head">
            <span>{language || 'code'}</span>
            <CopyButton text={nodeText(children)} />
          </div>
          <pre>{children}</pre>
        </div>
      )
    },
    a({ href, children }: { href?: string; children?: ReactNode }) {
      return <a href={href} target="_blank" rel="noreferrer noopener">{children}</a>
    },
    table({ children }: { children?: ReactNode }) {
      return <div className="table-scroll"><table>{children}</table></div>
    },
  }), [])
  return (
    <div className={`markdown ${className}`}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={components as any}>
        {content || ''}
      </ReactMarkdown>
    </div>
  )
}
