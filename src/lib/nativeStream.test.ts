import { afterEach, expect, it, vi } from 'vitest'
import { base64, capturePCM, decodePCM, encodePCM, fromBase64, pcmBytes, wave } from './agentAudio'
import { codexImageRefs, fileReadResult, nativeMedia } from './nativeMedia'
import { SESSION_PATH } from '../api/types/session.generated'
import { streamUpdate } from './nativeStream'
import { fieldSuggestions, nativeOutcome } from './nativeFields'
import { mcpResult } from './mcpPanel'

it('distinguishes a partial feedback submission and a failed DSH decision from a successful RPC', () => {
  expect(nativeOutcome({ success: true, outcome: 'local_only' })?.error).toBe(true)
  const accepted = { submitted: true, outcome: 'submitted' }
  expect(nativeOutcome({ ...accepted, traceUploaded: false })?.error).toBe(true)
  expect(nativeOutcome({ ...accepted, traceUploaded: true })?.error).toBe(false)
  expect(nativeOutcome({ status: 'settled', decision: { phase: 'failed' } })?.error).toBe(true)
})

it('merges realtime speech across polls, ignoring the duplicate item stream and replacing partial text on completion', () => {
  const handle = { kind: 'realtime', streamId: 'voice', active: true }
  const first = streamUpdate(handle, undefined, { ...handle, sequence: 3, events: [
    { seq: 1, event: 'item/transcript/delta', data: { delta: 'hello', itemId: 'item' } },
    { seq: 2, event: 'transcript/delta', data: { delta: 'hello', role: 'assistant' } },
    { seq: 3, event: 'transcript/delta', data: { delta: ' again', role: 'assistant' } },
  ] }).state
  const second = streamUpdate(handle, first, { ...handle, sequence: 7, events: [
    { seq: 3, event: 'transcript/delta', data: { delta: ' again', role: 'assistant' } },
    { seq: 4, event: 'transcript/done', data: { text: 'Hello again!', role: 'assistant' } },
    { seq: 5, event: 'transcript/delta', data: { delta: 'Second', role: 'assistant' } },
    { seq: 6, event: 'transcript/done', data: { text: 'Goodbye', role: 'user' } },
    { seq: 7, event: 'error', data: { message: 'device disconnected' } },
  ] }).state
  expect(first.transcript?.map(row => row.text)).toEqual(['hello again'])
  expect(second.transcript?.map(row => [row.role, row.text])).toEqual([
    ['assistant', 'Hello again!'], ['assistant', 'Second'], ['user', 'Goodbye'],
  ])
  expect(second.error).toBe('device disconnected')
  expect(second.events).toHaveLength(7)
  const next = streamUpdate(handle, second, { ...handle, sequence: 7, events: [] }).state
  expect(next.error).toBe('device disconnected')
})

it('rejects another stream, deduplicates audio and exposes missing events before, within and after a page', () => {
  const handle = { kind: 'realtime', streamId: 'current' }
  const first = streamUpdate(handle, undefined, { ...handle, active: true, sequence: 6, events: [
    { seq: 2, data: { audio: 'one' } }, { seq: 2, data: { audio: 'duplicate' } },
    { seq: 4, data: { text: 'word' } }, { seq: 7, data: {} },
  ] })
  expect(first.audio).toEqual(['one'])
  expect(first.state.events).toEqual([{ skipped: 1 }, { skipped: 1 }, { seq: 4, data: { text: 'word' } }, { skipped: 2 }])
  const last = streamUpdate(handle, first.state, { ...handle, active: false, sequence: 7, events: [
    { seq: 2, data: { audio: 'one' } }, { seq: 7, data: { audio: 'two' } },
  ] })
  expect(last.audio).toEqual(['two'])
  expect(last.state.active).toBe(false)
  expect(last.state.events).toEqual(first.state.events)
  expect(() => streamUpdate(handle, last.state, { ...handle, active: true, sequence: -1 })).toThrow()
  expect(() => streamUpdate(handle, first.state, { ...handle, active: true, streamId: 'other' })).toThrow()
})

