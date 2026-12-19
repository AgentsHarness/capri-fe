import { usePane } from '../../hooks/usePane'
import { Check, Copy } from 'lucide-react'
import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { copyMessage } from '../../lib/copyMessage'
import { useCodexTheme } from '../../store/theme'
import { PromptTime } from './PromptTime'

export function MessageFooter({ ts, children }: { ts?: number; children: ReactNode }) {
  return (
    <div className="gn-message-footer" onClick={event => event.stopPropagation()}>
      {children}
      <PromptTime ts={ts} footer />
    </div>
  )
}

export function MessageCopyButton({ text, markdown }: {
  text: string
  markdown?: RefObject<HTMLElement | null>
}) {
  const { pushToast } = usePane()
  const codex = useCodexTheme()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    if (copied) return
    try {
      await copyMessage(text, markdown?.current)
      setCopied(true)
    } catch {
      pushToast('复制失败，请选中文字手动复制')
    }
  }
  const Icon = copied ? Check : Copy
  const label = copied ? '已复制' : '复制'
  return (
    <button
      type="button"
      aria-label={label}
      aria-disabled={copied}
      disabled={!codex && copied}
      title={copied ? label : markdown ? '复制消息（原文 + 格式化后）' : '复制消息'}
      className={codex ? 'gn-message-action' : 'inline-flex h-6 items-center gap-1 rounded border border-transparent px-1.5 text-[11px] text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg aria-disabled:text-gn-teal'}
      onClick={copy}
    >
      <Icon size={codex ? 14 : 11} strokeWidth={copied ? 2.5 : 1.8} aria-hidden />
      {!codex && label}
    </button>
  )
}
