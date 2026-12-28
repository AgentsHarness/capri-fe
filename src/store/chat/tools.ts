import { paneService } from '../paneScope'
import { resultFields } from '../../scrollback/toolResult'
import { isExecuteToolFunctionName, mergeToolInput, toolRawInput } from '../../scrollback/toolInput'
import type { ToolCall } from '../../api/types'
import type { ChatState } from './types'
import { nonBlankStr, wireTaskId } from './util'

export { isExecuteToolFunctionName, toolRawInput }

export function extractTarget(tc: ToolCall): string {
  const count = tc.toolFormat === 'patch.v1' && resultFields(tc).fileCount
  if (count && count > 1) return `${count} files`
  const ri = toolRawInput(tc)
  if (!ri) return tc.title || ''
  const s =
    (ri.path as string) ||
    (ri.filePath as string) ||
    (ri.command as string) ||
    (ri.query as string) ||
    (ri.url as string) ||
    (ri.pattern as string) ||
    tc.title ||
    ''
  return String(s)
}

export function toolTitle(tc: ToolCall): string {
  return typeof tc.title === 'string' ? tc.title : ''
}

export function toolVariant(tc: ToolCall): string | undefined {
  const v = toolRawInput(tc)?.variant
  return typeof v === 'string' ? v : undefined
}

/**
 * TUI is_bg_plumbing_tool — get/kill/wait task tools dump stdout into the
 * model; UI already has the bg_task row + dblclick viewer.
 *
 * Wire note: the *final* completed update often rewrites title to
 * `"npm run dev (taskId)"` and clears rawInput, leaving only
 * `rawOutput: { type: "TaskOutput", Result: {…} }`. Match that shape too
 * or the log reappears as "Ran other".
 */
export function isBgPlumbingTool(tc: ToolCall): boolean {
  const title = toolTitle(tc)
  if (
    title === 'get_command_or_subagent_output' ||
    title === 'kill_command_or_subagent' ||
    title === 'wait_commands_or_subagents' ||
    title === 'get_task_output' ||
    title === 'kill_task' ||
    title === 'wait_tasks' ||
    title === 'get_task_or_subagent_output' ||
    title === 'kill_task_or_subagent' ||
    title === 'wait_tasks_or_subagents' ||
    title === 'AwaitShell' ||
    title === 'Await'
  ) {
    return true
  }
  if (
    title.startsWith('Await:') ||
    title.startsWith('Sleep ') ||
    title.startsWith('Wait tasks:') ||
    title.startsWith('Kill task:') ||
    // Display titles stamped on tool_call_update
    title.startsWith('Get task output') ||
    title.startsWith('Get command output') ||
    title.startsWith('Wait tasks') ||
    title.startsWith('Kill task')
  ) {
    return true
  }
  const variant = toolVariant(tc)
  if (
    variant === 'TaskOutput' ||
    variant === 'KillTask' ||
    variant === 'WaitTasks'
  ) {
    return true
  }
  // Final completed update: rawInput cleared, TaskOutput only in rawOutput.
  const ro = toolRawOutput(tc)
  if (ro && typeof ro === 'object' && !Array.isArray(ro)) {
    const t = (ro as { type?: unknown }).type
    if (t === 'TaskOutput' || t === 'KillTask' || t === 'WaitTasks') return true
  }
  return false
}

/** ACP ToolCall raw_output (camelCase or snake_case wire). */
export function toolRawOutput(tc: ToolCall): unknown {
  return tc.rawOutput ?? (tc as { raw_output?: unknown }).raw_output
}

/** TUI is_bg_tool — execute with is_background; BgTask block owns the row. */
export function isBgExecuteTool(tc: ToolCall): boolean {
  const kind = String(tc.kind || '').toLowerCase()
  const title = toolTitle(tc)
  const looksLikeExecute = kind === 'execute' || isExecuteToolFunctionName(title)
  if (!looksLikeExecute) return false
  const ri = toolRawInput(tc)
  if (!ri) return false
  const bg = ri.is_background ?? ri.background ?? ri.isBackground
  return bg === true
}

