import { useMemo, useState } from 'react'
import { native } from '../../../api/rpc/native'
import { useNativeRead } from '../../../hooks/useNativeRead'
import { parseUnifiedDiffBlocks } from '../../../lib/gitPanel'
import { DiffRowView } from './GitDiffRows'

type Hunk = { path: string; patch: string; source?: { type?: string } }
const params = { source: 'agent' }

// Derive counts from the same filtered hunks. File totals can also include
// edits made by the user or another session in the same worktree.
export function useSessionChanges() {
  const { data, refresh } = useNativeRead<{ hunks: Hunk[] }>(native.hunks, params)
  const [selected, setSelected] = useState(false)
  const files = useMemo(() => {
    const patches = new Map<string, string[]>()
    for (const hunk of data?.hunks ?? []) {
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
  }, [data])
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
