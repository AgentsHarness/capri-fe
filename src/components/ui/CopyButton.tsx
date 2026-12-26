import { useEffect, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { usePane } from '../../hooks/usePane'

/** 复制按钮：成功后短暂显示「已复制」。 */
export function CopyButton({
  text,
  label = '复制',
  className = '',
}: {
  text: string
  label?: string
  className?: string
}) {
  const { pushToast } = usePane()
  const [done, setDone] = useState(false)
  useEffect(() => {
    if (!done) return
    const t = setTimeout(() => setDone(false), 1500)
    return () => clearTimeout(t)
  }, [done])
  return (
    <button
      type="button"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setDone(true)
        } catch {
          pushToast('复制失败：浏览器拒绝了剪贴板访问', { type: 'warning' })
        }
      }}
      className={`inline-flex min-h-7 shrink-0 items-center gap-1 rounded px-2 py-1 text-[11px] text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg ${className}`}
      title={done ? '已复制' : `复制${label === '复制' ? '' : label}`}
    >
      {done ? <Check size={12} strokeWidth={2.5} /> : <Copy size={12} strokeWidth={2.5} />}
      {done ? '已复制' : label}
    </button>
  )
}
