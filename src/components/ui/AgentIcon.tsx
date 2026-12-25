import { Bot } from 'lucide-react'
import { codex, deepseek, grok, opencode, pi } from '../../assets/agents/paths'

const marks = new Map([
  ['agy', { name: 'Antigravity CLI', scale: 1, glyph: <path d="M1 18C7 18 6 4 12 4s5 14 11 14v2c-7 0-8-9-11-9s-4 9-11 9Z" /> }],
  ['codex', { name: 'Codex', scale: 0.9, glyph: <path d={codex} /> }],
  ['dsh', { name: 'DeepSeek Harness', scale: 1.1, glyph: <path d={deepseek} /> }],
  ['grok', {
    name: 'Grok Build', scale: 1.1,
    glyph: <path d={grok} stroke="currentColor" strokeWidth={0.6} strokeLinejoin="round" />,
  }],
  ['opencode', { name: 'OpenCode', scale: 0.9, glyph: <path d={opencode} /> }],
  ['pi', { name: 'Pi', scale: 0.84, glyph: <path d={pi} shapeRendering="crispEdges" /> }],
])

/** 单独显示时提供名称和悬停提示，旁边已有文字时只作装饰。 */
export function AgentIcon({ id, name, standalone = false, size = 14 }: {
  id?: string
  name?: string
  standalone?: boolean
  size?: number
}) {
  // 性能面板的进程列表只返回显示名。
  const mark = id ? marks.get(id) : Array.from(marks.values()).find(item => item.name === name)
  const label = standalone ? name?.trim() || mark?.name || id : undefined
  // 固定外层占位，只按图形的留白和笔画粗细调整内层尺寸。
  const glyphSize = Math.round(size * (mark?.scale ?? 1))
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center align-middle text-gn-fg2"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={!label}
      title={label}
      style={{ width: size, height: size }}
    >
      {mark ? (
        <svg
          aria-hidden
          className="shrink-0"
          width={glyphSize}
          height={glyphSize}
          viewBox="0 0 24 24"
          fill="currentColor"
          fillRule="evenodd"
        >
          {mark.glyph}
        </svg>
      ) : <Bot size={size} aria-hidden />}
    </span>
  )
}
