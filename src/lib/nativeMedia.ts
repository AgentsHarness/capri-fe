import { isJsonObject } from '../api/rpc/core'
import { fromBase64, readPCM, wave } from './agentAudio'
import { videoBlob } from './fileTransfer'

const preview = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4'])
const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' }
export type NativeFile = { name: string; blob: Blob }

export function codexImageRef(ref: unknown): Record<string, string> | undefined {
  if (!isJsonObject(ref)) return
  const { turnId, itemId, index, sourceKey } = ref
  if (typeof turnId !== 'string' || !turnId || typeof itemId !== 'string' || !itemId ||
      typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 4294967295 ||
      (sourceKey != null && typeof sourceKey !== 'string')) return
  return { turnId, itemId, index: String(index), ...(sourceKey && { sourceKey }) }
}

function file(value: unknown): NativeFile | undefined {
  if (!isJsonObject(value) || typeof value.name !== 'string') return
  const name = value.name.split(/[\\/]/).pop() || 'download'
  if (value.blob instanceof Blob) return { name, blob: value.blob }
  if (typeof value.base64 !== 'string' || typeof value.mime !== 'string') return
  const type = preview.has(value.mime) || value.mime.startsWith('video/') ? value.mime : 'application/octet-stream'
  try {
    const blob = new Blob([fromBase64(value.base64)], { type })
    return { name, blob: videoBlob(blob, name) ?? blob }
  } catch { return }
}

export function nativeMedia(value: unknown): { files: NativeFile[]; metadata?: unknown } | undefined {
  if (!isJsonObject(value)) return
  const { media, pcm, ...fields } = value
  const files: NativeFile[] = []
  if (Array.isArray(media)) {
    for (const row of media) {
      const result = file(row)
      if (!result) return
      files.push(result)
    }
  }
  // MCP tool results use content[].data and resources use contents[].blob.
  // Leave text and unsupported blocks intact when rendering a mixed result.
  for (const key of ['content', 'contents']) {
    const blocks = fields[key]
    if (!Array.isArray(blocks)) continue
    fields[key] = blocks.map(block => {
      if (!isJsonObject(block)) return block
      const mime = block.mimeType ?? block.mediaType
      const dataKey = key === 'contents' ? 'blob' : 'data'
      if (key === 'content' && block.type !== 'image' && block.type !== 'audio') return block
      if (typeof mime !== 'string' || !preview.has(mime) || typeof block[dataKey] !== 'string') return block
      const ext = extensions[mime] ?? mime.split('/')[1]
      const name = typeof block.name === 'string' ? block.name : 'media-' + (files.length + 1) + '.' + ext
      const result = file({ name, mime, base64: block[dataKey] })
      if (!result) return block
      files.push(result)
      const metadata: Record<string, unknown> = { ...block, name: result.name }
      delete metadata[dataKey]
      return metadata
    })
  }
  if (pcm) {
    const data = readPCM(pcm)
    if (!data) return
    const wav = wave([data.bytes], data.sampleRate, data.numChannels)
    files.push({ name: 'speech.wav', blob: new Blob([wav], { type: 'audio/wav' }) })
  }
  if (files.length) return { files, metadata: Object.keys(fields).length ? fields : undefined }
}
