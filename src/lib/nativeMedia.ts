import { isJsonObject } from '../api/rpc/core'
import type { ActionDraft, NativeAction } from '../api/rpc/native/forms'
import { SESSION_PATH } from '../api/types/session.generated'
import { base64, fromBase64, pcmBytes, readPCM, wave } from './agentAudio'

const preview = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'audio/wav', 'audio/mpeg', 'audio/ogg', 'audio/mp4'])
const extensions: Record<string, string> = { 'image/jpeg': 'jpg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a' }
export type NativeFile = { name: string; blob: Blob }

// Keep text visible while offering the actual file for download. A range can
// be truncated by Grok's byte budget even when the user omitted a length.
export function fileReadResult(action: Pick<NativeAction, 'path' | 'action'>, draft: ActionDraft, result: unknown) {
  if (typeof draft.path !== 'string' || !isJsonObject(result)) return result
  const grok = action.path === SESSION_PATH.GrokFSReadFile
  if (!grok && !(action.path === SESSION_PATH.CodexFiles && action.action === 'read')) return result
  const key = grok ? 'contentBase64' : 'dataBase64'
  const encoded = result[key]
  const blob = typeof encoded !== 'string' && typeof result.content === 'string'
    ? new Blob([result.content], { type: 'application/octet-stream' }) : undefined
  const bytes = typeof encoded === 'string' ? Math.floor(encoded.replace(/={1,2}$/, '').length * 3 / 4) : blob?.size
  if (bytes == null) return result
  const partial = grok && (Number(draft.offset) > 0 || (result.size != null && bytes !== result.size))
  const name = draft.path.trim() + (partial ? '.part' : '')
  if (blob) return { ...result, media: [{ name, blob }] }
  const mime = !partial && typeof result.type === 'string' ? result.type : 'application/octet-stream'
  const metadata = { ...result }
  delete metadata[key]
  if (metadata.content === '') delete metadata.content
  return { ...metadata, media: [{ name, mime, base64: encoded }] }
}

export function codexImageRef(ref: unknown): Record<string, string> | undefined {
  if (!isJsonObject(ref)) return
  const { turnId, itemId, index, sourceKey } = ref
  if (typeof turnId !== 'string' || !turnId || typeof itemId !== 'string' || !itemId ||
      typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index > 4294967295 ||
      (sourceKey != null && typeof sourceKey !== 'string')) return
  return { turnId, itemId, index: String(index), ...(sourceKey && { sourceKey }) }
}

// Only inspect native image slots. Tool output can contain arbitrary JSON.
export function codexImageRefs(value: unknown): Record<string, string>[] {
  const images: Record<string, string>[] = []
  if (!isJsonObject(value) || !Array.isArray(value.data)) return images
  function add(ref: unknown) {
    const image = codexImageRef(ref)
    if (image) images.push(image)
  }
  for (const row of value.data) {
    if (!isJsonObject(row)) continue
    for (const item of Array.isArray(row.items) ? row.items : [row.item]) {
      if (!isJsonObject(item)) continue
      if (item.type === 'imageGeneration') add(item.imageRef)
      if (item.type === 'userMessage' && Array.isArray(item.content)) {
        for (const block of item.content) {
          if (isJsonObject(block) && block.type === 'image') add(block.imageRef)
        }
      }
    }
  }
  return images
}

function file(value: unknown): NativeFile | undefined {
  if (!isJsonObject(value) || typeof value.name !== 'string') return
  const name = value.name.split(/[\\/]/).pop() || 'download'
  if (value.blob instanceof Blob) return { name, blob: value.blob }
  if (typeof value.base64 !== 'string' || typeof value.mime !== 'string') return
  const type = preview.has(value.mime) ? value.mime : 'application/octet-stream'
  try { return { name, blob: new Blob([fromBase64(value.base64)], { type }) } } catch { return }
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

// A 90 s recording including base64 framing fits in the 5 MiB session request.
export const asrSampleRate = 16000
export const maxSamples = asrSampleRate * 90

export async function transcribeFile(file: File) {
  if (file.size > 12 * 1024 * 1024) throw new Error('请选择 12 MiB 以内的 WAV 文件')
  const decoder = new OfflineAudioContext(1, 1, asrSampleRate)
  const audio = await decoder.decodeAudioData(await file.arrayBuffer())
  if (audio.length > maxSamples) throw new Error('转写录音限 90 秒')
  const mono = new Float32Array(audio.length)
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const data = audio.getChannelData(c)
    for (let i = 0; i < data.length; i++) mono[i] += data[i] / audio.numberOfChannels
  }
  return base64(wave([pcmBytes(mono)], asrSampleRate))
}