/** Agent stamps direct-bash (`!`) execute calls with this id prefix. */
export const BASH_MODE_TOOL_ID_PREFIX = 'bash-mode-'

/** TUI bash_mode: direct-bash execute block (Composer `!` shell mode). */
export function isBashModeTool(tc: ToolCall): boolean {
  const meta = (tc._meta ?? (tc as { meta?: unknown }).meta) as
    | { bash_mode?: unknown }
    | undefined
  if (meta?.bash_mode === true) return true
  const id = toolCallIdOf(tc)
  return !!id && id.startsWith(BASH_MODE_TOOL_ID_PREFIX)
}

/** TUI is_task_tool — subagent spawn (SubagentBlock owns the row). */
export function isTaskSpawnTool(tc: ToolCall): boolean {
  const title = toolTitle(tc)
  if (title === 'task' || title === 'Task' || title === 'spawn_subagent') return true
  const v = toolVariant(tc)
  return v === 'Task' || v === 'SpawnSubagent' || v === 'spawn_subagent'
}

export function isTodoTool(tc: ToolCall): boolean {
  const title = toolTitle(tc)
  if (title === 'todo_write' || title === 'TodoWrite' || title === 'Updating plan')
    return true
  const v = toolVariant(tc)
  return v === 'TodoWrite' || v === 'todo_write' || v === 'UpdateTodos'
}

/** agy sends the whole plan as tool input. Lite history retains args even when rawInput is omitted. */
export function agySteps(tc: ToolCall): unknown[] | undefined {
  if (tc.runtimeId !== 'agy' || tc.status === 'failed') return
  const name = nonBlankStr(tc.name) ?? toolTitle(tc).replace(/^Run /, '')
  if (name !== 'update_steps') return
  const args = tc.args
  const steps = toolRawInput(tc)?.steps ??
    (args && typeof args === 'object' && 'steps' in args ? args.steps : undefined)
  // An explicit empty snapshot clears the panel. Bad input should leave the last plan intact.
  if (Array.isArray(steps) && steps.every(step => nonBlankStr(step?.title))) {
    return steps
  }
}

export function isGoalTool(tc: ToolCall): boolean {
  const title = toolTitle(tc)
  if (title === 'update_goal' || title.startsWith('Goal:')) return true
  const v = toolVariant(tc)
  return v === 'UpdateGoal' || v === 'WorkflowSignal'
}

export function isSchedulerTool(tc: ToolCall): boolean {
  const title = toolTitle(tc)
  if (title.startsWith('scheduler_')) return true
  const v = toolVariant(tc)
  return !!v && v.startsWith('Scheduler')
}

export function isWorkflowTool(tc: ToolCall): boolean {
  const title = toolTitle(tc)
  const v = toolVariant(tc)
  const isWorkflow = title === 'workflow' || v === 'Workflow'
  if (!isWorkflow) return false
  const ri = toolRawInput(tc)
  const validateOnly =
    title.startsWith('Validating workflow') || ri?.validate_only === true
  return !validateOnly
}

/**
 * TUI handle_tool_call suppress list + bg-deferred execute.
 * Logs for background tasks must not appear as "Ran other" tool rows —
 * they live in the bg_task entry (double-click / Enter → BlockViewer).
 */
export function shouldSuppressToolFromScrollback(tc: ToolCall): boolean {
  // Pi extensions can share these names without emitting Grok's replacement rows.
  if (resultFields(tc).preserveOutput) return false
  return (
    isBgPlumbingTool(tc) ||
    isBgExecuteTool(tc) ||
    isTaskSpawnTool(tc) ||
    isTodoTool(tc) ||
    isGoalTool(tc) ||
    isSchedulerTool(tc) ||
    isWorkflowTool(tc)
  )
}

