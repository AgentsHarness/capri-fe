import { memo, useEffect, useMemo, useState } from 'react'
import { usePreviewUrl } from '../../hooks/usePreviewUrl'
import { videoBlob } from '../../lib/fileTransfer'
import { Markdown } from './Markdown'

export function VideoPlayer({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className="my-2 block max-w-full" data-no-fold="">
      <video
        controls playsInline preload="metadata" aria-label={name} src={src}
        className="max-h-[60cqh] max-w-full rounded-xl bg-black"
        onError={() => setFailed(true)}
        onLoadedMetadata={() => setFailed(false)}
        onKeyDown={event => event.stopPropagation()}
      />
      {failed && <span role="alert" className="text-[13px] text-gn-muted">视频无法播放，请检查文件或浏览器支持的格式。</span>}
    </span>
  )
}

const pageSize = 256 * 1024

// Resolve UTF-8 boundaries without decoding the entire file into one string.
async function textPage(file: Blob, index: number) {
  const start = index * pageSize
  const bytes = new Uint8Array(await file.slice(start, start + pageSize + 3).arrayBuffer())
  const boundary = (i: number) => {
    while (i < bytes.length && (bytes[i] & 0xc0) === 0x80) i++
    return i
  }
  return new TextDecoder().decode(bytes.subarray(boundary(0), boundary(pageSize)))
}

function TextPreview({ file }: { file: Blob }) {
  const [page, setPage] = useState(0)
  const [text, setText] = useState<string>()
  const pages = Math.ceil(file.size / pageSize)
  useEffect(() => {
    let active = true
    textPage(file, page).then(value => {
      if (active) setText(value || '空文件')
    }).catch(() => {
      if (active) setText('无法预览，请下载后查看。')
    })
    return () => { active = false }
  }, [file, page])
  return (
    <>
      {pages > 1 && (
        <div className="sticky top-0 flex items-center justify-center gap-4 bg-gn-bg-base py-2 text-[13px]">
          <button disabled={!page} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{page + 1} / {pages}</span>
          <button disabled={page + 1 === pages} onClick={() => setPage(page + 1)}>下一页</button>
        </div>
      )}
      <pre key={page} className="max-h-[58cqh] overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-[13px] leading-relaxed">{text ?? '正在读取…'}</pre>
    </>
  )
}

function MarkdownPreview({ file }: { file: Blob }) {
  const [source, setSource] = useState<string>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let active = true
    file.text().then(value => {
      if (active) setSource(value)
    }).catch(() => {
      if (active) setFailed(true)
    })
    return () => { active = false }
  }, [file])
  if (failed) return <p className="p-4 text-gn-muted">无法预览，请下载后查看。</p>
  if (source == null) return <p className="p-4 text-gn-muted">正在读取…</p>
  if (!source.trim()) return <p className="p-4 text-gn-muted">空文件</p>
  return (
    <div className="max-h-[58cqh] overflow-auto p-4 text-[13px] leading-relaxed">
      <Markdown source={source} />
    </div>
  )
}

function isMarkdownFile(file: Blob, name: string) {
  const mime = file.type.split(';', 1)[0].trim().toLowerCase()
  return mime === 'text/markdown' || mime === 'text/x-markdown' || /\.(?:md|markdown)$/i.test(name)
}

export const FilePreview = memo(function FilePreview({ file, name }: { file: Blob; name: string }) {
  const source = useMemo(() => {
    if (file.type === 'text/html') {
      const policy = '<meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src data:; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">'
      return new Blob([policy, file], { type: 'text/html' })
    }
    if (file.type.startsWith('image/') || file.type === 'application/pdf') return file
    return videoBlob(file, name)
  }, [file, name])
  const url = usePreviewUrl(source)
  if (isMarkdownFile(file, name)) return <MarkdownPreview file={file} />
  if (file.type === 'text/plain') return <TextPreview file={file} />
  if (!source) return <p className="p-5 text-gn-muted">此格式暂时无法预览，请下载后查看。</p>
  if (!url) return null
  if (source.type.startsWith('video/')) return <VideoPlayer src={url} name={name} />
  if (file.type.startsWith('image/')) {
    return <img className="mx-auto max-h-[65cqh] max-w-full object-contain" src={url} alt={name} />
  }
  return <iframe title={name} sandbox={file.type === 'text/html' ? '' : undefined} className="h-[62cqh] w-full bg-white" src={url} />
})
