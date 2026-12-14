import type { ToolCall } from '../api/types/tools'
import { formatTurnDuration } from '../store/chat/format'
import { normalizePiTool, piEditHunks } from './piTool'

// Pre-v9 persisted calls lack a format. Never infer a decoder for a new,
// unknown format, even when its producer also emitted older text results.
function textFormat(tc: ToolCall) {
  return tc.toolFormat === 'pi.text.v1' || (tc.toolFormat == null && tc.runtimeId === 'pi')
}

export function resultFields(tc: ToolCall) {
  const textual = textFormat(tc)
  const raw = textual ? record(tc.rawOutput) : {}
  return {
    preserveOutput: textual,
    completedWrite: textual && tc.status === 'completed',
    cancelled: raw.cancelled === true,
    insertions: typeof raw.insertions === 'number' ? raw.insertions : undefined,
    deletions: typeof raw.deletions === 'number' ? raw.deletions : undefined,
    fileCount: typeof raw.fileCount === 'number' ? raw.fileCount : undefined,
    entryCount: typeof raw.entryCount === 'number' ? raw.entryCount : undefined,
  }
}

export function resultEdits(tc: ToolCall) {
  return textFormat(tc) ? piEditHunks(tc) : undefined
}

export function normalizeResult(tc: ToolCall, content: (tc: ToolCall) => string) {
  return textFormat(tc) ? normalizePiTool(tc, content(tc)) : tc
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function toolResultSummary(tc: ToolCall, merged?: ToolCall[]): string {
  let duration = 0
  let timed = false
  let truncated = false
  for (const item of merged?.length ? [tc, ...merged] : [tc]) {
    if (!textFormat(item)) continue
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
