import { useEffect, useState } from 'react'

/** Never give an untrusted SVG its own app-origin document URL. */
export function usePreviewUrl(blob?: Blob) {
  const [preview, setPreview] = useState<{ blob: Blob; src: string }>()
  useEffect(() => {
    if (!blob) {
      setPreview(undefined)
      return
    }
    if (blob.type === 'image/svg+xml') {
      const reader = new FileReader()
      reader.onload = () => setPreview({ blob, src: String(reader.result) })
      reader.readAsDataURL(blob)
      return () => reader.abort()
    }
    const url = URL.createObjectURL(blob)
    setPreview({ blob, src: url })
    return () => URL.revokeObjectURL(url)
  }, [blob])
  // A replacement can render before its effect creates the new URL.
  return preview && preview.blob === blob ? preview.src : undefined
}
