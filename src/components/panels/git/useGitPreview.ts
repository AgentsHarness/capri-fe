import { useEffect, useState } from 'react'
import { transport } from '../../../api/client'
import type { WorkspaceGitDiff } from '../../../api/rpc/git'
import {
  PREVIEW_MAX_LINES,
  parseUnifiedDiffBlocks,
  type DiffHunkBlock,
  type DiffRowKind,
  type DiffState,
  type StatusRow,
} from '../../../lib/gitPanel'

export function useGitPreview(
  open: boolean,
  row: StatusRow | undefined,
  cwd: string | undefined,
  sessionId: string | undefined,
  readOnly: boolean,
  statusSeq: number,
) {
  const [diff, setDiff] = useState<DiffState>()
  useEffect(() => {
    if (!open || !row || (readOnly && !cwd)) {
      setDiff(undefined)
      return
    }
    let alive = true
    setDiff({ loading: true })
    const selectedPath = row.path
    const query: Promise<WorkspaceGitDiff> = readOnly && cwd
      ? transport.workspaceGitDiff({ cwd, sessionId, path: selectedPath, staged: row.status === 'staged' })
      : transport.gitDiffs({ cwd, from: 'HEAD', to: 'working', paths: [selectedPath] })
    void query
      .then((d) => {
        if (!alive) return
        const f = (d.files ?? []).find((x) => x.path === selectedPath)
        if (readOnly || f?.patch) {
          const blocks = f?.patch ? parseUnifiedDiffBlocks(f.patch) : []
          const flatRows = blocks.flatMap((b) => b.rows)
          setDiff({ blocks, rows: flatRows, file: f, note: d.note })
          return
        }
        if (row.status === 'untracked') {
          void transport
            .gitFiles({ cwd, paths: [selectedPath], version: 'working' })
            .then((fd) => {
              if (!alive) return
              const file = (fd.files ?? []).find((x) => x.path === selectedPath)
              if (file && !file.isBinary) {
                const lines = file.content.replace(/\n$/, '').split('\n')
                const shown = lines.slice(0, PREVIEW_MAX_LINES)
                const rows2: { kind: DiffRowKind; text: string }[] = shown.map(
                  (t) => ({ kind: 'insert' as const, text: t }),
                )
                if (lines.length > PREVIEW_MAX_LINES) {
                  rows2.push({
                    kind: 'hunk' as const,
                    text: `… +${lines.length - PREVIEW_MAX_LINES} lines`,
                  })
                }
                const block: DiffHunkBlock = { header: 'New File', rows: rows2 }
                setDiff({
                  blocks: [block],
                  rows: rows2,
                  file: f,
                  note: 'untracked 文件 — 工作区内容预览（git diff 不包含 untracked）',
                })
              } else {
                setDiff({
                  blocks: [],
                  rows: [],
                  file: f,
                  note: file?.isBinary ? '二进制文件，无内容预览' : '文件内容不可读',
                })
              }
            })
            .catch((e) => {
              if (alive) {
                setDiff({ error: e instanceof Error ? e.message : String(e) })
              }
            })
          return
        }
        setDiff({
          blocks: [],
          rows: [],
          file: f,
          note:
            f == null
              ? '该文件不在 diff 范围内（untracked？）'
              : 'host 未返回 patch 内容（/api/git/diffs 不带 includePatch）— 仅统计',
        })
      })
      .catch((e) => {
        if (alive) setDiff({ error: e instanceof Error ? e.message : String(e) })
      })
    return () => {
      alive = false
    }
  }, [open, row, statusSeq, cwd, readOnly, sessionId])
  return diff
}
