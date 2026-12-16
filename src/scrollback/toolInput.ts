import type { ToolCall } from '../api/types/tools'

function isInput(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function toolRawInput(tc: ToolCall): Record<string, unknown> | undefined {
  const input = tc.rawInput ?? tc.raw_input
  return isInput(input) ? input : undefined
}

/** Call arguments can arrive in stages. A blank completion field is not a new description. */
export function mergeToolInput(previous: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  if (!isInput(previous)) return patch
  const input = { ...previous, ...patch }
  const hasDescription = typeof patch.description === 'string' && patch.description.trim().length > 0
  if (!hasDescription && typeof previous.description === 'string' && previous.description.trim()) {
    input.description = previous.description
  }
  return input
}

export function isExecuteToolFunctionName(s: string): boolean {
  switch (s.toLowerCase()) {
    case 'run_terminal_command':
    case 'run_terminal_cmd':
    case 'bash':
    case 'pwsh':
    case 'shell':
    case 'execute':
    case 'run_command':
    case 'terminal':
      return true
    default:
      return false
  }
}