/** toolCallId from camelCase or snake_case wire. */
export function toolCallIdOf(tc: ToolCall): string | undefined {
  const id =
    tc.toolCallId ??
    (tc as { tool_call_id?: unknown }).tool_call_id ??
    (tc as { id?: unknown }).id
  return typeof id === 'string' && id ? id : undefined
}

/**
 * Agent 扩展 tool-call 分类（tool_call `_meta["x.ai/tool"].kind`，
 * 1.0.9+ 起新增 `active_agent_message` 等，版本号之外的前向值都容忍）。
 * 官方顶层 `kind` 对这些调用恒为 `other`，扩展分类只用于动词渲染。
 */
export function xaiToolKind(tc: ToolCall): string | undefined {
  const meta = tc._meta as Record<string, unknown> | undefined
  const xai = meta?.['x.ai/tool']
  if (!xai || typeof xai !== 'object' || Array.isArray(xai)) return undefined
  const k = (xai as Record<string, unknown>).kind
  return typeof k === 'string' && k ? k : undefined
}

/**
 * tool_call 行的分类名：扩展分类（x.ai/tool.kind）优先于官方顶层 kind
 * ——`active_agent_message` 的顶层 kind 恒为 `other`，取官方值会把新
 * 调用渲染成泛型 "Ran"。更新路径的 merged 对象同款优先序。
 */
export function toolKindName(tc: ToolCall, fallback: string | undefined): string {
  // Wire may carry a non-string kind (typed as string, never validated) —
  // a cast would poison entry.kindName and blow up every .toLowerCase()
  // consumer (toolFamily / toolHeader / verbGroupKind) at render time.
  const wireKind = typeof tc.kind === 'string' ? tc.kind : ''
  return xaiToolKind(tc) || wireKind || fallback || 'other'
}

/**
 * When a suppressed get_task_output completes, fold its Result.output into
 * the matching bg_task entry so dblclick viewer has the log without a
 * separate "Ran other" row.
 */
export function absorbTaskOutputIntoBgTask(
  get: () => ChatState,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  set: (partial: any) => void,
  tc: ToolCall,
): void {
  const ro = toolRawOutput(tc)
  if (!ro || typeof ro !== 'object' || Array.isArray(ro)) return
  const obj = ro as Record<string, unknown>
  if (obj.type !== 'TaskOutput') return
  const result = (obj.Result ?? obj.result) as Record<string, unknown> | undefined
  if (!result || typeof result !== 'object') return
  const taskId = wireTaskId(result.task_id, result.taskId)
  if (!taskId) return
  const output =
    typeof result.output === 'string'
      ? result.output
      : typeof result.stdout === 'string'
        ? result.stdout
        : undefined
  if (output == null) return
  const entryId = get().bgTaskIndex[taskId]
  if (!entryId) return
  const cmd =
    nonBlankStr(result.command) ?? nonBlankStr(result.display_command)
  set({
    entries: get().entries.map((e) => {
      if (e.id !== entryId || e.kind !== 'bg_task') return e
      const nextOut =
        output.length >= (e.output?.length ?? 0) ? output : e.output
      return {
        ...e,
        output: nextOut,
        command: cmd || e.command,
      }
    }),
  })
}

export const toolsFor = paneService(() => {
  /**
   * Tool call IDs suppressed from scrollback (TUI suppressed_tools +
   * bg_deferred_tools). Cleared when the transcript is reset.
   */
  const suppressedToolIds = new Set<string>()
  // An agy completion may carry just the ID. Commit the snapshot only on success.
  const pendingStepCalls = new Map<string, ToolCall>()

  function clearSuppressedTools() {
    suppressedToolIds.clear()
    pendingStepCalls.clear()
  }

  return { suppressedToolIds, pendingStepCalls, clearSuppressedTools }
})

export const { suppressedToolIds, clearSuppressedTools } = toolsFor()

