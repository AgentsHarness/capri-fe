import type { ScrollEntry, ToolCall } from '../../api/types'
import { currentTaskCommand, matchesTaskCommand } from '../../scrollback/entryState'
import { contentText, toolVerb } from './format'
import type { ChatState } from './types'

type Command = Extract<ScrollEntry, { kind: 'tool' }>
type Task = Extract<ScrollEntry, { kind: 'bg_task' }>

export function preserveCommandResult(command: Command, update: ToolCall): ToolCall {
  if (!command.backgroundTaskId) return update
  const previous = command.raw?.content
  return {
    ...update,
    status: update.status === 'failed' ? 'failed' : command.status,
    content: contentText(previous).length > contentText(update.content).length ? previous : update.content,
  }
}

export function commandResult(command: ScrollEntry | undefined, task: Task): Command | undefined {
  if (task.running || task.status === 'started' || !matchesTaskCommand(command, task)) return

  const status = command.status === 'failed' ? 'failed' : task.status
  const raw = { ...command.raw, status }
  if (task.output && task.output.length > contentText(raw.content).length) {
    raw.content = [{ type: 'content', content: { type: 'text', text: task.output } }]
  }
  return { ...command, raw, status, verb: toolVerb(command.kindName, false), backgroundTaskId: task.taskId }
}

export function commandTaskPatch(state: ChatState, task: Task): Partial<ChatState> | undefined {
  if (!task.toolCallId || !task.taskId) return
  const command = currentTaskCommand(state.entries, task) ?? state.entries.find(entry =>
    entry.kind === 'tool' && entry.backgroundTaskId === task.taskId)
  const result = commandResult(command, task)
  if (!result) return
  const bgTaskIndex = { ...state.bgTaskIndex }
  delete bgTaskIndex[task.taskId]
  return {
    bgTaskIndex,
    entries: state.entries.filter(entry => entry.id !== task.id).map(entry => entry === command ? result : entry),
    ...(state.selectedId === task.id ? { selectedId: result.id } : {}),
    ...(state.viewerEntryId === task.id ? { viewerEntryId: result.id } : {}),
  }
}
