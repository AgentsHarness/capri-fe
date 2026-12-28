import { parseUnifiedDiffBlocks } from '../lib/gitPanel'
import type { DiffLine } from './toolDetail'

export type PatchFile = {
  path: string
  oldPath?: string
  changeType: 'modify' | 'add' | 'delete' | 'rename'
  lines: DiffLine[]
  insertions: number
  deletions: number
}

function fileHeader(before: string, after: string, git: boolean): PatchFile {
  let oldPath = before.split('\t', 1)[0]
  let path = after.split('\t', 1)[0]
  if (git || (oldPath.startsWith('a/') && path.startsWith('b/'))) {
    oldPath = oldPath.replace(/^a\//, '')
    path = path.replace(/^b\//, '')
  }
  const file: PatchFile = { path, changeType: 'modify', lines: [], insertions: 0, deletions: 0 }
  if (oldPath === '/dev/null') file.changeType = 'add'
  else if (path === '/dev/null') {
    file.path = oldPath
    file.changeType = 'delete'
  } else if (oldPath !== path) {
    file.oldPath = oldPath
    file.changeType = 'rename'
  }
  return file
}

// Header rows can trail the previous hunk. Only consume pairs classified as
// headers by the span-aware parser, never ---/+++ inside a hunk.
export function parsePatchEdits(patch: string) {
  const files = new Map<string, PatchFile>()
  const bare = fileHeader('', '', false)
  let file = bare
  let git = false
  let ins = 0
  let del = 0
  for (const block of parseUnifiedDiffBlocks(patch.replace(/\r\n/g, '\n'))) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(block.header)
    let oldNo = match ? Number(match[1]) : undefined
    let newNo = match ? Number(match[2]) : undefined
    if (match && file.lines.length && file.lines.at(-1)?.kind !== 'gap') file.lines.push({ kind: 'gap', text: '…' })
    for (let i = 0; i < block.rows.length; i++) {
      const { kind, text } = block.rows[i]
      if (kind === 'header') {
        if (text.startsWith('diff --git ')) git = true
        const next = block.rows[i + 1]
        const rename = text.startsWith('rename from ') && next?.text.startsWith('rename to ')
        const pair = text.startsWith('--- ') && next?.text.startsWith('+++ ')
        if ((pair || rename) && next.kind === 'header') {
          const header = rename
            ? fileHeader(text.slice(12), next.text.slice(10), false)
            : fileHeader(text.slice(4), next.text.slice(4), git)
          file = files.get(header.path) ?? header
          files.set(file.path, file)
          git = false
          i++
        } else if (text.startsWith('Binary files')) {
          file.lines.push({ kind: 'gap', text })
        }
        continue
      }
      if (kind === 'equal' && text === '\\ No newline at end of file') {
        file.lines.push({ kind: 'gap', text })
        continue
      }
      if (kind === 'insert') {
        file.lines.push({ kind, newNo, text })
        file.insertions++
        ins++
      } else if (kind === 'delete') {
        file.lines.push({ kind, oldNo, text })
        file.deletions++
        del++
      } else {
        file.lines.push({ kind: 'equal', oldNo, newNo, text: text.replace(/^ /, '') })
      }
      if (oldNo != null && kind !== 'insert') oldNo++
      if (newNo != null && kind !== 'delete') newNo++
    }
  }
  if (!files.size) return { lines: bare.lines, ins, del }
  const parts = [...files.values()]
  return { files: parts, lines: parts.length === 1 ? parts[0].lines : [], ins, del }
}

/**
 * 两个 hunk 之间的分隔行文案（TUI edit.rs hunk_separator + hunk_gap_lines）：
 * 被跳过的不变行数可算时显示 `… N unchanged lines`（单数 `… 1 unchanged line`），
 * 否则退回裸 `…`。行数用新文件行号（Equal/Insert 的 newNo）计算——上一 hunk
 * 最后一个非删除行到下一 hunk 第一个非删除行之间；后一个 hunk 没有新文件行、
 * 或行号非单调（合并多调用时后一次编辑落在前面）都退回裸 `…`。
 */
export function hunkGapSeparator(prevLines: DiffLine[], nextLines: DiffLine[]): string {
  const prevLast = [...prevLines].reverse().find((l) => l.newNo != null)?.newNo
  const nextFirst = nextLines.find((l) => l.newNo != null)?.newNo
  if (prevLast != null && nextFirst != null) {
    const gap = nextFirst - prevLast - 1
    if (gap > 0) return gap === 1 ? '… 1 unchanged line' : `… ${gap} unchanged lines`
  }
  return '…'
}
