import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ImageOff, LoaderCircle, RotateCw } from 'lucide-react'
import { transport } from '../../api/client'
import { workspaceFilePath } from '../../lib/localPaths'
import { useChatStore } from '../../store/chat'
import { workspaceFileContext, workspaceScope } from '../../store/chat/workspace'
import { usePreviewUrl } from '../../hooks/usePreviewUrl'
import { ZoomableImage } from './ImageLightbox'

const imageClass = 'my-1.5 max-w-full rounded border border-gn-prompt-border'

export function AssistantImage({ src, alt }: { src?: string | Blob; alt?: string }) {
  if (!src || typeof src !== 'string') return alt || null
  if (/^(?:https?:)?\/\//i.test(src) || src.startsWith('data:image/')) {
    return <ZoomableImage src={src} alt={alt || ''} className={imageClass} />
  }
  return <LocalImage src={src} alt={alt} />
}

function LocalImage({ src, alt }: { src: string; alt?: string }) {
  const context = useChatStore(useShallow(workspaceFileContext))
  const path = context && workspaceFilePath(src, context.cwd, context.homeDir)
  const label = alt || path?.split('/').pop() || '图片'
  if (!context || !path) {
    return <span className="text-gn-muted">{label} · 当前工作区无法预览</span>
  }
  return <ImagePreview key={JSON.stringify([context.scope, path])} {...context} path={path} label={label} />
}

type PreviewProps = { scope: string; hostId: string; sessionId: string; cwd: string; path: string; label: string }

// Leave one of the Host's four workspace query slots free for interactive searches.
const loading = new Set<Promise<void>>()

function ImagePreview({ scope, hostId, sessionId, cwd, path, label }: PreviewProps) {
  const placeholder = useRef<HTMLSpanElement>(null)
  const [image, setImage] = useState<Blob>()
  const src = usePreviewUrl(image)
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      while (loading.size >= 3 && !signal.aborted) await Promise.race(loading)
      if (signal.aborted || scope !== workspaceScope(useChatStore.getState())) return
      const request = transport.workspaceFile({ hostId, sessionId, cwd, path, imageOnly: true }, signal).then(file => {
        if (!signal.aborted) setImage(file)
      }).catch(() => {
        if (!signal.aborted) setFailed(true)
      })
      loading.add(request)
      await request
      loading.delete(request)
    }
    let observer: IntersectionObserver | undefined
    if (placeholder.current && typeof IntersectionObserver !== 'undefined' && !retry) {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer?.disconnect()
        void load()
      }, { rootMargin: '320px' })
      observer.observe(placeholder.current)
    } else {
      void load()
    }
    return () => {
      observer?.disconnect()
      controller.abort()
    }
  }, [scope, hostId, cwd, sessionId, path, retry])

  if (src && !failed) {
    return <ZoomableImage src={src} downloadName={path.split('/').pop()} alt={label} className={imageClass} onError={() => setFailed(true)} />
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
            setImage(undefined)
            setFailed(false)
            setRetry(n => n + 1)
          }}
        >
          <RotateCw size={12} aria-hidden />重新加载
        </button>
      )}
    </span>
  )
}
