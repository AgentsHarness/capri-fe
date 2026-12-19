import { usePane } from '../../../hooks/usePane'
import type { WorkflowInfo } from '../../../api/types/extensions'
import { feature } from '../../../store/chat/extensions'

/** 一条 workflow 目录行 — TUI workflows_picker_rows：name（+source 徽标）、
 *  描述、when to use / path 字段行。 */
function WorkflowItem({ w }: { w: WorkflowInfo }) {
  return (
    <div className="flex items-start gap-2.5 border-b border-gn-prompt-border/50 px-4 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <span className="truncate font-mono text-[12.5px] text-gn-fg">{w.name}</span>
          {w.source ? (
            <span className="shrink-0 rounded border border-gn-prompt-border px-1 text-[9px] leading-[14px] text-gn-gutter">
              {w.source}
            </span>
          ) : null}
        </div>
        {w.runId && <div className="mt-1 break-all font-mono text-[10px] text-gn-gutter">{w.runId}</div>}
        {w.members?.map((member, index) => (
          <div key={index} className="mt-1 flex flex-wrap justify-between gap-1 text-[11px] text-gn-muted">
            <span className="break-all">{member.label}</span>
            <span>{[member.phase, member.outcome].filter(Boolean).join(' · ')}</span>
          </div>
        ))}
        {w.description ? (
          <div className="mt-0.5 text-[11px] leading-snug text-gn-muted">{w.description}</div>
        ) : null}
        {w.when_to_use ? (
          <div className="mt-0.5 text-[11px] text-gn-gutter">when to use · {w.when_to_use}</div>
        ) : null}
        {w.path ? (
          <div className="mt-0.5 truncate font-mono text-[11px] text-gn-gutter" title={w.path}>
            {w.path}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** Workflows tab — 目录浏览（只读）。加载/失败/空态三态，A–Z 平铺
 *  （TUI build_workflows_picker_rows：flat list，无分组、无过滤）。 */
export function WorkflowsTab({
  loading,
  error,
  workflows,
  onRetry,
}: {
  loading: boolean
  error?: string
  workflows?: WorkflowInfo[]
  onRetry: () => void
}) {
  const { useChatStore } = usePane()
  const history = useChatStore(state => feature(state, 'workflows')?.key === 'dsh.workflows')
  if (loading && workflows === undefined) {
    return (
      <div className="px-4 py-6 text-center text-[12px] text-gn-muted">
        加载 workflows…
      </div>
    )
  }
  if (error) {
    return (
      <div className="px-4 py-5 text-center">
        <div className="text-[12px] text-gn-red">{error}</div>
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 rounded px-3 py-1 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
        >
          重试
        </button>
      </div>
    )
  }
  if (!workflows || workflows.length === 0) {
    // TUI WORKFLOWS_EMPTY_PLACEHOLDER 的中文对应（gate 关闭时同样为空）。
    return (
      <div className="px-4 py-6 text-center text-[12px] text-gn-muted">
        {history ? '当前会话还没有工作流运行记录' : '暂无已安装的 workflows — 可以让 agent 帮你创建一个'}
      </div>
    )
  }
  const rows = history ? workflows : [...workflows].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
  return (
    <>
      {rows.map((w) => (
        <WorkflowItem key={w.runId ?? w.name} w={w} />
      ))}
    </>
  )
}
