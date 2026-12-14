import type { ToolCall } from '../api/types/tools'
import { formatTurnDuration } from '../store/chat/format'
import type { DiffLine, SearchFile } from './toolDetail'
import { toolImages } from './toolImages'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function firstLocation(tc: ToolCall) {
  return record(Array.isArray(tc.locations) ? tc.locations[0] : null)
}

/** Pi appends continuation notices to the model's text, not the file. */
function readOutput(tc: ToolCall, output: string, start: number) {
  const [image] = toolImages(tc)
  if (image) return { ImageContent: image }
  if (tc.status === 'failed' || tc.content == null) {
    const mime = text(record(tc.rawOutput).imageMime)
    return mime ? { ImageContent: { mimeType: mime } } : undefined
  }
  const notice = /\n\n\[(?:Showing lines \d+-\d+ of (\d+)(?: \([^\n]+\))?|(\d+) more lines in file)\. Use offset=(\d+) to continue\.\]$/.exec(output)
  const content = notice ? output.slice(0, notice.index) : output
  const offset = start - 1
  const limit = notice ? Number(notice[3]) - start : content.replace(/\n$/, '').split('\n').length
  const totalLines = notice ? Number(notice[1]) || offset + limit + Number(notice[2]) : undefined
  return { FileContent: { content, offset, limit, totalLines } }
}

function searchOutput(output: string, files: boolean) {
  const lines = output.split(/\r?\n/).filter(Boolean)
  if (files) {
    const paths = output === 'No files found matching pattern' ? [] : lines
    return { matchCount: paths.length, filePaths: paths }
  }
  const grouped = new Map<string, SearchFile>()
  let count = 0
  for (const line of lines) {
    // Matches use file:line: text, surrounding context uses file-line- text.
    const match = /^(.+?)([:-])(\d+)\2 (.*)$/.exec(line)
    if (!match) continue
    const [, path, separator, number, content] = match
    const file = grouped.get(path) ?? { path, matches: [] }
    const context = separator === '-'
    if (!context) count++
    file.matches.push({ lineNumber: Number(number), content, context })
    grouped.set(path, file)
  }
  if (!grouped.size && output && output !== 'No matches found') {
    return { matchCount: lines.length, filePaths: lines }
  }
  return { matchCount: count, fileMatches: [...grouped.values()] }
}

/** Convert Pi's text-only result shapes into the existing detail readers' inputs. */
export function normalizePiTool(tc: ToolCall, output: string): ToolCall {
  const input = record(tc.rawInput)
  const raw = record(tc.rawOutput)
  const location = firstLocation(tc)
  const path = text(input.path) || text(location.path)
  const args = path ? { ...input, path } : input
  switch (tc.title) {
    case 'read': {
      const start = Math.max(1, Number(input.offset ?? location.line) || 1)
      return {
        ...tc,
        rawInput: { ...args, offset: start - 1 },
        rawOutput: readOutput(tc, output, start),
      }
    }
    case 'edit':
    case 'write':
      return { ...tc, rawInput: args }
    case 'grep':
    case 'find':
    case 'ls': {
      const body = raw.truncated ? output.replace(/\n\n\[[^\n]*\]$/, '') : output
      if (tc.title === 'ls') {
        const content = body === '(empty directory)' ? '' : body
        return { ...tc, rawInput: { ...args, path: path || '.' }, rawOutput: { content, entryCount: raw.entryCount } }
      }
      const files = tc.title === 'find'
      return {
        ...tc,
        rawInput: { ...args, caseInsensitive: input.ignoreCase, outputMode: files ? 'files_with_matches' : 'content' },
        rawOutput: tc.content == null ? raw : searchOutput(body, files),
      }
    }
    case 'bash':
    case 'powershell':
      return tc
    default:
      return { ...tc, rawOutput: raw.details }
  }
}

/** In Pi display diffs, equal/deleted lines use old numbers, insertions use new ones. */
export function piEditHunks(tc: ToolCall) {
  if (tc.runtimeId !== 'pi') return undefined
  const details = record(record(tc.rawOutput).details)
  const diff = text(details.diff)
  if (!diff) return undefined
  const lines: DiffLine[] = []
  let ins = 0
  let del = 0
  for (const row of diff.split(/\r?\n/)) {
    if (row.trim() === '...') {
      lines.push({ kind: 'gap', text: '…' })
      continue
    }
    const parsed = /^([+ -]) *(\d+) (.*)$/.exec(row)
    if (!parsed) continue
    const [, sign, number, value] = parsed
    const no = Number(number)
    if (sign === '+') {
      lines.push({ kind: 'insert', newNo: no, text: value })
      ins++
    } else if (sign === '-') {
      lines.push({ kind: 'delete', oldNo: no, text: value })
      del++
    } else {
      lines.push({ kind: 'equal', oldNo: no, newNo: no + ins - del, text: value })
    }
  }
  const raw = record(tc.rawOutput)
  if (!ins && !del) return undefined
  return {
    lines,
    ins: typeof raw.insertions === 'number' ? raw.insertions : ins,
    del: typeof raw.deletions === 'number' ? raw.deletions : del,
  }
}

export function toolResultSummary(tc: ToolCall, merged?: ToolCall[]): string {
  let duration = 0
  let timed = false
  let truncated = false
  for (const item of merged?.length ? [tc, ...merged] : [tc]) {
    if (item.runtimeId !== 'pi') continue
    const raw = record(item.rawOutput)
    if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs) && raw.durationMs >= 0) {
      duration += raw.durationMs
      timed = true
    }
    if (raw.truncated === true) truncated = true
  }
  if (!timed && !truncated) return ''
  const time = duration < 1000 ? `${Math.round(duration)}ms` : formatTurnDuration(duration)
  return [timed && time, truncated && '已截断'].filter(Boolean).join(' · ')
}

export function toolResultNote(tc: ToolCall, hasImages: boolean): string {
  if (tc.runtimeId !== 'pi') return ''
  const raw = record(tc.rawOutput)
  const details = record(raw.details)
  const path = text(details.fullOutputPath) || text(raw.fullOutputPath)
  const failure = text(details.fullOutputError) || text(raw.fullOutputError)
  const unsupported = text(details.imageUnsupportedByModel)
  const notes: string[] = []
  const embedded = Array.isArray(tc.content) && tc.content.some((b) => {
    const line = text(b?.content?.text)
    return (path && line.includes(path)) || (failure && line.includes(failure))
  })
  if (path && !embedded) notes.push(`完整输出：${path}`)
  if (failure && !embedded) notes.push(failure)
  if (hasImages && unsupported) notes.push(`${unsupported} 不支持图片输入`)
  return notes.join('\n')
}
