import { useCallback, useEffect, useMemo, useState } from 'react'
import type { SessionDiffFile } from '../../../api/types/extensions'
import { usePane } from '../../../hooks/usePane'
import { parseUnifiedDiffBlocks } from '../../../lib/gitPanel'
import { extensionScope, feature } from '../../../store/chat/extensions'
import { workspaceCwd } from '../../../store/chat/workspace'
import { DiffRowView } from './GitDiffRows'

// Render structured session changes from the unified `catalog.changes` endpoint.
export function useSessionChanges() {
  const { useChatStore } = usePane()
  const changesFeature = useChatStore(s => feature(s, 'changes'))
  const sessionId = useChatStore(s => s.sessionId)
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
    changesFeature.load(sessionId, cwd).then(items => {
      if (!cancelled) setCatalogFiles(items)
    }).catch(() => {
      if (!cancelled) setCatalogFiles([])
    })
    return () => { cancelled = true }
  }, [changesFeature, sessionId, cwd, scope, tick])

  const refresh = useCallback(() => {
    setTick(n => n + 1)
  }, [])

  const files = useMemo(() => {
    if (!changesFeature || !sessionId) return []
    return catalogFiles.map(file => {
      const blocks = parseUnifiedDiffBlocks(file.patch)
      const lines = blocks.flatMap(block => block.rows)
      return {
        path: file.path,
        blocks,
        added: file.additions || lines.filter(row => row.kind === 'insert').length,
        removed: file.deletions || lines.filter(row => row.kind === 'delete').length,
      }
    })
  }, [changesFeature, sessionId, catalogFiles])
  const added = files.reduce((total, file) => total + file.added, 0)
  const removed = files.reduce((total, file) => total + file.removed, 0)
  const active = selected && files.length > 0
  const toggle = files.length > 0 && <div className="flex shrink-0 items-center gap-1 border-b border-gn-prompt-border/50 px-3 py-1 text-xs text-gn-muted">
    {['工作区', '本会话'].map((label, i) => <button key={label} type="button" aria-pressed={active === !!i}
      className="rounded px-2 py-1.5 aria-pressed:bg-gn-bg-highlight aria-pressed:text-gn-fg" onClick={() => setSelected(!!i)}>{label}</button>)}
    {active && <span className="ml-auto">{files.length} 个文件 · +{added} −{removed}</span>}
  </div>
  const diff = active && <div className="min-h-0 flex-1 overflow-auto">
    {files.map(file => <details key={file.path} className="border-b border-gn-prompt-border/50">
      <summary className="cursor-pointer break-all px-4 py-3 font-mono text-xs hover:bg-gn-bg-highlight">
        {file.path} <span className="text-gn-diff-ins-fg">+{file.added}</span> <span className="text-gn-diff-del-fg">−{file.removed}</span>
      </summary>
      {file.blocks.map((block, index) => <div key={index}>
        <DiffRowView kind="hunk" text={block.header} />
        {block.rows.map((row, i) => <DiffRowView key={i} {...row} />)}
      </div>)}
    </details>)}
  </div>
  return { active, toggle, diff, refresh }
}
