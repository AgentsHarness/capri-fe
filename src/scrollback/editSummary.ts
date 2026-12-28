import type { ScrollEntry, ToolCall } from '../api/types'
import { extractToolDetail, readPathOf } from './toolDetail'
import { resultFields } from './toolResult'

// A move has two locations but represents one file. Use locations only
// when each one corresponds to a distinct change in the patch.
function patchPaths(raw: ToolCall, count: number) {
  if (!Array.isArray(raw.locations) || raw.locations.length !== count) return
  const paths = raw.locations.map(location => location?.path)
  if (paths.every(path => typeof path === 'string' && path)) return paths as string[]
}

export function summarizeEdits(members: ScrollEntry[]) {
  const paths = new Set<string>()
  let unknown = 0
  let insertions = 0
  let deletions = 0
  for (const member of members) {
    if (member.kind !== 'tool' || !member.raw) {
      unknown++
      continue
    }
    for (const raw of [member.raw, ...(member.mergedRaws ?? [])]) {
      // Avoid parsing the entire patch for a folded group when the host
      // already supplied every path and both counters.
      if (raw.toolFormat === 'patch.v1' && raw.status === 'completed') {
        const stats = resultFields(raw)
        const files = stats.fileCount && patchPaths(raw, stats.fileCount)
        if (files && stats.insertions != null && stats.deletions != null) {
          for (const path of files) paths.add(path)
          insertions += stats.insertions
          deletions += stats.deletions
          continue
        }
      }
      const d = extractToolDetail(raw, member.kindName)
      if (d.kind !== 'edit') continue
      insertions += d.insertions
      deletions += d.deletions
      if (d.files?.length) {
        for (const file of d.files) paths.add(file.path)
      } else {
        const first = readPathOf(raw)
        if (first) paths.add(first)
        unknown += (d.fileCount || 1) - Number(!!first)
      }
    }
  }
  return { count: paths.size + unknown, insertions, deletions }
}