it('suggests visible identifiers while keeping OAuth URLs and credential containers out of later forms', () => {
  const hints = fieldSuggestions({ nextCursor: 'next', rows: [
    { name: 'visible', url: 'https://example.test/repository' },
    { serverName: 'echo', url: 'https://example.test/login?code=private', credential: { id: 'private' } },
    { url: 'https://example.test/login', loginId: 'private' },
    { url: 'https://alice@example.test/', env: [{ name: 'private' }] },
    { environmentId: 'cloud-1', environmentVariables: [{ id: 'private' }] },
  ] })
  expect(hints.get('environmentId')).toEqual(['cloud-1'])
  expect(hints.get('server')).toEqual(['echo'])
  expect(hints.get('cursor')).toEqual(['next'])
  expect(hints.get('url')).toEqual(['https://example.test/repository'])
  expect(JSON.stringify([...hints])).not.toContain('private')
})

it('keeps project, section, turn and queue suggestions separate from nested IDs', () => {
  const hints = fieldSuggestions({ data: [
    { id: 'project', name: 'work', roots: [{ path: '/work' }] },
    { id: 'section', name: 'pinned', appearance: null },
    { id: 'turn', itemsView: 'full', items: [{ id: 'message', type: 'userMessage' }] },
    { id: 'queued', input: [], clientUserMessageId: 'client' },
    { id: 'patch', lineInfo: {}, path: '/work/a', source: { type: 'agentEdit', prompt_index: 0 } },
  ] })
  expect(hints.get('projectId')).toEqual(['project'])
  expect(hints.get('sectionId')).toEqual(['section'])
  expect(hints.get('turnId')).toEqual(['turn'])
  expect(hints.get('queuedSubmissionId')).toEqual(['queued'])
  expect(hints.get('hunkId')).toEqual(['patch'])
  expect(hints.get('promptIndex')).toEqual(['0'])
})

it('offers downloads for binary file reads and marks partial reads as fragments', () => {
  const file = { contentBase64: 'AQID', type: 'image/png', size: 3, content: '' }
  const grok = { path: SESSION_PATH.GrokFSReadFile }
  const codex = { path: SESSION_PATH.CodexFiles, action: 'read' }
  const full = nativeMedia(fileReadResult(grok, { path: 'folder/photo.png' }, file))
  expect(full?.files[0]).toMatchObject({ name: 'photo.png', blob: { type: 'image/png', size: 3 } })
  const part = nativeMedia(fileReadResult(grok, { path: 'photo.png', offset: '2' }, { ...file, size: 8 }))
  expect(part?.files[0]).toMatchObject({ name: 'photo.png.part', blob: { type: 'application/octet-stream' } })
  const raw = { dataBase64: 'BAU=' }
  expect(nativeMedia(fileReadResult(codex, { path: 'D:\\docs\\local.bin' }, raw))?.files[0].name).toBe('local.bin')
  expect(fileReadResult({ ...codex, action: 'stat' }, { path: 'local.bin' }, raw)).toBe(raw)
})

it('downloads the text of a file without JSON quoting and keeps its contents visible', () => {
  const content = '  文件\r\n'
  const codex = { path: SESSION_PATH.CodexFiles, action: 'read' }
  const text = nativeMedia(fileReadResult(codex, { path: 'dir/sample.md' }, { content }))
  expect(text?.files[0]).toMatchObject({ name: 'sample.md', blob: { size: 10 } })
  expect(text?.metadata).toEqual({ content })
  const grok = { path: SESSION_PATH.GrokFSReadFile }
  const file = { content, size: 10 }
  expect(nativeMedia(fileReadResult(grok, { path: 'file.txt' }, file))?.files[0].name).toBe('file.txt')
  const partial = nativeMedia(fileReadResult(grok, { path: 'file.txt' }, { ...file, size: 20 }))
  expect(partial?.files[0].name).toBe('file.txt.part')
  expect(partial?.metadata).toEqual({ content, size: 20 })
  expect(nativeMedia(fileReadResult(codex, { path: 'empty' }, { content: '' }))?.files[0].blob.size).toBe(0)
})

