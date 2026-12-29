import { useCallback, useEffect, useMemo, useState } from 'react'
import type { SessionDiffFile } from '../../../api/types/extensions'
import { usePane } from '../../../hooks/usePane'
import { parseUnifiedDiffBlocks } from '../../../lib/gitPanel'
import { extensionScope, feature } from '../../../store/chat/extensions'
import { workspaceCwd } from '../../../store/chat/workspace'
import { DiffBlockList } from './GitDiffRows'

// Render structured session changes from the unified `catalog.changes` endpoint.
export function useSessionChanges() {
  const { useChatStore } = usePane()
  const changesFeature = useChatStore((s) => feature(s, 'changes'))
  const sessionId = useChatStore((s) => s.sessionId)
  const cwd = useChatStore(workspaceCwd)
  const scope = useChatStore(extensionScope)
  const [catalogFiles, setCatalogFiles] = useState<SessionDiffFile[]>([])
  const [tick, setTick] = useState(0)
  const [selected, setSelected] = useState(false)

  useEffect(() => {
    if (!changesFeature || !sessionId) {
      setCatalogFiles([])
      return
    }
    let cancelled = false
    changesFeature
      .load(sessionId, cwd)
      .then((items) => {
        if (!cancelled) setCatalogFiles(items)
      })
      .catch(() => {
        if (!cancelled) setCatalogFiles([])
      })
    return () => {
      cancelled = true
    }
  }, [changesFeature, sessionId, cwd, scope, tick])

  const refresh = useCallback(() => {
    setTick((n) => n + 1)
  }, [])

  const files = useMemo(() => {
    if (!changesFeature || !sessionId) return []
    return catalogFiles.map((file) => {
      const blocks = parseUnifiedDiffBlocks(file.patch)
      const lines = blocks.flatMap((block) => block.rows)
      return {
        path: file.path,
        blocks,
        added: file.additions || lines.filter((row) => row.kind === 'insert').length,
        removed: file.deletions || lines.filter((row) => row.kind === 'delete').length,
      }
    })
  }, [changesFeature, sessionId, catalogFiles])

  const added = files.reduce((total, file) => total + file.added, 0)
  const removed = files.reduce((total, file) => total + file.removed, 0)
  const active = selected && files.length > 0

  const toggle = files.length > 0 && (
    <div className="flex shrink-0 items-center gap-2 border-b border-gn-prompt-border/50 bg-gn-bg-base/40 px-3 py-1.5 text-[11.5px] text-gn-muted">
      <div className="inline-flex gap-0.5 rounded-md bg-gn-bg-dark/60 p-0.5">
        {['工作区', '本会话'].map((label, i) => (
          <button
            key={label}
            type="button"
            aria-pressed={active === !!i}
            className="rounded-md px-2 py-0.5 text-[11.5px] transition-colors aria-pressed:bg-gn-bg-highlight aria-pressed:font-medium aria-pressed:text-gn-fg hover:text-gn-fg"
            onClick={() => setSelected(!!i)}
          >
            {label}
          </button>
        ))}
      </div>
      {active && (
        <span className="ml-auto inline-flex items-center gap-1.5 font-mono text-[11px] tabular-nums">
          <span>{files.length} 个文件</span>
          <span className="text-gn-diff-ins-fg">+{added}</span>
          <span className="text-gn-diff-del-fg">−{removed}</span>
        </span>
      )}
    </div>
  )

  const diff = active && (
    <div className="gn-no-scrollbar min-h-0 flex-1 overflow-y-auto divide-y divide-gn-prompt-border/40">
      {files.map((file) => (
        <details key={file.path} open={files.length <= 3}>
          <summary className="flex cursor-pointer items-center justify-between gap-2 bg-gn-bg-base/50 px-3.5 py-2 font-mono text-[12px] text-gn-fg hover:bg-gn-bg-highlight/60">
            <span className="min-w-0 flex-1 truncate" title={file.path}>
              {file.path}
            </span>
            <span className="shrink-0 space-x-1.5 text-[11px] tabular-nums">
              {file.added > 0 && <span className="text-gn-diff-ins-fg">+{file.added}</span>}
              {file.removed > 0 && <span className="text-gn-diff-del-fg">−{file.removed}</span>}
            </span>
          </summary>
          <DiffBlockList blocks={file.blocks} />
        </details>
      ))}
    </div>
  )

  return { active, toggle, diff, refresh }
}
