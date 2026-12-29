import { useContext, type ReactElement } from 'react'
import { Diamond, LoaderCircle, Terminal, TriangleAlert } from 'lucide-react'
import { usePane } from '../../hooks/usePane'
import { HostOverviews } from '../../hooks/hostOverviews'
import { sessionActivityKind, type ActivityKind } from '../../store/chat/sessionActivity'

const thinking = (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden>
    <circle cx="2" cy="6" r="1.15" className="animate-pulse [animation-duration:1.2s] [animation-delay:-400ms]" />
    <circle cx="6" cy="6" r="1.15" className="animate-pulse [animation-duration:1.2s] [animation-delay:-200ms]" />
    <circle cx="10" cy="6" r="1.15" className="animate-pulse [animation-duration:1.2s]" />
  </svg>
)
const tool = <Terminal size={13} strokeWidth={2.75} className="animate-pulse [animation-duration:1.2s]" aria-hidden />
const waiting = <LoaderCircle size={12} strokeWidth={2.5} className="animate-spin [animation-duration:1.2s]" aria-hidden />

// 图标只区分模型处理、工具执行、等待。读屏仍可获知具体阶段。
const activityIcons = {
  thinking: [thinking, '思考中'],
  replying: [thinking, '回复中'],
  compacting: [thinking, '压缩上下文'],
  verifying: [thinking, '验证中'],
  tool: [tool, '执行工具'],
  subagent: [tool, '子代理运行中'],
  waiting: [waiting, '等待中'],
  retrying: [waiting, '重试中'],
  cancelling: [waiting, '取消中'],
} as const satisfies Record<ActivityKind, readonly [ReactElement, string]>

function SessionActivityIcon({ sessionId }: { sessionId: string }) {
  const { useChatStore } = usePane()
  const hostId = useChatStore(state => state.selectedHostId)
  const overview = useContext(HostOverviews).get(hostId ?? '')
  const row = overview?.stale ? undefined : overview?.rows?.find(item => item.sessionId === sessionId)
  const activity = useChatStore(state => sessionActivityKind(state, sessionId, row))
  const stalled = useChatStore(state => !state.guestIdentity && !!state.sessions.find(s => s.sessionId === sessionId)?.stallId)
  if (stalled) return <span role="img" aria-label="会话可能已停滞" title="已 5 分钟没有新进展"
    className="inline-flex w-[1.25em] shrink-0 items-center justify-center text-gn-orange">
    <TriangleAlert size={14} aria-hidden />
  </span>
  const [glyph, label] = activityIcons[activity]
  return (
    <span
      className="inline-flex w-[1.25em] shrink-0 items-center justify-center text-gn-cyan"
      role="img"
      aria-label={label}
    >
      {glyph}
    </span>
  )
}

/** 会话行显示具体活动，工作区汇总用一个小圆点表示有任务在运行。 */
export function SessionStateIcon({
  state,
  pending,
  sessionId,
}: {
  state: string
  pending: boolean
  sessionId?: string
}) {
  if (state === 'active' && !pending) {
    if (sessionId) return <SessionActivityIcon sessionId={sessionId} />
    return (
      <span
        className="inline-flex w-[1.25em] shrink-0 items-center justify-center text-gn-cyan"
        aria-hidden
      >
        <span className="size-1.5 animate-pulse rounded-full bg-current [animation-duration:1.4s]" />
      </span>
    )
  }
  if (pending) {
    return (
      <span
        className="inline-flex w-[1.25em] shrink-0 items-center justify-center text-gn-blue"
        aria-hidden
      >
        <Diamond size={10} strokeWidth={2.5} className="fill-current" />
      </span>
    )
  }
  return (
    <span
      className="inline-flex w-[1.25em] shrink-0 items-center justify-center"
      aria-hidden
    />
  )
}
