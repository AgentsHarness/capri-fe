import { usePane } from '../../hooks/usePane'
import { useCallback, useState, type ReactNode } from 'react'
import { CirclePlay, LoaderCircle, RotateCw } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import { usePreviewFile } from '../../hooks/usePreviewFile'
import { usePreviewUrl } from '../../hooks/usePreviewUrl'
import { videoBlob, videoMimeType } from '../../lib/fileTransfer'
import { workspaceFilePath } from '../../lib/localPaths'
import { workspaceFileContext, workspaceScope } from '../../store/chat/workspace'
import { historyViaHubRelay } from '../../store/historyPins'
import { AssistantLink } from './AssistantLink'
import { VideoPlayer } from './VideoPlayer'

export function AssistantFileLink({ href, children, deferVideo }: {
  href?: string
  children?: ReactNode
  deferVideo?: boolean
}) {
  if (!deferVideo && href && videoMimeType(href)) return <AssistantVideo href={href}>{children}</AssistantVideo>
  return <AssistantLink href={href}>{children}</AssistantLink>
}

export function AssistantVideo({ href, children }: { href: string; children?: ReactNode }) {
  const { useChatStore } = usePane()
  const relay = useChatStore(historyViaHubRelay)
  const scope = useChatStore(workspaceScope)
  const name = href.split(/[?#]/, 1)[0].split('/').pop() || '视频'
  return (
    <>
      <AssistantLink href={href}>{children || name}</AssistantLink>
      <VideoPreview key={JSON.stringify([scope, href, relay])} href={href} name={name} relay={relay} />
    </>
  )
}

function VideoPreview({ href, name, relay }: { href: string; name: string; relay: boolean }) {
  const { useChatStore } = usePane()
  const [confirmed, setConfirmed] = useState(false)
  const context = useChatStore(useShallow(workspaceFileContext))
  const external = /^(?:https?:)?\/\//i.test(href)
  const path = !external && context && workspaceFilePath(href, context.cwd, context.homeDir)
  if (!external && !path) return null
  if (relay && !confirmed) {
    return (
      <button type="button" className="my-1.5 flex items-center gap-1.5 rounded-lg border border-gn-prompt-border px-3 py-2 text-[13px] text-gn-fg2 hover:bg-gn-bg-hover"
        onClick={event => {
          event.preventDefault()
          event.stopPropagation()
          setConfirmed(true)
        }}>
        <CirclePlay size={16} aria-hidden />中继模式 · 点击加载视频
      </button>
    )
  }
  if (external) return <VideoPlayer src={href} name={name} />
  return context && path ? <WorkspaceVideo context={context} path={path} confirmed={confirmed} /> : null
}

type VideoContext = NonNullable<ReturnType<typeof workspaceFileContext>>

function WorkspaceVideo({ context, path, confirmed }: { context: VideoContext; path: string; confirmed: boolean }) {
  const { transport, useChatStore } = usePane()
  const [percent, setPercent] = useState<number>()
  const read = useCallback(async (signal: AbortSignal) => {
    if (context.scope !== workspaceScope(useChatStore.getState()) || (!confirmed && historyViaHubRelay())) return
    const { hostId, sessionId, cwd } = context
    const file = await transport.workspaceFile({ hostId, sessionId, cwd, path }, signal, progress => {
      if (!signal.aborted) setPercent(progress.percent)
    })
    const blob = videoBlob(file, path)
    if (!blob) throw new Error('视频格式错误')
    return { blob, name: path.split('/').pop() || '视频' }
  }, [useChatStore, transport, context, path, confirmed])
  const { placeholder, file, failed, retry } = usePreviewFile(read, confirmed)
  const url = usePreviewUrl(file?.blob)
  if (file && url) return <VideoPlayer src={url} name={file.name} />
  return (
    <span ref={placeholder} role="status" className="my-1.5 flex items-center gap-1.5 text-[13px] text-gn-muted">
      {failed ? (
        <button type="button" className="inline-flex items-center gap-1 hover:text-gn-fg" onClick={() => {
          setPercent(undefined)
          retry()
        }}>
          <RotateCw size={14} aria-hidden />视频加载失败，点击重试
        </button>
      ) : (
        <><LoaderCircle size={14} className="animate-spin" aria-hidden />正在加载视频{percent == null ? '…' : ' ' + percent + '%'}</>
      )}
    </span>
  )
}
