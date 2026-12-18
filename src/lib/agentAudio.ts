export function fromBase64(value: string) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function wave(parts: Uint8Array[], sampleRate: number, channels = 1) {
  const size = parts.reduce((n, part) => n + part.byteLength, 0)
  if (!size || size % (2 * channels)) throw new Error('缺少完整的录音数据')
  const bytes = new Uint8Array(44 + size)
  const view = new DataView(bytes.buffer)
  const ascii = (at: number, text: string) => bytes.set(new TextEncoder().encode(text), at)
  ascii(0, 'RIFF')
  view.setUint32(4, size + 36, true)
  ascii(8, 'WAVEfmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  ascii(36, 'data')
  view.setUint32(40, size, true)
  let offset = 44
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.byteLength
  }
  return bytes
}

export function readPCM(chunk: unknown) {
  if (chunk == null || typeof chunk !== 'object') return
  const { data, sampleRate, numChannels } = chunk as Record<string, unknown>
  if (typeof data !== 'string' || typeof sampleRate !== 'number' || typeof numChannels !== 'number' ||
      !Number.isInteger(numChannels) || numChannels < 1 || numChannels > 8 ||
      !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 192000) return
  let bytes: Uint8Array
  try { bytes = fromBase64(data) } catch { return }
  if (!bytes.length || bytes.length % (2 * numChannels)) return
  return { bytes, numChannels, sampleRate }
}
