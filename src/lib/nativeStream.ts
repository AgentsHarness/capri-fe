import { isJsonObject } from '../api/rpc/core'

export type StreamHandle = { streamId: string; kind: string; label?: string; active?: boolean }
type TranscriptLine = { seq: number; role: string; text: string; done: boolean }
export type StreamSnapshot = StreamHandle & {
  active: boolean
  sequence: number
  output?: string
  events: Record<string, unknown>[]
  transcript?: TranscriptLine[]
  error?: string
  result?: unknown
}

// Codex emits the same text on both item/transcript/delta and transcript/delta.
// Only the flat stream carries the speaker and the final corrected text.
function appendTranscript(rows: TranscriptLine[], seq: number, event: unknown, data: unknown) {
  if (event !== 'transcript/delta' && event !== 'transcript/done') return
  if (!isJsonObject(data) || typeof data.role !== 'string') return
  const done = event === 'transcript/done'
  const part = done ? data.text : data.delta
  if (typeof part !== 'string') return
  const last = rows.at(-1)
  const current = last?.role === data.role && !last.done ? rows.pop() : undefined
  const text = done ? part : (current?.text ?? '') + part
  if (text) rows.push({ seq: current?.seq ?? seq, role: data.role, text: text.slice(-16384), done })
  if (rows.length > 48) rows.shift()
}

export function isStreamHandle(value: unknown): value is StreamHandle {
  return isJsonObject(value) && typeof value.streamId === 'string' && value.streamId.length > 0 &&
    typeof value.kind === 'string' && (value.label == null || typeof value.label === 'string')
}

export function streamUpdate(handle: StreamHandle, previous: StreamSnapshot | undefined, value: unknown) {
  if (!isJsonObject(value) || value.kind !== handle.kind || value.streamId !== handle.streamId || typeof value.active !== 'boolean') {
    throw new Error('返回的操作与当前会话不匹配')
  }
  if (previous && (previous.streamId !== handle.streamId || previous.kind !== handle.kind)) {
    throw new Error('操作已切换，请重新读取')
  }
  const after = previous?.sequence ?? 0
  const incoming = Array.isArray(value.events) ? value.events.filter(isJsonObject) : []
  const sequence = value.sequence ?? after
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < after) {
    throw new Error('操作事件序号无效，请重新读取')
  }
  const audio: unknown[] = []
  const events = [...(previous?.events ?? [])]
  const transcript = handle.kind === 'realtime' ? [...(previous?.transcript ?? [])] : undefined
  let error = typeof value.error === 'string' ? value.error : transcript && previous?.error
  const skip = (count: number) => {
    events.push({ skipped: count })
    const tail = transcript?.at(-1)
    if (transcript && tail && !tail.done) transcript[transcript.length - 1] = { ...tail, done: true }
  }
  let last = after
  for (const event of incoming) {
    if (typeof event.seq !== 'number' || !Number.isSafeInteger(event.seq) || event.seq <= last || event.seq > sequence) continue
    if (event.seq > last + 1) skip(event.seq - last - 1)
    last = event.seq
    if (transcript) {
      appendTranscript(transcript, last, event.event, event.data)
      if (event.event === 'error' && isJsonObject(event.data) && typeof event.data.message === 'string') error = event.data.message
    }
    if (isJsonObject(event.data) && event.data.audio) audio.push(event.data.audio)
    else events.push(event)
  }
  if (last < sequence) skip(sequence - last)
  const state: StreamSnapshot = {
    ...handle, active: value.active, sequence, events: events.slice(-128),
    label: typeof value.label === 'string' ? value.label : handle.label,
    output: typeof value.output === 'string' ? value.output : undefined,
    transcript, error,
    result: value.result,
  }
  return { state, audio }
}