it('reads image positions from turn and item pages without trusting arbitrary tool output or another thread ID', () => {
  const ref = { threadId: 'other', turnId: 'turn', itemId: 'photo', index: 1, sourceKey: 'source' }
  const image = { type: 'image', imageRef: ref }
  const page = { data: [
    { item: { type: 'userMessage', content: [{ type: 'text' }, image] } },
    { items: [{ type: 'imageGeneration', imageRef: { turnId: 'turn-2', itemId: 'new', index: 0 } }] },
    { item: { type: 'mcpToolCall', content: [image] } },
    { item: { type: 'imageGeneration', imageRef: { ...ref, index: -1 } } },
  ] }
  expect(codexImageRefs(page)).toEqual([
    { turnId: 'turn', itemId: 'photo', index: '1', sourceKey: 'source' },
    { turnId: 'turn-2', itemId: 'new', index: '0' },
  ])
})

it('preserves PCM16 channel order, sample counts and downloadable files in mixed responses', () => {
  const samples = new Float32Array([-1, 1, -0.5, 0.5])
  const pcm = { ...encodePCM(samples, 24000), numChannels: 2 }
  const decoded = decodePCM(pcm)!
  expect([...decoded.channels[0]]).toEqual([-1, -0.5])
  expect([...decoded.channels[1]]).toEqual([32767 / 32768, 0.5])
  expect(decodePCM({ ...pcm, numChannels: 3 })).toBeUndefined()
  const bytes = wave([pcmBytes(samples)], 24000, 2)
  const view = new DataView(bytes.buffer)
  expect([view.getUint16(22, true), view.getUint32(24, true), view.getUint32(40, true)]).toEqual([2, 24000, 8])
  expect(nativeMedia({ pcm })?.files[0].blob.size).toBe(52)
  const audio = base64(bytes)
  expect(fromBase64(audio)).toEqual(bytes)
  const data = { content: [{ type: 'text', text: 'kept' }, { type: 'audio', mimeType: 'audio/wav', data: audio }],
    contents: [{ name: '../file.png', mimeType: 'image/png', blob: 'AQI=' }] }
  const result = mcpResult(data)
  expect(result.files.map(f => [f.name, f.blob.type, f.blob.size])).toEqual([['media-1.wav', 'audio/wav', 52], ['file.png', 'image/png', 2]])
  expect(result.text).toContain('kept')
  expect(result.text).not.toContain(audio)
  expect(data.content[1].data).toBe(audio)
  expect(nativeMedia({ media: [{ name: 'unsafe.svg', mime: 'image/svg+xml', base64: 'AQI=' }] })?.files[0].blob.type).toBe('application/octet-stream')
})

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function microphone() {
  const track = { stop: vi.fn() }
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] }
  const getUserMedia = vi.fn(async () => stream)
  const port = { postMessage: vi.fn(), onmessage: (_event: { data: Float32Array | null }) => {} }
  const close = vi.fn(async () => {})
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
  vi.stubGlobal('AudioWorkletNode', class { port = port })
  vi.stubGlobal('AudioContext', class {
    close = close
    sampleRate = 24000
    audioWorklet = { addModule: async () => {} }
    createMediaStreamSource() { return { connect: () => ({ connect: () => {} }), disconnect: () => {} } }
    async resume() {}
  })
  return { port, track, close, stream, getUserMedia }
}

it('releases a microphone granted after the operation panel closes', async () => {
  const { track, getUserMedia, stream } = microphone()
  const controller = new AbortController()
  getUserMedia.mockImplementationOnce(async () => { controller.abort(); return stream })
  await expect(capturePCM(controller.signal, vi.fn(), vi.fn())).rejects.toMatchObject({ name: 'AbortError' })
  expect(track.stop).toHaveBeenCalledOnce()
})

it('sends the partial final buffer in order and releases the device even if the worklet stalls', async () => {
  vi.useFakeTimers()
  const { port, track, close } = microphone()
  const chunks: number[] = []
  const flush = await capturePCM(new AbortController().signal, async data => { chunks.push(...data) }, vi.fn())
  port.onmessage({ data: new Float32Array([1]) })
  const done = flush()
  port.onmessage({ data: new Float32Array([2]) })
  port.onmessage({ data: null })
  await done
  expect(chunks).toEqual([1, 2])
  expect(track.stop).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  const stalled = await capturePCM(new AbortController().signal, vi.fn(), vi.fn())
  const rejection = expect(stalled()).rejects.toThrow()
  await vi.runAllTimersAsync()
  await rejection
  expect(track.stop).toHaveBeenCalledTimes(2)
  expect(close).toHaveBeenCalledTimes(2)
})
