import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { Check, Download, ExternalLink, Eye, FileText, FileX, Globe, LoaderCircle, X } from 'lucide-react'
import { transport } from '../../api/client'
import { fileAction, workspaceFileKey, type TransferProgress } from '../../lib/fileTransfer'
import { workspaceFilePath } from '../../lib/localPaths'
import { useChatStore } from '../../store/chat'
import { workspaceFileContext, workspaceScope } from '../../store/chat/workspace'
import { downloadWebFile, FileChanged, resumePoint } from '../../lib/rangeTransfer'
import { FilePreview } from './FilePreview'
import { pushToast } from '../../store/toast'

const linkClass = 'text-gn-link underline decoration-gn-link/40 underline-offset-2 hover:decoration-gn-link'

function webUrl(href: string) {
  if (!/^(?:https?:)?\/\//i.test(href)) return
  try {
    return new URL(href, window.location.href)
  } catch {
    return
  }
}

function FileHint({ href }: { href: string }) {
  const context = useChatStore(useShallow(workspaceFileContext))
  const path = context && workspaceFilePath(href, context.cwd, context.homeDir)
  const action = path && fileAction(path)
  const hints = {
    unavailable: { icon: FileX, label: '当前会话无法访问' },
    download: { icon: Download, label: '仅下载' },
    preview: { icon: Eye, label: '可预览和下载' },
    unknown: { icon: FileText, label: '可尝试预览和下载' },
  }
  const { icon: Icon, label } = hints[action || 'unavailable']
  return <span title={label}><Icon size={14} aria-label={label} className="ml-1 inline-block align-[-0.1em] opacity-75" /></span>
}

export function AssistantLink({ href, children }: { href?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  if (!href) return children
  if (/^(?:#|mailto:)/i.test(href)) return <a href={href} className={linkClass}>{children}</a>
  const url = webUrl(href)
  return (
    <>
      <a
        href={url?.href ?? '#'}
        title={url?.href ?? href}
        aria-haspopup="dialog"
        className={linkClass}
        rel="noreferrer"
        onClickCapture={event => {
          if (event.target instanceof Element && event.target.closest('button')) return
          event.preventDefault()
          event.stopPropagation()
          setOpen(true)
        }}
      >
        {children}
        {!url && <FileHint href={href} />}
      </a>
      {open && <LinkDialog key={href} href={href} url={url} onClose={close} />}
    </>
  )
}

function saveFile(blob: Blob, filename: string) {
  const anchor = document.createElement('a')
  const url = URL.createObjectURL(blob)
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

function fileName(url: URL) {
  const name = url.pathname.split('/').pop() || url.hostname
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
}

function showDialog(dialog: HTMLDialogElement) {
  dialog.showModal()
  return () => dialog.close()
}

function amount(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  if (bytes < 1048576) return Math.ceil(bytes / 1024) + ' KiB'
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MiB'
  return (bytes / 1073741824).toFixed(2) + ' GiB'
}

function TransferStatus({ progress }: { progress?: TransferProgress }) {
  if (!progress) return '正在连接…'
  const { received, total, percent } = progress
  const detail = total ? amount(received) + ' / ' + amount(total) : '已接收 ' + amount(received)
  return <span className="tabular-nums">{detail}{percent != null && ' · ' + percent + '%'}</span>
}

function LinkDialog({ href, url, onClose }: { href: string; url?: URL; onClose: () => void }) {
  const [scope] = useState(() => workspaceScope(useChatStore.getState()))
  const [file, setFile] = useState<Blob>()
  const [preview, setPreview] = useState(false)
  const [transfer, setTransfer] = useState<'preview' | 'download' | 'paused' | 'sent'>()
  const [progress, setProgress] = useState<TransferProgress>()
  const [frameLoading, setFrameLoading] = useState(false)
  const busy = transfer === 'preview' || transfer === 'download'
  const [error, setError] = useState('')
  const pending = useRef<AbortController | null>(null)
  const external = !!url
  const context = useChatStore(useShallow(workspaceFileContext))
  const path = !url && context ? workspaceFilePath(href, context.cwd, context.homeDir) : undefined
  const name = url ? fileName(url) : path?.split('/').pop() || '文件'
  const unavailable = !url && !path
  const action = path ? fileAction(path) : 'unknown'
  const downloadOnly = file ? file.type === 'application/octet-stream' : action === 'download'

  const key = url?.href ?? (context && path ? workspaceFileKey({ ...context, path }) : undefined)
  const paused = transfer === 'paused'

  useEffect(() => {
    if (!key) return
    let active = true
    void resumePoint(key).then(point => {
      if (active && point && !pending.current) {
        setProgress(point)
        setTransfer('paused')
      }
    })
    return () => { active = false }
  }, [key])

  useEffect(() => {
    const unsubscribe = useChatStore.subscribe((next, previous) => {
      const lostAccess = !external && workspaceFileContext(previous) && !workspaceFileContext(next)
      if (scope !== workspaceScope(next) || lostAccess) {
        pending.current?.abort()
        onClose()
      }
    })
    return () => {
      unsubscribe()
      pending.current?.abort()
    }
  }, [scope, external, onClose])

  async function load(operation: 'preview' | 'download') {
    if (busy || unavailable || scope !== workspaceScope(useChatStore.getState())) return
    setError('')
    if (!paused) setProgress(undefined)
    if (url && operation === 'preview') {
      setFrameLoading(true)
      setPreview(true)
      return
    }
    const controller = new AbortController()
    pending.current = controller
    const { signal } = controller
    setTransfer(operation)
    const report = (value: TransferProgress) => {
      if (!signal.aborted) setProgress(value)
    }
    try {
      let blob: Blob
      if (url) {
        blob = await downloadWebFile(url, signal, report)
      } else {
        if (!path || !context) return
        const { hostId, sessionId, cwd } = context
        const result = file ?? await transport.workspaceFile({ hostId, sessionId, cwd, path }, signal, report)
        if (signal.aborted || scope !== workspaceScope(useChatStore.getState())) return
        if (operation === 'preview') {
          setFile(result)
          setTransfer(undefined)
          setPreview(true)
          return
        }
        blob = result.slice(0, result.size, 'application/octet-stream')
      }
      if (signal.aborted) return
      saveFile(blob, name)
      if (preview) {
        setTransfer('sent')
      } else {
        pushToast('已发起下载 · ' + name)
        onClose()
      }
    } catch (error) {
      if (pending.current !== controller || scope !== workspaceScope(useChatStore.getState())) return
      const point = key ? await resumePoint(key) : undefined
      if (pending.current !== controller) return
      setProgress(point)
      setTransfer(point || signal.aborted ? 'paused' : undefined)
      if (signal.aborted) return
      if (error instanceof FileChanged) {
        setError('源文件已变化，请重新加载或下载。')
      } else if (!point) {
        const failure = operation === 'download' ? '下载失败' : '加载失败'
        setError(url ? '下载失败，请在新标签页打开后另存。' : failure + '，请检查连接和文件路径后重试。')
      } else {
        setError('传输中断，已保留进度。')
      }
    }
  }

  function pause() {
    pending.current?.abort()
    setTransfer('paused')
  }

  const destination = url?.href ?? (path && context ? context.cwd + '/' + path : href)
  const question = downloadOnly ? '下载文件？' : '在当前页面加载' + (url ? '网页' : '文件') + '？'
  const title = preview ? url?.hostname || name : question
  const Icon = url ? Globe : FileText
  const StatusIcon = downloadOnly || transfer === 'download' ? Download : Eye

  function status() {
    if (paused) return <>{!error && '已暂停'}{progress && <TransferStatus progress={progress} />}</>
    if (busy) return <TransferStatus progress={progress} />
    if (transfer === 'sent') return <><Check size={15} aria-hidden />已发起下载</>
    if (frameLoading) return <><LoaderCircle size={14} className="animate-spin" aria-hidden />加载中…</>
    if (url) return preview ? '外部网页' : '外部网页 · 预览和下载取决于网站权限'
    if (downloadOnly) return '仅下载'
    if (preview) return <><Check size={15} aria-hidden />已加载</>
    return action === 'preview' ? '可预览和下载' : '可尝试预览和下载'
  }
  return createPortal(
    <dialog
      ref={showDialog}
      className="gn-modal-panel gn-link-dialog m-auto font-ui text-[14px] text-gn-fg"
      data-preview={preview}
      aria-label={title}
      onCancel={onClose}
      onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) onClose()
      }}
      onKeyDown={event => event.stopPropagation()}
    >
      <header className="gn-modal-header">
        <Icon size={18} className="shrink-0 text-gn-muted" aria-hidden />
        <strong className="min-w-0 flex-1 truncate">{title}</strong>
        <button type="button" aria-label="关闭" className="p-1 hover:bg-gn-bg-hover" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="min-h-0 overflow-auto">
        {!preview && (
          <div className="space-y-2 px-5 py-4">
            <p className="leading-relaxed text-gn-fg2 [overflow-wrap:anywhere]">{destination}</p>
            {!unavailable && (!error || paused) && (
              <span role="status" className="flex items-center gap-1.5 text-[13px] text-gn-muted">
                <StatusIcon size={14} aria-hidden />
                {status()}
              </span>
            )}
            {(busy || paused) && progress?.percent != null && (
              <progress className="block h-1 w-full" aria-label="文件传输进度" max={100} value={progress.percent} />
            )}
          </div>
        )}
        {preview && url && (
          <iframe title={url.hostname} src={url.href} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-[62dvh] w-full bg-white" onLoad={() => setFrameLoading(false)} />
        )}
        {file && <FilePreview file={file} name={name} />}
      </div>
      {(unavailable || error) && <p role="alert" className="shrink-0 px-5 pb-4 text-gn-red">{error || '当前会话无法访问此文件。'}</p>}
      <footer className="gn-modal-footer flex flex-wrap items-center justify-end gap-2">
        {preview && (!error || paused) && (
          <span role="status" className="mr-auto inline-flex items-center gap-1.5 text-[13px] text-gn-muted">
            {status()}
          </span>
        )}
        {url && (preview || error) && (
          <a className="mr-auto inline-flex items-center gap-1 text-gn-link" href={url.href} target="_blank" rel="noreferrer">
            新标签页打开<ExternalLink size={14} aria-hidden />
          </a>
        )}
        {busy && <button type="button" className="mr-auto rounded px-2 hover:bg-gn-bg-hover" onClick={pause}>暂停</button>}
        {!busy && !preview && <button type="button" className="mr-auto rounded px-2 hover:bg-gn-bg-hover" onClick={onClose}>{paused ? '关闭' : '取消'}</button>}
        {!unavailable && <button type="button" disabled={busy} aria-live="polite" className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-gn-prompt-border px-3 tabular-nums hover:bg-gn-bg-hover" onClick={() => void load('download')}>
          {transfer === 'download'
            ? <><LoaderCircle size={15} className="animate-spin" aria-hidden />下载中…</>
            : <><Download size={15} aria-hidden />{paused ? '继续下载' : '单独下载'}</>}
        </button>}
        {!preview && !unavailable && !downloadOnly && <button type="button" disabled={busy} aria-live="polite" className="gn-primary inline-flex min-h-8 items-center gap-1.5 rounded-full bg-gn-fg px-4 font-medium tabular-nums text-gn-bg-base" onClick={() => void load('preview')}>
          {transfer === 'preview' ? <><LoaderCircle size={15} className="animate-spin" aria-hidden />加载中…</> : paused ? '继续预览' : '当前页预览'}
        </button>}
      </footer>
    </dialog>, document.body,
  )
}
