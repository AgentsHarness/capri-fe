import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { codexImage } from '../../../api/rpc/native/codex'
import { streamControls as codexControls } from '../../../api/rpc/native/codexStreams'
import { panelControls, terminalControls } from '../../../api/rpc/native/dsh'
import type { NativeAction, StreamControls } from '../../../api/rpc/native/forms'
import { grokTerminalControls } from '../../../api/rpc/native/grok'
import { piDisplay } from '../../../api/rpc/native/pi'
import { capturePCM, encodePCM, playPCM } from '../../../lib/agentAudio'
import { codexImageRefs } from '../../../lib/nativeMedia'
import { isStreamHandle, streamUpdate, type StreamHandle, type StreamSnapshot } from '../../../lib/nativeStream'
import { useChatStore } from '../../../store/chat'
import { nativeAllowed, runNative } from '../../../store/chat/native'
import { hasPendingInteraction } from '../../../store/chat/pending'
import { Ansi } from '../../ui/Ansi'
import { ConfirmButton } from '../../ui/ConfirmButton'
import { NativeResult, PiDisplay } from './NativeResult'

function VoiceCapture({ scope, streamId, action }: { scope: string; streamId: string; action: NativeAction }) {
  const recording = useRef<AbortController | null>(null)
  const finish = useRef<() => Promise<void>>(undefined)
  const [status, setStatus] = useState<'idle' | 'opening' | 'listening' | 'sending'>('idle')
  const [error, setError] = useState('')
  useEffect(() => () => recording.current?.abort(), [])
  const toggle = async () => {
    const active = recording.current
    if (active) {
      if (finish.current) {
        setStatus('sending')
        try { await finish.current() } catch (err) {
          if (!active.signal.aborted) setError(err instanceof Error ? err.message : String(err))
        }
      }
      if (recording.current !== active) return
      active.abort()
      recording.current = null
      setStatus('idle')
      return
    }
    const controller = new AbortController()
    recording.current = controller
    finish.current = undefined
    setError('')
    setStatus('opening')
    const failed = (err: unknown) => {
      if (controller.signal.aborted) return
      controller.abort()
      recording.current = null
      setStatus('idle')
      setError(err instanceof Error ? err.message : String(err))
    }
    try {
      const flush = await capturePCM(controller.signal, async (samples, rate) => {
        const audio = JSON.stringify(encodePCM(samples, rate))
        await runNative(scope, action, { streamId, audio }, controller.signal)
      }, failed)
      if (!controller.signal.aborted) {
        finish.current = flush
        setStatus('listening')
      }
    } catch (err) { failed(err) }
  }
  return <>
    <button type="button" className="text-gn-cyan aria-pressed:text-gn-red" disabled={status === 'sending'}
      aria-pressed={status === 'listening'} onClick={() => void toggle()}>
      {{ idle: '开启麦克风', opening: '取消录音', listening: '正在发送 · 停止录音', sending: '发送中…' }[status]}
    </button>
    {error && <p role="alert" className="text-gn-red">{error}</p>}
  </>
}

function Transcript({ lines }: { lines: NonNullable<StreamSnapshot['transcript']> }) {
  const pane = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    if (pane.current && follow.current) pane.current.scrollTop = pane.current.scrollHeight
  }, [lines])
  return <div ref={pane} role="log" aria-label="实时转写" className="mb-2 max-h-44 space-y-1.5 overflow-y-auto break-words"
    onScroll={({ currentTarget: node }) => { follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 10 }}>
    {lines.map(line => <p key={line.seq} className="whitespace-pre-wrap [overflow-wrap:anywhere]">
      <span className="mr-2 text-gn-muted">{line.role === 'user' ? '你' : line.role === 'assistant' ? 'Codex' : line.role}</span>
      {line.text}
    </p>)}
  </div>
}

