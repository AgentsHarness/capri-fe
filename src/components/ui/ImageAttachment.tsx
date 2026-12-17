import { useState } from 'react'
import { X } from 'lucide-react'
import { ImageLightbox, type InlineImage } from './ImageLightbox'

export function ImageAttachment({ image, index, onOpen, onRemove }: {
  image: InlineImage
  index?: number
  onOpen?: () => void
  onRemove?: () => void
}) {
  const [preview, setPreview] = useState(false)
  const label = image.name || (index == null ? '图片' : '图片 ' + (index + 1))
  return (
    <div className="gn-image-attachment">
      <button
        type="button"
        title={label}
        aria-label={'预览 ' + label}
        onClick={event => {
          event.stopPropagation()
          if (onOpen) onOpen()
          else setPreview(true)
        }}
      >
        <img src={image.data} alt={label} loading="lazy" decoding="async" />
        {image.name && <span>{image.name}</span>}
      </button>
      {onRemove && (
        <button type="button" className="gn-remove-image" aria-label={'移除 ' + label}
          title="移除图片" onClick={onRemove}>
          <X size={13} aria-hidden />
        </button>
      )}
      {preview && <ImageLightbox images={[image]} index={0} onClose={() => setPreview(false)} />}
    </div>
  )
}
