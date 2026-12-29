import { usePane } from '../../../hooks/usePane'
import { useEffect, useState } from 'react'
import { parseUnifiedDiffBlocks, type DiffState, type StatusRow } from '../../../lib/gitPanel'

export function useGitPreview(
  open: boolean,
  row: StatusRow | undefined,
  cwd: string | undefined,
  sessionId: string | undefined,
  statusSeq: number,
) {
  const { transport } = usePane()
  const [diff, setDiff] = useState<DiffState>()
  useEffect(() => {
    if (!open || !row || !cwd) {
      setDiff(undefined)
      return
    }
    let alive = true
    setDiff({ loading: true })
    const selectedPath = row.path
    void transport.workspaceGitDiff({ cwd, sessionId, path: selectedPath, staged: row.status === 'staged' })
      .then((data) => {
        if (!alive) return
        const norm = (p: string) => p.replaceAll('\\', '/')
        const file = data.files?.find((item) => item.path === selectedPath || norm(item.path) === norm(selectedPath))
          ?? (data.files?.length === 1 ? data.files[0] : undefined)
        const blocks = file?.patch ? parseUnifiedDiffBlocks(file.patch) : []
        setDiff({ blocks, rows: blocks.flatMap(block => block.rows), file, note: data.note })
      })
      .catch((e) => {
        if (alive) setDiff({ error: e instanceof Error ? e.message : String(e) })
      })
    return () => {
      alive = false
    }
  }, [transport, open, row, statusSeq, cwd, sessionId])
  return diff
}