/** Bash rawOutput payload from execute tool streaming. */
export function bashRawOutput(tc: ToolCall): Record<string, unknown> | null {
  const ro = toolRawOutput(tc)
  if (!ro || typeof ro !== 'object' || Array.isArray(ro)) return null
  const obj = ro as Record<string, unknown>
  const t = obj.type
  if (t === 'Bash' || t === 'bash') return obj
  return null
}

/**
 * History page-boundary orphan: streaming Bash tool_call_update with no
 * matching tool_call in the loaded page (and thus no is_background flag).
 * On "start acpfe" the last 100 envelopes are almost all of these — FE used
 * to invent "Ran other" rows and dump host/vite logs into scrollback.
 */
export function isOrphanBashStreamUpdate(tc: ToolCall): boolean {
  const bash = bashRawOutput(tc)
  if (!bash) return false
  // Full tool_call with is_background is handled by isBgExecuteTool.
  if (isBgExecuteTool(tc)) return true
  // Composer `!` completions reuse the orphan-looking shape (no title/kind,
  // often truncated:true) but belong on the execute row, not a bg_task.
  if (isBashModeTool(tc)) return false
  const title = toolTitle(tc)
  const kind = tc.kind
  // Typical orphan shape: no title, no kind, status in_progress, Bash body.
  if (!title && (kind == null || kind === '' || String(kind).toLowerCase() === 'other')) {
    return true
  }
  return false
}

/** Decode Bash `output` / `output_delta` (UTF-8 string or JSON byte array). */
export function decodeBashBytes(v: unknown): string | undefined {
  if (typeof v === 'string') return v && v !== '[]' ? v : undefined
  if (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'number')) {
    try {
      return new TextDecoder().decode(Uint8Array.from(v as number[]))
    } catch {
      return undefined
    }
  }
  return undefined
}

function bashFieldTruncated(v: unknown): boolean {
  return v === true || v === 'True' || v === 'true'
}

/** Pull human-readable stdout from a Bash rawOutput object. */
export function bashOutputText(bash: Record<string, unknown>): string | undefined {
  if (typeof bash.output_for_prompt === 'string' && bash.output_for_prompt) {
    return bash.output_for_prompt
  }
  if (typeof bash.outputForPrompt === 'string' && bash.outputForPrompt) {
    return bash.outputForPrompt
  }
  return decodeBashBytes(bash.output) ?? decodeBashBytes(bash.stdout)
}

/**
 * Merge a live/replay tool_call_update onto the existing call.
 *
 * Same field-precedence as TUI `merge_tool_call_update`, plus bash stdout:
 * - `output_delta` appends (empty delta = reset);
 * - a later `truncated` summary must not clobber a longer streamed buffer
 *   (`!` bash_mode: terminal sends the full buffer, then agent restates the
 *   last 10 lines with `... (N lines)`).
 */
export function mergeToolCall(base: ToolCall, update: ToolCall): ToolCall {
  const merged: ToolCall = { ...base, ...update }
  const baseMeta = base._meta
  const updateMeta = update._meta
  if (
    baseMeta &&
    typeof baseMeta === 'object' &&
    !Array.isArray(baseMeta) &&
    updateMeta &&
    typeof updateMeta === 'object' &&
    !Array.isArray(updateMeta)
  ) {
    merged._meta = { ...baseMeta, ...updateMeta }
  } else if (baseMeta && updateMeta == null) {
    merged._meta = baseMeta
  }
  const patch = toolRawInput(update)
  if (patch) {
    merged.rawInput = mergeToolInput(toolRawInput(base), patch)
  } else if (update.rawInput == null && update.raw_input == null) {
    const previous = toolRawInput(base)
    if (previous) merged.rawInput = previous
  }
  if ('rawOutput' in update || 'raw_output' in update) {
    merged.rawOutput = mergeBashRawOutput(toolRawOutput(base), toolRawOutput(update))
  }
  return merged
}

