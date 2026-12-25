import { useState } from 'react'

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