function StreamView({ scope, handle, controls }: { scope: string; handle: StreamHandle; controls: StreamControls }) {
  const [snapshot, setSnapshot] = useState<StreamSnapshot>()
  const last = useRef<StreamSnapshot>(undefined)
  const [text, setText] = useState('')
  const [pending, setPending] = useState<NativeAction>()
  const busy = !!pending
  const stopping = pending === controls.stop
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const [retry, setRetry] = useState(0)
  const [closed, setClosed] = useState(false)
  const [playing, setPlaying] = useState(false)
  const [showEvents, setShowEvents] = useState(false)
  const speaker = useRef<AudioContext | null>(null)
  const playAt = useRef(0)
  const { streamId, kind } = handle
  const writable = useChatStore(s => nativeAllowed(s, controls.stop))
  const canRead = useChatStore(s => nativeAllowed(s, controls.read))
  const responding = useChatStore(hasPendingInteraction)
  const active = !closed && (snapshot?.active ?? handle.active ?? true)
  useEffect(() => {
    if (responding || !active) setPlaying(false)
    return () => {
      void speaker.current?.close()
      speaker.current = null
      playAt.current = 0
    }
  }, [responding, active])
  useEffect(() => {
    // A stream can disappear as soon as the Agent starts processing a stop.
    if (!canRead || closed || stopping) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined
    const poll = async () => {
      try {
        const data = await runNative(scope, controls.read, { streamId, after: String(last.current?.sequence ?? 0) }, signal)
        if (signal.aborted) return
        const { state, audio } = streamUpdate(handle, last.current, data)
        last.current = state
        setSnapshot(state)
        setReadError('')
        if (speaker.current) for (const chunk of audio) playAt.current = playPCM(speaker.current, chunk, playAt.current)
        if (state.active) timer = window.setTimeout(poll, kind === 'realtime' ? 180 : 800)
      } catch (err) {
        if (!signal.aborted) setReadError(err instanceof Error ? err.message : String(err))
      }
    }
    void poll()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [scope, handle, kind, streamId, controls, retry, canRead, closed, stopping])
  const send = async (action: NativeAction) => {
    if (busy) return
    setPending(action)
    setError('')
    try {
      await runNative(scope, action, { streamId, text, newline: true })
      setText('')
      // Realtime stop completes synchronously. Once Codex writes the rollout,
      // an idle peer may be replaced and its stream ID no longer resolves.
      if (action === controls.stop && ['terminal', 'panelTerminal', 'grokPty', 'realtime'].includes(kind)) {
        setClosed(true)
        setReadError('')
        return
      }
      setRetry(n => n + 1)
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setPending(undefined) }
  }
  const toggleAudio = async () => {
    try {
      if (speaker.current) {
        void speaker.current.close()
        speaker.current = null
        playAt.current = 0
        setPlaying(false)
      } else {
        const context = new AudioContext()
        speaker.current = context
        await context.resume()
        if (speaker.current === context) setPlaying(true)
      }
    } catch (err) {
      void speaker.current?.close()
      speaker.current = null
      setPlaying(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }
  return (
    <section className="mt-3 min-w-0 rounded-lg bg-gn-bg-dark p-3">
      <div className="mb-2 flex flex-wrap items-center gap-3">
        <span role="status" className={active ? 'text-gn-green' : 'text-gn-muted'}>{active ? '运行中' : '已结束'}</span>
        <code className="select-all break-all text-gn-muted">{streamId}</code>
        {active && kind === 'realtime' && <button type="button" className="text-gn-cyan" onClick={() => void toggleAudio()}>{playing ? '关闭声音' : '播放声音'}</button>}
        {active && !stopping && writable && !responding && !readError && controls.audio && <VoiceCapture scope={scope} streamId={streamId} action={controls.audio} />}
        {active && writable && <ConfirmButton type="button" className="ml-auto text-gn-red" action={controls.stop.title}
          message={controls.stop.confirm ?? '确定' + controls.stop.title + '？'} disabled={busy} onConfirm={() => void send(controls.stop)}>{controls.stop.title}</ConfirmButton>}
      </div>
      {snapshot?.output && <pre className="my-2 max-h-72 overflow-auto whitespace-pre-wrap break-all bg-gn-bg-base p-2 font-mono"><Ansi text={snapshot.output} /></pre>}
      {!!snapshot?.transcript?.length && <Transcript lines={snapshot.transcript} />}
      {active && writable && controls.input && (
        <form className="flex gap-2" onSubmit={e => { e.preventDefault(); void send(controls.input!) }}>
          <input aria-label={controls.input.title} placeholder={controls.input.title} value={text} onChange={e => setText(e.target.value)} disabled={busy}
            className="min-h-8 min-w-0 flex-1 rounded border border-gn-prompt-border bg-gn-bg-base px-2 outline-none focus:border-gn-cyan" />
          <button type="submit" className="px-2 text-gn-cyan" disabled={busy || (kind === 'realtime' && !text.trim())}>发送</button>
        </form>
      )}
      {(snapshot?.error || error) && <p role="alert" className="mt-2 break-all text-gn-red">{snapshot?.error || error}</p>}
      {readError && <p role="alert" className="mt-2 break-all text-gn-red">{readError} <button type="button" className="text-gn-cyan" onClick={() => setRetry(n => n + 1)}>重试</button></p>}
      {!!snapshot?.events.length && kind === 'realtime' && <button type="button" aria-expanded={showEvents}
        className="mt-2 text-gn-cyan" onClick={() => setShowEvents(v => !v)}>{showEvents ? '收起原始事件' : '查看原始事件'}</button>}
      {!!snapshot?.events.length && (kind !== 'realtime' || showEvents) && <NativeResult value={snapshot.events} />}
      {snapshot?.result != null && <NativeResult value={snapshot.result} />}
    </section>
  )
}

const dshControls = { terminal: terminalControls, panelTerminal: panelControls }

function TurnImages({ value, scope }: { value: unknown; scope: string }) {
  const images = useMemo(() => codexImageRefs(value), [value])
  const [selected, setSelected] = useState<Record<string, string>>()
  const [preview, setPreview] = useState<unknown>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!selected) return
    const controller = new AbortController()
    const { signal } = controller
    runNative(scope, codexImage, selected, signal).then(result => {
      if (!signal.aborted) setPreview(result)
    }, err => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : String(err))
    })
    return () => controller.abort()
  }, [scope, selected])
  if (!images.length) return null
  return <div className="my-2">
    <div className="flex flex-wrap gap-2">
      {images.map((ref, index) => <button key={index} type="button" aria-pressed={ref === selected} title={ref.itemId}
        className="rounded bg-gn-bg-dark px-2 py-1 text-gn-cyan aria-pressed:bg-gn-bg-highlight" onClick={() => {
          setPreview(undefined)
          setError('')
          setSelected(ref === selected ? undefined : ref)
        }}>图片 {index + 1}</button>)}
    </div>
    {error && <p role="alert" className="text-gn-red">{error}</p>}
    {selected && !error && (preview ? <NativeResult value={preview} /> : <p role="status">正在读取图片…</p>)}
  </div>
}

