import { usePane } from '../../hooks/usePane'
import { useCallback } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ImageOff, LoaderCircle, RotateCw } from 'lucide-react'
import { native } from '../../api/rpc/native'
import { nativeMedia, type NativeFile } from '../../lib/nativeMedia'
import { workspaceFilePath } from '../../lib/localPaths'
import { nativeFor, nativeScope } from '../../store/chat/native'
import { workspaceFileContext, workspaceScope } from '../../store/chat/workspace'
import { usePreviewUrl } from '../../hooks/usePreviewUrl'
import { usePreviewFile } from '../../hooks/usePreviewFile'
import { videoMimeType } from '../../lib/fileTransfer'
import { AssistantVideo } from './AssistantVideo'
import { ZoomableImage } from './ImageLightbox'
import { AssistantLink } from './AssistantLink'

const imageClass = 'my-1.5 max-w-full rounded border border-gn-prompt-border'

export function AssistantImage({ src, alt }: { src?: string | Blob; alt?: string }) {
  if (!src || typeof src !== 'string') return alt || null
  if (videoMimeType(src)) return <AssistantVideo href={src}>{alt}</AssistantVideo>
  if (/^(?:https?:)?\/\//i.test(src) || src.startsWith('data:image/')) {
    return <ZoomableImage src={src} alt={alt || ''} className={imageClass} />
  }
  return <LocalImage src={src} alt={alt} />
}

function LocalImage({ src, alt }: { src: string; alt?: string }) {
  const { transport, useChatStore } = usePane()
  const context = useChatStore(useShallow(workspaceFileContext))
  const path = context && workspaceFilePath(src, context.cwd, context.homeDir)
  const label = alt || path?.split('/').pop() || '图片'
  const read = useCallback(async (signal: AbortSignal) => {
    if (!context || !path || context.scope !== workspaceScope(useChatStore.getState())) return
    const { hostId, sessionId, cwd } = context
    const blob = await transport.workspaceFile({ hostId, sessionId, cwd, path, imageOnly: true }, signal)
    return { blob, name: path.split('/').pop() || label }
  }, [useChatStore, transport, context, path, label])
  if (!context || !path) {
    return <span className="text-gn-muted">{label} · 当前工作区无法预览</span>
  }
  return <ImagePreview key={JSON.stringify([context.scope, path])} read={read} path={path} href={src} label={label} />
}

export function GeneratedImage({ image }: { image: Record<string, string> }) {
  const { paneScope, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const scope = useChatStore(s => nativeScope(s, native.codexImage))
  const { turnId, itemId, index, sourceKey } = image
  const read = useCallback(async (signal: AbortSignal) => {
    if (!scope) return
    const result = await runNative(scope, native.codexImage, { turnId, itemId, index: Number(index), sourceKey }, signal)
    const file = nativeMedia(result)?.files[0]
    if (!file?.blob.type.startsWith('image/')) throw new Error('无法读取生成的图片')
    return file
  }, [runNative, scope, turnId, itemId, index, sourceKey])
  if (!scope) return null
  return <ImagePreview key={JSON.stringify([scope, turnId, itemId, index, sourceKey])} read={read} label="生成的图片" />
}

type PreviewProps = { read: (signal: AbortSignal) => Promise<NativeFile | undefined>; path?: string; href?: string; label: string }

function ImagePreview({ read, path, href, label }: PreviewProps) {
  const { placeholder, file: image, failed, setFailed, unsupported, retry } = usePreviewFile(read)
  const src = usePreviewUrl(image?.blob)
  if (unsupported && href) return <AssistantLink href={href}>{label}</AssistantLink>
  if (src && !failed) {
    return <ZoomableImage src={src} downloadName={image?.name} alt={label} className={path ? imageClass : imageClass + ' max-h-[60cqh] object-contain'} onError={() => setFailed(true)} />
  }
  return (
    <span ref={placeholder} role="status" className="my-1 inline-flex max-w-full items-center gap-1.5 align-middle text-[13px] text-gn-muted">
      {failed ? <ImageOff size={14} className="shrink-0" aria-hidden /> : <LoaderCircle size={14} className="shrink-0 animate-spin" aria-hidden />}
      <span className="truncate" title={path}>{label}</span>
      <span className="shrink-0">{failed ? '加载失败' : '加载中…'}</span>
      {failed && (
        <button
          type="button"
          className="inline-flex shrink-0 items-center gap-1 hover:text-gn-fg"
          onClick={event => {
            event.preventDefault()
            event.stopPropagation()
            retry()
          }}
        >
          <RotateCw size={12} aria-hidden />重新加载
        </button>
      )}
    </span>
  )
}
