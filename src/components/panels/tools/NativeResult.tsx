import { useMemo, useState } from 'react'
import { Copy, Download } from 'lucide-react'
import { readPiDisplay } from '../../../api/rpc/native/pi'
import { nativeOutcome } from '../../../lib/nativeFields'
import { nativeMedia } from '../../../lib/nativeMedia'
import { safeHttpUrl } from '../../../lib/mcpElicit'
import { insertPiDraft } from '../../../store/chat/native'
import { pushToast } from '../../../store/toast'
import { Ansi } from '../../ui/Ansi'
import { NativeMedia } from './NativeMedia'

export function PiDisplay({ scope, value }: { scope: string; value: unknown }) {
  const display = readPiDisplay(value)
  if (!display) return <NativeResult value={value} />
  const { status, title, widgets, notices, editor } = display
  if (!title && !editor && !status.length && !widgets.length && !notices.length) {
    return <p role="status" className="mt-3 text-gn-muted">当前没有扩展内容</p>
  }
  const blocks = (below: boolean) => widgets.filter(item => item.below === below).map(item => (
    <div key={item.key} className="rounded bg-gn-bg-base p-2">
      <p className="text-gn-muted">{item.key}</p>
      <Ansi text={item.text} className="whitespace-pre-wrap font-mono" />
    </div>
  ))
  return <div className="mt-3 space-y-2 [overflow-wrap:anywhere]">
    {title && <strong><Ansi text={title} /></strong>}
    {status.map(item => <p key={item.key}><span className="mr-2 text-gn-muted">{item.key}</span><Ansi text={item.text} /></p>)}
    {blocks(false)}
    {editor && <div className="rounded border border-gn-prompt-border p-2">
      <pre className="whitespace-pre-wrap">{editor}</pre>
      <button type="button" className="mt-2 text-gn-cyan" onClick={() => insertPiDraft(scope, editor)}>放入输入框</button>
    </div>}
    {blocks(true)}
    {notices.map((item, index) => <p key={index} className={item.error ? 'text-gn-red' : 'text-gn-fg2'}><Ansi text={item.message} /></p>)}
  </div>
}

function TextValue({ value }: { value: unknown }) {
  if (typeof value === 'boolean') return <span className={value ? 'text-gn-green' : 'text-gn-muted'}>{value ? '是' : '否'}</span>
  if (value == null) return <span className="text-gn-muted">—</span>
  const text = String(value)
  const link = /^https?:\/\/[^\s]+$/i.test(text) && safeHttpUrl(text)
  if (link) {
    return <a className="break-all text-gn-cyan underline" href={link} target="_blank" rel="noopener noreferrer">{text}</a>
  }
  return <span className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">{text}</span>
}

function Nested({ name, data, level }: { name: string; data: object; level: number }) {
  const items = Object.keys(data)
  const title = ['title', 'name', 'label', 'event', 'id', 'path', 'text'].map(key => Reflect.get(data, key)).find(v => typeof v === 'string')
  const [open, setOpen] = useState(level === 0 && items.length <= 10 && !title)
  return (
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)} className="min-w-0 rounded bg-gn-bg-base px-2 py-1.5">
      <summary className="cursor-pointer truncate text-gn-fg2" title={title}>
        <span className="mr-2 text-gn-muted">{name}</span>{' '}{title || items.length + ' 项'}
      </summary>
      {open && <ResultFields value={data} level={level + 1} />}
    </details>
  )
}

function ResultFields({ value, level }: { value: object; level: number }) {
  const [count, setCount] = useState(40)
  const entries = Object.entries(value)
  if (!entries.length) return <p className="text-gn-muted">暂无条目</p>
  return (
    <dl className="mt-2 space-y-1.5">
      {entries.slice(0, count).map(([key, item]) => {
        const name = Array.isArray(value) ? String(Number(key) + 1) : key
        if (item && typeof item === 'object') return <Nested key={key} data={item} level={level} name={name} />
        return <div key={key} className="grid min-w-0 grid-cols-[minmax(60px,28%)_1fr] gap-2 px-1">
          <dt className="break-words text-gn-muted">{name}</dt>
          <dd className="min-w-0"><TextValue value={item} /></dd>
        </div>
      })}
      {entries.length > count && <button type="button" className="px-1 py-2 text-gn-cyan" onClick={() => setCount(v => v + 40)}>显示更多</button>}
    </dl>
  )
}

export function NativeResult({ value, filename }: { value: unknown; filename?: string }) {
  const [raw, setRaw] = useState(false)
  const media = useMemo(() => nativeMedia(value), [value])
  if (media) return <>
    {media.files.map((file, index) => <NativeMedia key={index} file={file} />)}
    {media.metadata != null && <NativeResult value={media.metadata} />}
  </>
  const structured = !!value && typeof value === 'object'
  const outcome = nativeOutcome(value)
  const output = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  if (!output || output === '{}' || value == null) return <p role="status" className="py-3 text-gn-green">操作完成</p>
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(output)
      pushToast('结果已复制', { type: 'success' })
    } catch { pushToast('复制失败，请手动选择内容') }
  }
  const download = () => {
    const link = document.createElement('a')
    const url = URL.createObjectURL(new Blob([output], { type: 'application/octet-stream' }))
    link.download = filename || (structured ? 'result.json' : 'result.txt')
    link.href = url
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return (
    <section className="mt-3 min-w-0 rounded-lg border border-gn-prompt-border/70 bg-gn-bg-dark p-3 text-[12px]">
      <div className="mb-2 flex flex-wrap items-center gap-3 text-gn-muted">
        {outcome?.error
          ? <span className="mr-auto text-gn-red" role="alert">{outcome.text}</span>
          : <span className="mr-auto" role="status">{outcome?.text ?? '执行结果'}</span>}
        {structured && <button type="button" onClick={() => setRaw(!raw)} className="text-gn-cyan">{raw ? '查看字段' : 'JSON'}</button>}
        <button type="button" onClick={() => void copy()} className="flex items-center gap-1 hover:text-gn-fg"><Copy size={12} />复制</button>
        <button type="button" onClick={download} className="flex items-center gap-1 hover:text-gn-fg"><Download size={12} />下载</button>
      </div>
      {structured && !raw ? <ResultFields value={value} level={0} /> : <div className="font-mono"><TextValue value={output} /></div>}
    </section>
  )
}
