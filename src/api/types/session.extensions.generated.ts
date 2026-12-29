// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export const AskUserQuestionModeValues = ["default","plan"] as const
export type AskUserQuestionMode = typeof AskUserQuestionModeValues[number]

export type AskQuestion = {
  id?: string
  question: string
  options: AskQuestionOption[]
  multiSelect?: boolean
}

export type AskQuestionOption = {
  label: string
  description?: string
  preview?: string
  id?: string
}

export type AskUserQuestionReq = {
  sessionId?: string
  toolCallId?: string
  mode?: AskUserQuestionMode
  questions: AskQuestion[]
}

export type BashCommandScope = {
  commandParts: string[]
  isGlob: boolean
}

export type CustomModelFilters = {
  hidden: string[]
  disabled: string[]
}

export type ExitPlanModeReq = {
  sessionId?: string
  toolCallId?: string
  planContent?: string
}

export type ExtensionSkill = {
  name: string
  scope?: string
  path?: string
  enabled?: boolean
}

export type ModelOption = {
  modelId: string
  supportsFast?: boolean
  fast?: boolean
  available?: boolean
  supportsImages?: boolean
  name?: string
  description?: string
  agentType?: string
  baseUrl?: string
  reasoningEffort?: string
  supportsReasoningEffort?: boolean
  reasoningEfforts?: ReasoningEffortOption[]
  contextWindow?: number
  contextWindows?: number[]
  contextWindowSelection?: number
}

export type PersonaIO = {
  name: string
  "type": string
  required: boolean
  description?: string
}

export type PersonaRow = {
  name: string
  description?: string
  instructions?: string
  instructionsFile?: string
  scope: string
  path?: string
  deletable: boolean
  model?: string
  reasoningEffort?: string
  defaultIsolation?: string
  inputs: PersonaIO[]
  outputs: PersonaIO[]
  hasInputs: boolean
  hasOutputs: boolean
  instructionsTruncated?: boolean
}

export type ReasoningEffortOption = {
  id: string
  label: string
  value: string
  "default"?: boolean
}

export type ToolCall = {
  toolCallId?: string
  title?: string
  kind?: string
  status?: string
  toolFormat?: string
  mediaMime?: string
  taskFold?: boolean
  rawInput?: Record<string, unknown>
  rawOutput?: unknown
  content?: unknown
  locations?: unknown
}
