import { showPaneDialog } from '../../lib/paneDialog'
import { usePane } from '../../hooks/usePane'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { ArrowUp, Check, Download, ExternalLink, Eye, FileText, FileX, Folder, Globe, LoaderCircle, X } from 'lucide-react'
import { fileAction, videoMimeType, workspaceFileKey, type TransferProgress, type WorkspaceFileInfo } from '../../lib/fileTransfer'
import { isRootedLocalPath, workspaceFilePath } from '../../lib/localPaths'
import { workspaceFileContext, workspaceScope } from '../../store/chat/workspace'
import { downloadWebFile, FileChanged, resumePoint } from '../../lib/rangeTransfer'
import { FilePreview, VideoPlayer } from './FilePreview'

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
  const { useChatStore } = usePane()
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

type Selection = { path?: string; offset?: number; from?: Selection }

export function AssistantLink({ href, children }: { href?: string; children?: ReactNode }) {
  const [selection, select] = useState<Selection>()
  const close = useCallback(() => select(undefined), [])
  if (!href) return children
  if (/^(?:#|mailto:)/i.test(href)) return <a href={href} className={linkClass}>{children}</a>
  const url = webUrl(href)
  return (
    <>
      <a
        href={url?.href ?? '#'}
        target={url ? '_blank' : undefined}
        title={url?.href ?? href}
        aria-haspopup="dialog"
        className={linkClass}
        rel="noreferrer"
        onClickCapture={event => {
          if (url && (event.metaKey || event.ctrlKey || event.shiftKey)) return
          if (event.target instanceof Element && event.target.closest('button')) return
          event.preventDefault()
          event.stopPropagation()
          select({})
        }}
      >
        {children}
        {!url && <FileHint href={href} />}
      </a>
      {selection && <LinkDialog key={JSON.stringify([href, selection.path, selection.offset])} href={href} url={url}
        selection={selection} select={select} onClose={close} />}
    </>
  )
}

function saveFile(blob: Blob, filename: string) {
  const anchor = document.createElement('a')
  const url = URL.createObjectURL(blob)
  anchor.href = url
  anchor.download = filename
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

function fileName(url: URL) {
  const name = url.pathname.split('/').pop() || url.hostname
  try {
    return decodeURIComponent(name)
  } catch {
    return name
  }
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

type Navigation = { selection: Selection; select: (target: Selection) => void }

function DirectoryList({ info, selection, select }: Navigation & { info: WorkspaceFileInfo }) {
  const offset = selection.offset ?? 0
  const entries = info.entries ?? []
  const end = offset + entries.length
  const pageSize = info.pageSize ?? entries.length
  return (
    <>
      <div className="flex flex-col gap-0.5 px-2 pb-2" role="group" aria-label="目录内容">
        {entries.map(entry => {
          const Icon = entry.directory ? Folder : FileText
          const path = info.path.replace(/\/$/, '') + '/' + entry.name
          return <button type="button" key={entry.name} className="flex min-h-10 items-center gap-2 rounded px-3 text-left hover:bg-gn-bg-hover"
            onClick={() => select({ path, from: selection })}>
            <Icon size={16} aria-label={entry.directory ? '目录' : '文件'} className={entry.directory ? 'shrink-0 text-gn-link' : 'shrink-0 text-gn-muted'} />
            <span className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{entry.name}</span>
          </button>
        })}
        {!info.total && <p className="px-3 py-6 text-center text-gn-muted">空目录</p>}
      </div>
      {(offset > 0 || end < info.total) && (
        <div className="sticky bottom-0 flex justify-between gap-2 border-t border-gn-prompt-border bg-(--codex-surface,var(--color-gn-bg-base)) px-5 py-2">
          <button type="button" disabled={!offset} onClick={() => select({ ...selection, offset: Math.max(0, offset - pageSize) })}>上一页</button>
          <span>{entries.length ? `${offset + 1}–${end}` : 0} / {info.total}</span>
          <button type="button" disabled={end >= info.total} onClick={() => select({ ...selection, offset: end })}>下一页</button>
        </div>
      )}
    </>
  )
}

function fileError(error: unknown) {
  if (error instanceof Error && 'httpStatus' in error) {
    if (error.httpStatus === 404) return '文件或目录不存在，可能已移动或清理。'
    if (error.httpStatus === 403) return '没有读取该路径的权限。'
  }
}

function LinkDialog({ href, url, onClose, selection, select }: Navigation & { href: string; url?: URL; onClose: () => void }) {
  const { pushToast, surface, transport, useChatStore } = usePane()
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
  const path = selection.path ?? (!url && context ? workspaceFilePath(href, context.cwd, context.homeDir) : undefined)
  const [info, setInfo] = useState<WorkspaceFileInfo>()
  const [inspectError, setInspectError] = useState('')
  const [retry, setRetry] = useState(0)
  const inspecting = !!(context?.fileBrowse && path && !info && !inspectError)
  const name = url ? fileName(url) : (info?.path ?? path)?.split('/').pop() || '文件'
  const unavailable = !url && (!context || !path)
  const action = path ? fileAction(path) : 'unknown'
  const video = videoMimeType(name)
  const downloadOnly = file ? file.type === 'application/octet-stream' && !video : action === 'download'

  const key = url?.href ?? (context && path ? workspaceFileKey({ ...context, path }) : undefined)
  const paused = transfer === 'paused'

  useEffect(() => {
    if (!context?.fileBrowse || !path) return
    const { cwd, sessionId } = context
    const controller = new AbortController()
    const { signal } = controller
    void transport.workspaceFileInfo({ cwd, sessionId, path, offset: selection.offset ?? 0 }, signal).then(result => {
      if (!signal.aborted) setInfo(result)
    }).catch(error => {
      if (!signal.aborted) setInspectError(fileError(error) ?? '无法读取路径，请重试。')
    })
    return () => controller.abort()
  }, [transport, context, path, selection.offset, retry])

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
  }, [useChatStore, scope, external, onClose])

  async function load(operation: 'preview' | 'download') {
    if (busy || unavailable || scope !== workspaceScope(useChatStore.getState())) return
    setError('')
    if (!paused) setProgress(undefined)
    if (url && operation === 'preview') {
      setFrameLoading(!video)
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
      const reason = path && fileError(error)
      if (error instanceof FileChanged) {
        setError('源文件已变化，请重新加载或下载。')
      } else if (reason) {
        setError(reason)
      } else if (path && !context?.fileBrowse && error instanceof Error && 'httpStatus' in error && error.httpStatus === 400) {
        setError('当前 Host 仅支持工作区内的文件。请更新 Host 后重试。')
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

  const destination = url?.href ?? info?.path ?? (path && context && !isRootedLocalPath(path) ? context.cwd + '/' + path : path ?? href)
  const canTransfer = !unavailable && !inspecting && !inspectError && !info?.directory
  const question = downloadOnly ? '下载文件？' : url ? '打开链接' : '在当前页面加载文件？'
  let title = canTransfer ? question : '文件或目录'
  if (preview) title = url?.hostname || name
  if (info?.directory) title = `目录 · ${info.total} 项`
  const Icon = url ? Globe : info?.directory ? Folder : FileText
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
      ref={showPaneDialog}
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
        {(selection.from || info?.parent) && (
          <button type="button" aria-label="返回上级目录" title="返回上级目录" className="rounded p-1 hover:bg-gn-bg-hover"
            onClick={() => select(selection.from ?? { path: info?.parent })}><ArrowUp size={17} /></button>
        )}
        <Icon size={18} className="shrink-0 text-gn-muted" aria-hidden />
        <strong className="min-w-0 flex-1 truncate">{title}</strong>
        <button type="button" aria-label="关闭" className="p-1 hover:bg-gn-bg-hover" onClick={onClose}><X size={17} /></button>
      </header>
      <div className="min-h-0 overflow-auto">
        {!preview && (
          <div className="space-y-2 px-5 py-4">
            <p className="leading-relaxed text-gn-fg2 [overflow-wrap:anywhere]">{destination}</p>
            {inspecting && <span role="status" className="text-gn-muted">正在读取…</span>}
            {canTransfer && (!error || paused) && (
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
        {info?.directory && <DirectoryList info={info} selection={selection} select={select} />}
        {preview && url && (video ? <VideoPlayer src={url.href} name={name} /> : (
          <iframe title={url.hostname} src={url.href} sandbox="allow-scripts" referrerPolicy="no-referrer" className="h-[62cqh] w-full bg-white" onLoad={() => setFrameLoading(false)} />
        ))}
        {file && <FilePreview file={file} name={name} />}
      </div>
      {(unavailable || error || inspectError) && <p role="alert" className="shrink-0 px-5 pb-4 text-gn-red">{inspectError || error || '当前会话无法访问此文件。'}</p>}
      {!info?.directory && <footer className="gn-modal-footer flex flex-wrap items-center justify-end gap-2">
        {preview && (!error || paused) && (
          <span role="status" className="mr-auto inline-flex items-center gap-1.5 text-[13px] text-gn-muted">
            {status()}
          </span>
        )}
        {url && (
          <a className="mr-auto inline-flex min-h-8 items-center gap-1 text-gn-link" href={url.href} target="_blank" rel="noopener noreferrer">
            新标签页打开<ExternalLink size={14} aria-hidden />
          </a>
        )}
        {busy && <button type="button" className="mr-auto rounded px-2 hover:bg-gn-bg-hover" onClick={pause}>暂停</button>}
        {!busy && !preview && <button type="button" className="mr-auto rounded px-2 hover:bg-gn-bg-hover" onClick={onClose}>{paused ? '关闭' : '取消'}</button>}
        {inspectError && <button type="button" onClick={() => { setInspectError(''); setRetry(value => value + 1) }}>重试</button>}
        {canTransfer && <button type="button" disabled={busy} aria-live="polite" className="inline-flex min-h-8 items-center gap-1.5 rounded-full border border-gn-prompt-border px-3 tabular-nums hover:bg-gn-bg-hover" onClick={() => void load('download')}>
          {transfer === 'download'
            ? <><LoaderCircle size={15} className="animate-spin" aria-hidden />下载中…</>
            : <><Download size={15} aria-hidden />{paused ? '继续下载' : '单独下载'}</>}
        </button>}
        {!preview && canTransfer && !downloadOnly && <button type="button" disabled={busy} aria-live="polite" className="gn-primary inline-flex min-h-8 items-center gap-1.5 rounded-full bg-gn-fg px-4 font-medium tabular-nums text-gn-bg-base" onClick={() => void load('preview')}>
          {transfer === 'preview' ? <><LoaderCircle size={15} className="animate-spin" aria-hidden />加载中…</> : paused ? '继续预览' : '当前页预览'}
        </button>}
      </footer>}
    </dialog>, surface.portal,
  )
}
