import { useCallback, useEffect, useMemo, useState } from 'react'
import { native } from '../../../api/rpc/native'
import type { SessionDiffFile } from '../../../api/types/extensions'
import { useNativeRead } from '../../../hooks/useNativeRead'
import { usePane } from '../../../hooks/usePane'
import { parseUnifiedDiffBlocks } from '../../../lib/gitPanel'
import { extensionScope, feature } from '../../../store/chat/extensions'
import { workspaceCwd } from '../../../store/chat/workspace'
import { DiffRowView } from './GitDiffRows'

type Hunk = { path: string; patch: string; source?: { type?: string } }
const params = { source: 'agent' }

// Derive counts from the same filtered hunks (Grok) or structured session diff
// (catalog.changes, e.g. OpenCode).
export function useSessionChanges() {
  const { useChatStore } = usePane()
  const { data: grokData, refresh: refreshGrok } = useNativeRead<{ hunks: Hunk[] }>(native.hunks, params)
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
    refreshGrok()
    setTick(n => n + 1)
  }, [refreshGrok])

  const files = useMemo(() => {
    if (changesFeature && sessionId) {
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
    }
    const patches = new Map<string, string[]>()
    for (const hunk of grokData?.hunks ?? []) {
      if (hunk.source?.type !== 'agent' || !hunk.path || !hunk.patch) continue
      const list = patches.get(hunk.path) ?? []
      list.push(hunk.patch)
      patches.set(hunk.path, list)
    }
    return Array.from(patches, ([path, list]) => {
      const blocks = list.flatMap(parseUnifiedDiffBlocks)
      const lines = blocks.flatMap(block => block.rows)
      return { path, blocks, added: lines.filter(row => row.kind === 'insert').length, removed: lines.filter(row => row.kind === 'delete').length }
    })
  }, [changesFeature, sessionId, catalogFiles, grokData])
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
