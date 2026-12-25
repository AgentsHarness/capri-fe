import type { ToolCall } from '../api/types/tools'
import { toolRawInput } from './toolInput'

export type AgyQuestion = { question: string; options: string[]; multiple: boolean }

export function agyQuestions(call?: ToolCall): AgyQuestion[] {
  // The CLI also includes args on lite history rows with rawInput omitted.
  const args = call?.args
  const questions = (call && toolRawInput(call)?.questions) ??
    (args && typeof args === 'object' && 'questions' in args ? args.questions : undefined)
  if (!Array.isArray(questions)) return []
  const result: AgyQuestion[] = []
  for (const row of questions) {
    if (!row || typeof row.question !== 'string' || !row.question.trim() ||
      !Array.isArray(row.options) || !row.options.length ||
      !row.options.every((option: unknown) => typeof option === 'string' && option.trim())) return []
    result.push({ question: row.question, options: row.options, multiple: row.is_multi_select === true })
  }
  return result
}
