import type { ToolCall } from '../api/types/tools'
import type { AskUserQaPair, DiffLine } from './toolDetail'
import { parseUnifiedDiffBlocks } from '../lib/gitPanel'
import { formatTurnDuration } from '../store/chat/format'
import { normalizePiTool, piEditHunks } from './piTool'

// Pre-v9 persisted calls lack a format. Never infer a decoder for a new,
// unknown format, even when its producer also emitted older text results.
function textFormat(tc: ToolCall) {
  return tc.toolFormat === 'pi.text.v1' || (tc.toolFormat == null && tc.runtimeId === 'pi')
}

function dshFile(tc: ToolCall) {
  return tc.toolFormat === 'dsh.file.v1' || (tc.toolFormat == null && tc.runtimeId === 'dsh')
}

function hasResultMetadata(tc: ToolCall) {
  return textFormat(tc) || dshFile(tc) || tc.toolFormat === 'command.v1' || tc.toolFormat === 'patch.v1'
}

export function resultFields(tc: ToolCall) {
  const textual = textFormat(tc)
  const raw = hasResultMetadata(tc) ? record(tc.rawOutput) : {}
  return {
    preserveOutput: textual,
    completedWrite: (textual || dshFile(tc)) && tc.status === 'completed',
    interrupted: raw.declined === true ? '已拒绝' : raw.cancelled === true ? '已取消' : undefined,
    insertions: typeof raw.insertions === 'number' ? raw.insertions : undefined,
    deletions: typeof raw.deletions === 'number' ? raw.deletions : undefined,
    fileCount: typeof raw.fileCount === 'number' ? raw.fileCount : undefined,
    entryCount: typeof raw.entryCount === 'number' ? raw.entryCount : undefined,
  }
}

export function resultEdits(tc: ToolCall, content: (tc: ToolCall) => string) {
  if (textFormat(tc)) return piEditHunks(tc)
  if (tc.toolFormat !== 'patch.v1') return
  const patch = content(tc)
  if (!patch) return
  const lines: DiffLine[] = []
  let ins = 0
  let del = 0
  for (const block of parseUnifiedDiffBlocks(patch)) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(block.header)
    let oldNo = match ? Number(match[1]) : undefined
    let newNo = match ? Number(match[2]) : undefined
    if (match && lines.length && lines.at(-1)?.kind !== 'gap') lines.push({ kind: 'gap', text: '…' })
    for (const { kind, text } of block.rows) {
      if (kind === 'header' || text === '\\ No newline at end of file') {
        lines.push({ kind: 'gap', text })
        continue
      }
      if (kind === 'insert') {
        lines.push({ kind, newNo, text })
        ins++
      } else if (kind === 'delete') {
        lines.push({ kind, oldNo, text })
        del++
      } else {
        lines.push({ kind: 'equal', oldNo, newNo, text: text.replace(/^ /, '') })
      }
      if (oldNo != null && kind !== 'insert') oldNo++
      if (newNo != null && kind !== 'delete') newNo++
    }
  }
  const fields = resultFields(tc)
  return { lines, ins: fields.insertions ?? ins, del: fields.deletions ?? del }
}

function fileBody(output: string) {
  return /^<path>[^\r\n]*<\/path>\r?\n<type>file<\/type>\r?\n<content>\r?\n([\s\S]*)\r?\n<\/content>\s*$/.exec(output)?.[1]
}

// Strip numbering only when the entire range is contiguous, preserving indentation.
function dshRead(output: string) {
  const body = fileBody(output)
  if (body == null) return { content: output }
  const end = /\r?\n\r?\n\(End of file - total (\d+) lines?\)$/.exec(body)
  const rows = body.slice(0, end?.index).split(/\r?\n/)
  const start = Number(/^(\d+):/.exec(rows[0])?.[1])
  if (!start || !rows.every((row, i) => row.startsWith(`${start + i}:`))) return { content: body }
  return {
    content: rows.map(row => row.replace(/^\d+: ?/, '')).join('\n'),
    offset: start - 1,
    limit: rows.length,
    totalLines: end ? Number(end[1]) : undefined,
  }
}

export function normalizeResult(tc: ToolCall, content: (tc: ToolCall) => string) {
  if (textFormat(tc)) return normalizePiTool(tc, content(tc))
  if (!dshFile(tc) || tc.status !== 'completed' || tc.kind !== 'read') return tc
  const output = content(tc)
  return output ? { ...tc, rawOutput: { FileContent: dshRead(output) } } : tc
}

// DSH returns a textual receipt. Only use the input as a snippet after
// success and when neither the runtime nor ACP has supplied an actual diff.
export function fileEditFallback(tc: ToolCall, content: (tc: ToolCall) => string, diff: (a: string, b: string) => DiffLine[]) {
  if (!dshFile(tc) || tc.status !== 'completed') return
  const output = content(tc)
  if (!output) return
  const input = record(tc.rawInput)
  if (tc.kind === 'edit' && typeof input.old_string === 'string' && typeof input.new_string === 'string' &&
      input.old_string !== input.new_string && !input.replace_all) {
    const lines = diff(input.old_string, input.new_string).filter(row => row.kind !== 'header')
      .map(({ kind, text }) => ({ kind, text }))
    return { lines, ins: lines.filter(row => row.kind === 'insert').length, del: lines.filter(row => row.kind === 'delete').length }
  }
  const receipt = fileBody(output) ?? output
  const written = tc.kind === 'write' && text(input.content)
  return { lines: [], ins: 0, del: 0, output: written ? `${receipt}\n${written}` : receipt }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function dshQuestionAnswers(tc: ToolCall, output?: string) {
  if (tc.runtimeId !== 'dsh' || tc.status !== 'completed' || !output) return
  let answers: unknown
  try {
    answers = record(JSON.parse(output)).answers
  } catch {
    return
  }
  if (!Array.isArray(answers)) return
  const byId = new Map<string, Pick<AskUserQaPair, 'answer' | 'selected' | 'notes'>>()
  for (const item of answers) {
    const { id, selected, custom } = record(item)
    if (typeof id !== 'string' || !id || !Array.isArray(selected) || !selected.every(label => typeof label === 'string')) continue
    const notes = text(custom) || undefined
    byId.set(id, {
      selected,
      answer: selected.length ? selected.join(', ') : notes,
      notes: selected.length ? notes : undefined,
    })
  }
  return byId
}

export function toolResultSummary(tc: ToolCall, merged?: ToolCall[]): string {
  let duration = 0
  let timed = false
  let truncated = false
  for (const item of merged?.length ? [tc, ...merged] : [tc]) {
    if (!hasResultMetadata(item)) continue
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
  if (!textFormat(tc)) return ''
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
