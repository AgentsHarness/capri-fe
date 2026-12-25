import { Download } from 'lucide-react'
import { usePreviewUrl } from '../../../hooks/usePreviewUrl'
import { type NativeFile } from '../../../lib/nativeMedia'
import { VideoPlayer } from '../../ui/VideoPlayer'

export function NativeMedia({ file }: { file: NativeFile }) {
  const src = usePreviewUrl(file.blob)
  if (!src) return null
  return (
    <div className="my-2 min-w-0 rounded-md bg-gn-bg-dark p-2">
      {file.blob.type.startsWith('image/') && <img className="mx-auto max-h-[55cqh] max-w-full object-contain" src={src} alt={file.name} />}
      {file.blob.type.startsWith('audio/') && <audio controls className="w-full" src={src} />}
      {file.blob.type.startsWith('video/') && <VideoPlayer src={src} name={file.name} />}
      <a className="mt-1 flex items-center gap-2 text-gn-cyan" href={src} download={file.name}>
        <Download size={14} /><span className="truncate">{file.name}</span>
      </a>
    </div>
  )
}
