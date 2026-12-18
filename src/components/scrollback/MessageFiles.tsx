import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Paperclip } from 'lucide-react'
import { native } from '../../api/rpc/native'
import { useNativeRead } from '../../hooks/useNativeRead'
import { nativeMedia, type NativeFile } from '../../lib/nativeMedia'
import { messageFiles, type Attachment, type Delivery, type MessageFile } from '../../scrollback/messageFiles'
import { useChatStore } from '../../store/chat'
import { nativeScope, runNative } from '../../store/chat/native'
import { turnIsLive } from '../../store/chat/turnStatus'
import { NativeMedia } from '../panels/tools/NativeMedia'
import { AssistantLink } from '../ui/AssistantLink'

const Files = createContext(new Map<string, MessageFile[]>())
const linked = { linked: true }

export function MessageFilesProvider({ children }: { children: ReactNode }) {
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
      ? <AssistantLink key={file.path + i} href={file.path}><Paperclip className="mr-1 inline" size={13} />{file.title || file.path.split('/').pop()}</AssistantLink>
      : <AttachmentLink key={file.attachmentId + i} attachment={file} />)}
  </div>
}

function AttachmentLink({ attachment }: { attachment: Attachment }) {
  const [file, setFile] = useState<NativeFile>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const scope = useChatStore(s => nativeScope(s, native.attachments))
  if (!scope) return null
  if (file) return <NativeMedia file={file} />
  return <button type="button" className="py-1 text-left text-gn-cyan" disabled={loading} onClick={async () => {
    setLoading(true)
    setError('')
    try {
      const data = await runNative(scope, native.attachments, { attachmentId: attachment.attachmentId })
      const media = nativeMedia(data)?.files[0]
      if (!media) throw new Error('无法读取附件')
      setFile(media)
    } catch (error) { setError(String(error)) }
    finally { setLoading(false) }
  }}><Paperclip className="mr-1 inline" size={13} />{attachment.name || '附件'}{loading && ' · 加载中…'}
    {error && <span role="alert" className="ml-2 text-gn-red">{error} · 重试</span>}
  </button>
}
