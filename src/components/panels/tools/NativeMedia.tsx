import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Mic, Square } from 'lucide-react'
import { usePreviewUrl } from '../../../hooks/usePreviewUrl'
import { base64, capturePCM, fromBase64, pcmBytes, wave } from '../../../lib/agentAudio'
import { asrSampleRate, maxSamples, transcribeFile, type NativeFile } from '../../../lib/nativeMedia'

export function NativeMedia({ file }: { file: NativeFile }) {
  const src = usePreviewUrl(file.blob)
  if (!src) return null
  return (
    <div className="my-2 min-w-0 rounded-md bg-gn-bg-dark p-2">
      {file.blob.type.startsWith('image/') && <img className="mx-auto max-h-[55dvh] max-w-full object-contain" src={src} alt={file.name} />}
      {file.blob.type.startsWith('audio/') && <audio controls className="w-full" src={src} />}
      <a className="mt-1 flex items-center gap-2 text-gn-cyan" href={src} download={file.name}>
        <Download size={14} /><span className="truncate">{file.name}</span>
      </a>
    </div>
  )
}

type Capture = { controller: AbortController; finish?: () => Promise<void> }
export function RecordingInput({ value, update }: { value: string; update: (data: string) => void }) {
  const capture = useRef<Capture | null>(null)
  const [state, setState] = useState<'idle' | 'opening' | 'recording' | 'processing'>('idle')
  const [seconds, setSeconds] = useState(0)
  const [error, setError] = useState('')
  const preview = useMemo(() => value ? new Blob([fromBase64(value)], { type: 'audio/wav' }) : undefined, [value])
  const url = usePreviewUrl(preview)
  useEffect(() => () => capture.current?.controller.abort(), [])
  const release = (err?: unknown) => {
    capture.current?.controller.abort()
    capture.current = null
    setState('idle')
    if (err) setError(err instanceof Error ? err.message : String(err))
  }
  const start = async (file?: File) => {
    if (capture.current) return
    const controller = new AbortController()
    const { signal } = controller
    capture.current = { controller }
    setError('')
    update('')
    setSeconds(0)
    try {
      if (file) {
        setState('processing')
        const data = await transcribeFile(file)
        if (!signal.aborted) { update(data); release() }
        return
      }
      setState('opening')
      let count = 0
      const parts: Uint8Array[] = []
      const finish = await capturePCM(signal, async (samples, rate) => {
        if (rate !== asrSampleRate) throw new Error('当前浏览器无法以 16 kHz 录音')
        const chunk = samples.subarray(0, maxSamples - count)
        parts.push(pcmBytes(chunk))
        count += chunk.length
        setSeconds(Math.floor(count / rate))
        if (count === maxSamples) {
          update(base64(wave(parts, rate)))
          release()
        }
      }, err => { if (!signal.aborted) release(err) }, asrSampleRate)
      if (signal.aborted) return
      capture.current = { controller, finish: async () => {
        setState('processing')
        try {
          await finish()
          if (!signal.aborted) {
            update(base64(wave(parts, asrSampleRate)))
            release()
          }
        } catch (err) { if (!signal.aborted) release(err) }
      } }
      setState('recording')
    } catch (err) { if (!signal.aborted) release(err) }
  }
  return (
    <div className="col-span-full space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="flex items-center gap-1 text-gn-cyan" disabled={state === 'processing'}
          onClick={() => {
            if (!capture.current) void start()
            else if (capture.current.finish) void capture.current.finish()
            else release()
          }}>
          {state === 'recording' ? <Square size={14} /> : <Mic size={14} />}
          {{ idle: '开始录音', recording: '停止录音 · ' + seconds + ' s', opening: '取消录音', processing: '处理中…' }[state]}
        </button>
        <label className="cursor-pointer text-gn-cyan">选择 WAV 文件
          <input type="file" accept=".wav,audio/wav" className="sr-only" disabled={state !== 'idle'} onChange={event => {
            const file = event.currentTarget.files?.[0]
            event.currentTarget.value = ''
            if (file) void start(file)
          }} />
        </label>
        <span className="text-gn-muted">最长 90 秒</span>
      </div>
      {url && <audio src={url} className="w-full" controls />}
      {error && <p role="alert" className="break-words text-gn-red">{error}</p>}
    </div>
  )
}
