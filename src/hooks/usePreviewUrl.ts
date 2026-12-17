import { useEffect, useState } from 'react'

/** Never give an untrusted SVG its own app-origin document URL. */
export function usePreviewUrl(blob?: Blob) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    if (!blob) return
    if (blob.type === 'image/svg+xml') {
      const reader = new FileReader()
      reader.onload = () => setSrc(String(reader.result))
      reader.readAsDataURL(blob)
      return () => reader.abort()
    }
    const url = URL.createObjectURL(blob)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return blob ? src : undefined
}
