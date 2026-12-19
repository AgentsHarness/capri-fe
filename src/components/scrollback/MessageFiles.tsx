import { usePane } from '../../hooks/usePane'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Paperclip } from 'lucide-react'
import { native } from '../../api/rpc/native'
import { useNativeRead } from '../../hooks/useNativeRead'
import { usePreviewFile } from '../../hooks/usePreviewFile'
import { videoMimeType } from '../../lib/fileTransfer'
import { nativeMedia, type NativeFile } from '../../lib/nativeMedia'
import { messageFiles, type Attachment, type Delivery, type MessageFile } from '../../scrollback/messageFiles'
import { historyViaHubRelay } from '../../store/historyPins'
import { nativeFor, nativeScope } from '../../store/chat/native'
import { turnIsLive } from '../../store/chat/turnStatus'
import { NativeMedia } from '../panels/tools/NativeMedia'
import { AssistantFileLink } from '../ui/AssistantVideo'

const Files = createContext(new Map<string, MessageFile[]>())
const linked = { linked: true }

export function MessageFilesProvider({ children }: { children: ReactNode }) {
  const { useChatStore } = usePane()
  const { data: deliveries, refresh: refreshDeliveries } = useNativeRead<Delivery[]>(native.delivered)
  const { data: refs, refresh: refreshRefs } = useNativeRead<Attachment[]>(native.attachments, linked)
  const live = useChatStore(turnIsLive)
  const wasLive = useRef(live)
  useEffect(() => {
    if (wasLive.current && !live) {
      refreshDeliveries()
      refreshRefs()
    }
    wasLive.current = live
  }, [live, refreshDeliveries, refreshRefs])
  const entries = useChatStore(s => deliveries?.length || refs?.length ? s.entries : undefined)
  const files = useMemo(() => messageFiles(entries ?? [], deliveries ?? [], refs ?? []), [entries, deliveries, refs])
  return <Files.Provider value={files}>{children}</Files.Provider>
}

export function MessageFiles({ id }: { id: string }) {
  const files = useContext(Files).get(id)
  if (!files?.length) return null
  return <div className="my-2 flex flex-col items-start gap-1 break-all text-xs" onClick={e => e.stopPropagation()}>
    {files.map((file, i) => 'path' in file
      ? <AssistantFileLink key={file.path + i} href={file.path}><Paperclip className="mr-1 inline" size={13} />{file.title || file.path.split('/').pop()}</AssistantFileLink>
      : <AttachmentLink key={file.attachmentId + i} attachment={file} />)}
  </div>
}

function AttachmentLink({ attachment }: { attachment: Attachment }) {
  const { useChatStore } = usePane()
  const scope = useChatStore(state => nativeScope(state, native.attachments))
  const relay = useChatStore(historyViaHubRelay)
  if (!scope) return null
  const video = attachment.role === 'assistant' && (attachment.mediaType?.startsWith('video/') || videoMimeType(attachment.name ?? ''))
  const key = JSON.stringify([scope, attachment.attachmentId, relay])
  if (video && !relay) return <VideoAttachment key={key} scope={scope} attachment={attachment} />
  return <ManualAttachment key={key} scope={scope} attachment={attachment} confirmVideo={!!video} />
}

async function readAttachment(runNative: typeof import('../../store/chat/native').runNative, scope: string, attachmentId: string, signal?: AbortSignal) {
  const data = await runNative(scope, native.attachments, { attachmentId }, signal)
  const media = nativeMedia(data)?.files[0]
  if (!media) throw new Error('无法读取附件')
  return media
}

function VideoAttachment({ scope, attachment }: { scope: string; attachment: Attachment }) {
  const { paneScope } = usePane()
  const { runNative } = nativeFor(paneScope)
  const read = useCallback(async (signal: AbortSignal) => {
    if (historyViaHubRelay()) return
    return readAttachment(runNative, scope, attachment.attachmentId, signal)
  }, [runNative, scope, attachment.attachmentId])
  const { placeholder, file, failed, retry } = usePreviewFile(read)
  if (file) return <NativeMedia file={file} />
  if (failed) return <button type="button" className="text-gn-red" onClick={retry}>视频加载失败，点击重试</button>
  return <span ref={placeholder} role="status">{attachment.name || '视频'} · 加载中…</span>
}

function ManualAttachment({ attachment, scope, confirmVideo }: { attachment: Attachment; scope: string; confirmVideo: boolean }) {
  const { paneScope } = usePane()
  const { runNative } = nativeFor(paneScope)
  const [file, setFile] = useState<NativeFile>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  if (file) return <NativeMedia file={file} />
  return <button type="button" className="py-1 text-left text-gn-cyan" disabled={loading} onClick={async () => {
    setLoading(true)
    setError('')
    try {
      setFile(await readAttachment(runNative, scope, attachment.attachmentId))
    } catch (error) { setError(String(error)) }
    finally { setLoading(false) }
  }}><Paperclip className="mr-1 inline" size={13} />{attachment.name || '附件'}
    {loading ? ' · 加载中…' : confirmVideo && ' · 中继模式 · 点击加载视频'}
    {error && <span role="alert" className="ml-2 text-gn-red">{error} · 重试</span>}
  </button>
}
