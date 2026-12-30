import { useEffect, useMemo, useRef, useState } from 'react'
import hljs from 'highlight.js/lib/common'
import {
  ChevronDown, ChevronRight, CircleAlert, File, FileCode2, FileImage, FileText, Folder, FolderOpen, RefreshCw,
} from 'lucide-react'
import { api, errorMessage } from '../api'
import { formatBytes } from '../format'
import { openChallengeDirectory } from '../desktop'
import type { FileNode, FilePreview, FileTreeResponse } from '../types'
import { Alert, Button, EmptyState, IconButton, Spinner } from './ui'
import { Markdown, CopyButton } from './Markdown'
import { useApp } from '../store/AppStore'

function countNodes(nodes: FileNode[]): number {
  return nodes.reduce((total, node) => total + 1 + (node.children ? countNodes(node.children) : 0), 0)
}

function initialExpanded(nodes: FileNode[], depth = 0, set = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.type !== 'dir') continue
    if (depth <= 1) set.add(node.path)
    if (depth <= 1 && node.children) initialExpanded(node.children, depth + 1, set)
  }
  return set
}

function nodeIcon(node: FileNode, open: boolean) {
  if (node.type === 'dir') return open ? <FolderOpen size={15} /> : <Folder size={15} />
  if (node.kind === 'image') return <FileImage size={14} />
  if (['.py', '.js', '.ts', '.tsx', '.jsx', '.c', '.cpp', '.go', '.rs', '.java', '.sh', '.ps1', '.php'].includes(node.extension || '')) return <FileCode2 size={14} />
  if (['.md', '.txt', '.log', '.json', '.yml', '.yaml'].includes(node.extension || '')) return <FileText size={14} />
  return <File size={14} />
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function highlightCode(code: string, language: string): string {
  try {
    if (language && language !== 'text' && hljs.getLanguage(language)) {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value
    }
    return hljs.highlightAuto(code).value
  } catch {
    return escapeHtml(code)
  }
}

function TreeNodes({ nodes, depth, expanded, onToggle, selected, onSelect }: {
  nodes: FileNode[]; depth: number; expanded: Set<string>; onToggle: (path: string) => void
  selected: string | null; onSelect: (node: FileNode) => void
}) {
  return (
    <>
      {nodes.map(node => {
        const isOpen = expanded.has(node.path)
        if (node.type === 'dir') {
          return (
            <div key={node.path}>
              <button
                type="button"
                className="tree-row tree-dir"
                style={{ paddingLeft: 10 + depth * 15 }}
                onClick={() => onToggle(node.path)}
                title={node.path}
              >
                <span className="tree-chevron">{isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</span>
                <span className="tree-icon">{nodeIcon(node, isOpen)}</span>
                <span className="tree-label">{node.name}</span>
                {node.children?.length ? <span className="tree-count">{node.children.length}</span> : null}
              </button>
              {isOpen && node.children ? (
                <TreeNodes nodes={node.children} depth={depth + 1} expanded={expanded} onToggle={onToggle} selected={selected} onSelect={onSelect} />
              ) : null}
            </div>
          )
        }
        return (
          <button
            type="button"
            key={node.path}
            className={`tree-row tree-file ${selected === node.path ? 'selected' : ''}`}
            style={{ paddingLeft: 10 + depth * 15 + 15 }}
            onClick={() => onSelect(node)}
            title={node.path}
          >
            <span className="tree-icon">{nodeIcon(node, false)}</span>
            <span className="tree-label">{node.name}</span>
            <span className="tree-size">{formatBytes(node.size)}</span>
          </button>
        )
      })}
    </>
  )
}

export function FilePanel({ challengeId, refreshKey }: { challengeId: string; refreshKey: number }) {
  const { notify } = useApp()
  const [tree, setTree] = useState<FileTreeResponse | null>(null)
  const [treeError, setTreeError] = useState('')
  const [treeLoading, setTreeLoading] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const initializedRef = useRef(false)
  const [selectedPath, setSelectedPath] = useState<string | null>(null)
  const [preview, setPreview] = useState<FilePreview | null>(null)
  const [previewError, setPreviewError] = useState('')
  const [previewLoading, setPreviewLoading] = useState(false)
  const [html, setHtml] = useState('')
  const previewRequest = useRef(0)

  async function loadTree(silent = false) {
    if (!silent) setTreeLoading(true)
    setTreeError('')
    try {
      const result = await api.files(challengeId)
      setTree(result)
      if (!initializedRef.current) {
        initializedRef.current = true
        setExpanded(initialExpanded(result.nodes))
      }
      if (selectedPath) void loadPreview(selectedPath, true)
    } catch (error) {
      setTreeError(errorMessage(error))
    } finally {
      setTreeLoading(false)
    }
  }

  async function loadPreview(filePath: string, silent = false) {
    const request = ++previewRequest.current
    setSelectedPath(filePath)
    if (!silent) { setPreview(null); setPreviewError('') }
    setPreviewLoading(true)
    try {
      const result = await api.file(challengeId, filePath)
      if (request !== previewRequest.current) return
      setPreview(result)
      setPreviewError('')
      if (result.type === 'text' && result.language !== 'markdown') {
        setHtml(highlightCode(result.content, result.language))
      } else {
        setHtml('')
      }
    } catch (error) {
      if (request !== previewRequest.current) return
      setPreview(null)
      setPreviewError(errorMessage(error))
    } finally {
      if (request === previewRequest.current) setPreviewLoading(false)
    }
  }

  useEffect(() => {
    setTree(null)
    setPreview(null)
    setSelectedPath(null)
    setTreeError('')
    setPreviewError('')
    initializedRef.current = false
    void loadTree()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [challengeId])

  useEffect(() => {
    if (refreshKey === 0) return
    void loadTree(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey])

  function toggle(path: string) {
    setExpanded(previous => {
      const next = new Set(previous)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  async function openFolder() {
    try { await openChallengeDirectory(challengeId) } catch (error) { notify('error', errorMessage(error)) }
  }

  const total = tree ? countNodes(tree.nodes) : 0

  return (
    <div className="file-panel">
      <div className="files-toolbar">
        <div className="files-root"><FolderOpen size={14} /><span title={tree?.root}>{tree?.title || '题目工作目录'}</span><span className="files-count">{total} 项</span></div>
        <div className="files-actions">
          <IconButton label="刷新文件列表" size="sm" onClick={() => { void loadTree() }}><RefreshCw size={14} className={treeLoading ? 'spin' : ''} /></IconButton>
          <IconButton label="打开本地目录" size="sm" onClick={() => { void openFolder() }}><FolderOpen size={14} /></IconButton>
        </div>
      </div>

      {treeError ? <Alert kind="error" action={<Button size="sm" variant="secondary" onClick={() => { void loadTree() }}>重试</Button>}>{treeError}</Alert> : null}
      {treeLoading && !tree ? <div className="panel-loading"><Spinner size={16} /> 正在读取文件列表…</div> : null}
      {tree && tree.nodes.length === 0 ? (
        <EmptyState compact icon={<Folder size={22} />} title="题目目录还没有文件" description="Agent 写入的文件和你的附件会出现在这里。" />
      ) : null}
      {tree && tree.nodes.length > 0 ? (
        <>
          <div className="file-tree" role="tree" aria-label="题目文件树">
            <TreeNodes
              nodes={tree.nodes}
              depth={0}
              expanded={expanded}
              onToggle={toggle}
              selected={selectedPath}
              onSelect={node => { void loadPreview(node.path) }}
            />
          </div>
          {tree.truncated ? <div className="files-truncated">文件数量过多，只展示了前 2500 项；可以使用「打开本地目录」查看全部。</div> : null}
          <div className="file-preview">
            {!selectedPath ? (
              <div className="preview-placeholder"><FileText size={20} /><span>选择左侧文件以预览文本、Markdown、图片或代码</span></div>
            ) : previewLoading && !preview ? (
              <div className="preview-placeholder"><Spinner size={16} /><span>正在读取文件…</span></div>
            ) : previewError ? (
              <div className="preview-error">
                <CircleAlert size={20} />
                <strong>无法预览文件</strong>
                <p>{previewError}</p>
                <Button size="sm" variant="secondary" onClick={() => { if (selectedPath) void loadPreview(selectedPath) }}>重试</Button>
              </div>
            ) : preview?.ok ? (
              <div className="preview-content">
                <div className="preview-head">
                  <div className="preview-name"><FileText size={14} /><strong>{preview.name}</strong><span>{formatBytes(preview.size)}</span></div>
                  <CopyButton text={preview.type === 'text' ? preview.content : preview.path} label="复制" />
                </div>
                {preview.type === 'text' ? (
                  <>
                    {preview.truncated ? <Alert kind="info">文件较大，只显示了前 800 KB。</Alert> : null}
                    <div className="preview-scroll">
                      {preview.language === 'markdown'
                        ? <Markdown content={preview.content} />
                        : <pre className="code-preview"><code className="hljs" dangerouslySetInnerHTML={{ __html: html || escapeHtml(preview.content) }} /></pre>}
                    </div>
                  </>
                ) : preview.type === 'image' ? (
                  <div className="preview-scroll image-preview-wrap">
                    <img src={`data:${preview.mime};base64,${preview.dataBase64}`} alt={preview.name} />
                  </div>
                ) : (
                  <div className="preview-placeholder"><File size={22} /><span>{preview.reason}</span></div>
                )}
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  )
}