function mergeBashRawOutput(prev: unknown, next: unknown): unknown {
  if (next == null) return prev
  if (prev == null) return next
  const prevBash = bashShape(prev)
  const nextBash = bashShape(next)
  if (!prevBash || !nextBash) return next

  const delta = nextBash.output_delta ?? nextBash.outputDelta
  if (delta != null) {
    const prevText = decodeBashBytes(prevBash.output) ?? decodeBashBytes(prevBash.stdout) ?? ''
    if (Array.isArray(delta) && delta.length === 0) {
      return { ...prevBash, ...nextBash, output: '', output_delta: undefined }
    }
    const deltaText = decodeBashBytes(delta) ?? ''
    const combined = prevText + deltaText
    return {
      ...prevBash,
      ...nextBash,
      output: combined,
      output_delta: undefined,
      truncated: false,
    }
  }

  const prevText =
    decodeBashBytes(prevBash.output) ?? decodeBashBytes(prevBash.stdout) ?? ''
  const nextText = decodeBashBytes(nextBash.output) ?? ''
  const nextTrunc = bashFieldTruncated(nextBash.truncated)
  const prevTrunc = bashFieldTruncated(prevBash.truncated)
  const nextIsTailSummary = /^\.\.\. \(\d+ lines\)\n/.test(nextText)
  const prevIsTailSummary = /^\.\.\. \(\d+ lines\)\n/.test(prevText)
  // Agent bash_mode restates the last 10 lines after the terminal already
  // sent the full buffer. The summary can be *longer* than short commands
  // (it prefixes `... (N lines)`), so compare truncation/shape, not length.
  if (
    prevText &&
    ((nextTrunc && !prevTrunc) || (nextIsTailSummary && !prevIsTailSummary))
  ) {
    return {
      ...nextBash,
      output: prevBash.output,
      output_for_prompt:
        typeof prevBash.output_for_prompt === 'string'
          ? prevBash.output_for_prompt
          : nextBash.output_for_prompt,
      truncated: false,
      total_bytes: prevBash.total_bytes ?? prevText.length,
    }
  }
  return next
}

function bashShape(ro: unknown): Record<string, unknown> | null {
  if (!ro || typeof ro !== 'object' || Array.isArray(ro)) return null
  const obj = ro as Record<string, unknown>
  const t = obj.type
  if (t === 'Bash' || t === 'bash') return obj
  const nested = obj.Bash ?? obj.bash
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return nested as Record<string, unknown>
  }
  return null
}

/**
 * Fold orphan Bash stream output into a bg_task row matched by command.
 * Does nothing when no matching task exists yet (timeline / live list will
 * create the row; later streams can attach once the index is populated).
 */
export function absorbBashOutputIntoBgTask(
  get: () => ChatState,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  set: (partial: any) => void,
  tc: ToolCall,
): void {
  const bash = bashRawOutput(tc)
  if (!bash) return
  const cmd =
    nonBlankStr(bash.command) ??
    nonBlankStr(toolRawInput(tc)?.command)
  const output = bashOutputText(bash)
  if (!cmd && !output) return

  // Prefer exact command match; fall back to suffix / includes.
  const entries = get().entries
  let entryId: string | undefined
  if (cmd) {
    const exact = entries.find(
      (e) => e.kind === 'bg_task' && e.command === cmd,
    )
    if (exact) entryId = exact.id
    if (!entryId) {
      const loose = entries.find(
        (e) =>
          e.kind === 'bg_task' &&
          !!e.command &&
          (e.command.endsWith(cmd) ||
            cmd.endsWith(e.command) ||
            e.command.includes(cmd) ||
            cmd.includes(e.command)),
      )
      if (loose) entryId = loose.id
    }
  }
  if (!entryId) return
  if (output == null) return
  set({
    entries: get().entries.map((e) => {
      if (e.id !== entryId || e.kind !== 'bg_task') return e
      const nextOut =
        output.length >= (e.output?.length ?? 0) ? output : e.output
      return {
        ...e,
        output: nextOut,
        command: cmd || e.command,
      }
    }),
  })
}