export function OperationResult({ item, value, scope }: { item: NativeAction; value: unknown; scope: string }) {
  const [selected, setSelected] = useState<StreamHandle>()
  if (item === piDisplay) return <PiDisplay scope={scope} value={value} />
  if (item.key === codexImage.key && ['list', 'items', 'read'].includes(item.action ?? '')) {
    return <><TurnImages value={value} scope={scope} /><NativeResult value={value} /></>
  }
  const streamControls: Record<string, StreamControls> | undefined = item.key.startsWith('codex.') ? codexControls
    : item.key === 'grok.terminal' || item.key === 'grok.terminal.manage' ? grokTerminalControls
    : item.key === 'dsh.terminal' || item.key === 'dsh.terminal.manage' ? dshControls : undefined
  if (!streamControls || (!item.transient && !Object.values(streamControls).some(c => c.read === item))) {
    return <NativeResult value={value} filename={item.filename} />
  }
  const rows = Array.isArray(value) ? value.filter(isStreamHandle).filter(row => Object.hasOwn(streamControls, row.kind) && streamControls[row.kind].read === item) : []
  const current = isStreamHandle(value) ? value : selected
  const controls = current && Object.hasOwn(streamControls, current.kind) ? streamControls[current.kind] : undefined
  if (!rows.length && !controls) return <NativeResult value={value} />
  return <>
    {rows.length > 0 && <div className="mt-2 grid gap-1">
      {rows.map(row => <button type="button" key={row.streamId} aria-pressed={selected === row}
        className="flex min-w-0 items-center gap-2 rounded-md p-2 text-left hover:bg-gn-bg-dark aria-pressed:bg-gn-bg-highlight"
        onClick={() => setSelected(row)}>
        <span className={row.active ? 'text-gn-green' : 'text-gn-muted'}>{row.active ? '运行中' : '已结束'}</span>
        <span className="flex-1 truncate">{row.label || row.kind}</span>
        <code className="max-w-[50%] truncate text-gn-muted">{row.streamId}</code>
      </button>)}
    </div>}
    {current && controls && <StreamView key={current.streamId} scope={scope} handle={current} controls={controls} />}
  </>
}
