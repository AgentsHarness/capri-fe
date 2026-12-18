import micUrl from './agentMic.worklet.js?url&no-inline'

export function pcmBytes(samples: Float32Array) {
  const bytes = new Uint8Array(samples.length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768))), true)
  }
  return bytes
}

export function base64(bytes: Uint8Array) {
  const chunks = []
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)))
  return btoa(chunks.join(''))
}

export function fromBase64(value: string) {
  const binary = atob(value)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export function encodePCM(samples: Float32Array, sampleRate: number) {
  return { data: base64(pcmBytes(samples)), sampleRate, numChannels: 1 }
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

export function decodePCM(chunk: unknown) {
  const pcm = readPCM(chunk)
  if (!pcm) return
  const { bytes, numChannels, sampleRate } = pcm
  const samples = bytes.length / (2 * numChannels)
  const channels = Array.from({ length: numChannels }, () => new Float32Array(samples))
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < samples; i++) {
    for (let c = 0; c < numChannels; c++) channels[c][i] = view.getInt16((i * numChannels + c) * 2, true) / 32768
  }
  return { channels, sampleRate, samples }
}

export function playPCM(context: AudioContext, audio: unknown, next: number) {
  const chunk = decodePCM(audio)
  if (!chunk) return next
  const buffer = context.createBuffer(chunk.channels.length, chunk.samples, chunk.sampleRate)
  chunk.channels.forEach((data, index) => buffer.copyToChannel(data, index))
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)
  const start = Math.max(context.currentTime, next)
  source.start(start)
  return start + buffer.duration
}

/** Microphone access starts on a click. Aborting also releases tracks if the
 * user answers the browser permission prompt after this view was closed. */
export async function capturePCM(signal: AbortSignal, send: (data: Float32Array, rate: number) => Promise<void>, failed: (error: unknown) => void, sampleRate = 24000) {
  signal.throwIfAborted()
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('此浏览器或连接无法使用麦克风')
  const context = new AudioContext({ sampleRate })
  let media: MediaStream | undefined
  const release = () => {
    signal.removeEventListener('abort', release)
    media?.getTracks().forEach(track => track.stop())
    media = undefined
    if (context.state !== 'closed') void context.close().catch(() => {})
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    await context.audioWorklet.addModule(micUrl)
    signal.throwIfAborted()
    media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true } })
    signal.throwIfAborted()
    const input = context.createMediaStreamSource(media)
    const processor = new AudioWorkletNode(context, 'agent-mic')
    let queue = Promise.resolve()
    let pending = 0
    let flushed: (() => void) | undefined
    processor.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (signal.aborted) return
      if (!data) { flushed?.(); return }
      if (pending >= 20) { failed(new Error('音频发送延迟过高，录音已停止')); return }
      pending++
      queue = queue.then(async () => {
        if (!signal.aborted) await send(data, context.sampleRate)
        pending--
      }).catch(failed)
    }
    processor.onprocessorerror = () => failed(new Error('处理麦克风数据失败'))
    media.getAudioTracks()[0].onended = () => failed(new Error('麦克风已断开'))
    input.connect(processor).connect(context.destination)
    await context.resume()
    signal.throwIfAborted()
    return async () => {
      if (signal.aborted) return
      // A suspended or failed worklet may never acknowledge a flush. Bound
      // that wait independently of the in-flight network requests.
      let timer: number | undefined
      try {
        input.disconnect()
        media?.getTracks().forEach(track => track.stop())
        media = undefined
        await new Promise<void>((resolve, reject) => {
          flushed = resolve
          signal.addEventListener('abort', resolveOnAbort, { once: true })
          timer = window.setTimeout(() => reject(new Error('麦克风没有返回最后一段录音，请重新录音')), 3000)
          processor.port.postMessage('flush')
        })
        if (!signal.aborted) await queue
      } finally {
        signal.removeEventListener('abort', resolveOnAbort)
        window.clearTimeout(timer)
        release()
      }
      function resolveOnAbort() { flushed?.() }
    }
  } catch (err) {
    release()
    throw err
  }
}
