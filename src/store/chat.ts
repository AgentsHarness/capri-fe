/**
 * Chat store public API.
 *
 * Implementation lives in `src/store/chat/` (domain modules):
 *   store.ts / actions/*     zustand create + action slices
 *   events.ts / events/*     live SSE handlers by event family
 *   loadHistory.ts etc.      session load / continue / paginate
 *   types.ts / typesPublic   ChatState + exported UI types
 *   envelope* / historyPage  replay + pagination
 *   turnStatus.ts / turnLifecycle.ts  status / finalize / adopt / settle
 *   modePersist.ts / modeView.ts / modeApply.ts  permission / plan
 *
 * Existing imports (`from './store/chat'`) stay stable.
 */
export { useChatStore } from './chat/store'
export {
  formatTurnDuration,
  planTodos,
  stillRunningCue,
} from './chat/format'
export type {
  ExtensionsTab,
  FileSearchMatch,
  FileSearchState,
  FocusMode,
  McpInitProgress,
  McpServerInfo,
  TodoCounts,
  TodoItem,
  ViewerTask,
  WorkflowRun,
} from './chat/types'
