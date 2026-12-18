import { SESSION_PATH, type ExtensionKey } from '../types/session.generated'
import type { Target } from '../types/session.payloads.generated'
import type { TransportCore } from '../transport'
import { newIdempotencyKey } from '../idempotency'
import { postResult, unwrapExtResult } from './core'

export type NativeAction = {
  key: ExtensionKey
  path: typeof SESSION_PATH[keyof typeof SESSION_PATH]
  action: string
  write?: boolean
  live?: boolean
  workspace?: 'mkdir'
}

// Only operations bound to a specific interaction can cross the provider boundary.
export const native = {
  threadOverview: { key: 'codex.context', path: SESSION_PATH.CodexContext, action: 'overview' },
  searchThread: { key: 'codex.context', path: SESSION_PATH.CodexContext, action: 'occurrences' },
  threadMemory: { key: 'codex.memory', path: SESSION_PATH.CodexMemory, action: 'read' },
  setThreadMemory: { key: 'codex.memory.manage', path: SESSION_PATH.CodexMemoryManage, action: 'mode', write: true },
  submissions: { key: 'codex.submissions', path: SESSION_PATH.CodexSubmissions, action: '' },
  removeSubmission: { key: 'codex.submissions.manage', path: SESSION_PATH.CodexSubmissionsManage, action: 'delete', write: true, live: true },
  codexImage: { key: 'codex.turns', path: SESSION_PATH.CodexTurns, action: 'image' },
  reloadMcp: { key: 'codex.mcp.manage', path: SESSION_PATH.CodexMcpManage, action: 'reload', write: true },
  subscriptions: { key: 'codex.mcp.stream', path: SESSION_PATH.CodexMcpEvents, action: 'events' },
  unsubscribe: { key: 'codex.mcp.stream', path: SESSION_PATH.CodexMcpStream, action: 'stop', write: true, live: true },
  processes: { key: 'codex.processes', path: SESSION_PATH.CodexProcesses, action: 'list' },
  killProcess: { key: 'codex.processes.manage', path: SESSION_PATH.CodexProcessInput, action: 'kill', write: true, live: true, workspace: 'mkdir' },
  monitors: { key: 'codex.files', path: SESSION_PATH.CodexFiles, action: 'monitors' },
  stopMonitor: { key: 'codex.files', path: SESSION_PATH.CodexProcessWatch, action: 'stop', write: true, live: true },
  samples: { key: 'codex.turns', path: SESSION_PATH.CodexTurns, action: 'samples' },
  stopSample: { key: 'codex.turns.manage', path: SESSION_PATH.CodexSample, action: 'cancel', write: true, live: true },
  calls: { key: 'codex.realtime', path: SESSION_PATH.CodexRealtime, action: 'streams' },
  endCall: { key: 'codex.realtime.manage', path: SESSION_PATH.CodexRealtimeManage, action: 'stop', write: true, live: true },

  schedules: { key: 'dsh.schedule', path: SESSION_PATH.DSHSchedule, action: 'list' },
  newSchedule: { key: 'dsh.schedule.manage', path: SESSION_PATH.DSHScheduleManage, action: 'create', write: true, live: true, workspace: 'mkdir' },
  updateSchedule: { key: 'dsh.schedule.manage', path: SESSION_PATH.DSHScheduleManage, action: 'update', write: true, live: true, workspace: 'mkdir' },
  deleteSchedule: { key: 'dsh.schedule.manage', path: SESSION_PATH.DSHScheduleManage, action: 'delete', write: true, live: true, workspace: 'mkdir' },
  sideChats: { key: 'dsh.sidechat', path: SESSION_PATH.DSHSidechat, action: 'list' },
  askSide: { key: 'dsh.sidechat.manage', path: SESSION_PATH.DSHSidechatManage, action: 'create', write: true, live: true, workspace: 'mkdir' },
  readSide: { key: 'dsh.sidechat', path: SESSION_PATH.DSHSidechat, action: 'read' },
  stopSide: { key: 'dsh.sidechat.manage', path: SESSION_PATH.DSHSidechatManage, action: 'cancel', write: true, live: true, workspace: 'mkdir' },
  probeMcp: { key: 'dsh.mcp.manage', path: SESSION_PATH.DSHMcpManage, action: 'probe', write: true },
  restartMcp: { key: 'dsh.mcp.manage', path: SESSION_PATH.DSHMcpManage, action: 'restart', write: true },
  dshAuth: { key: 'dsh.mcp.auth', path: SESSION_PATH.DSHMcpAuth, action: 'status', write: true },
  dshCancel: { key: 'dsh.mcp.auth', path: SESSION_PATH.DSHMcpAuth, action: 'cancel', write: true },
  dshLogout: { key: 'dsh.mcp.auth', path: SESSION_PATH.DSHMcpAuth, action: 'logout', write: true },
  delivered: { key: 'dsh.documents', path: SESSION_PATH.DSHDocuments, action: 'delivered' },
  attachments: { key: 'dsh.documents', path: SESSION_PATH.DSHDocuments, action: 'attachments' },
  shares: { key: 'dsh.share', path: SESSION_PATH.DSHShare, action: 'list' },
  stopShare: { key: 'dsh.share.manage', path: SESSION_PATH.DSHShareManage, action: 'stop', write: true, live: true, workspace: 'mkdir' },
  terminals: { key: 'dsh.terminal', path: SESSION_PATH.DSHTerminal, action: 'list' },
  closeTerminal: { key: 'dsh.terminal.manage', path: SESSION_PATH.DSHTerminalManage, action: 'close', write: true, live: true, workspace: 'mkdir' },
  userTerminals: { key: 'dsh.terminal', path: SESSION_PATH.DSHTerminal, action: 'panelList' },
  terminalTools: { key: 'dsh.terminal.manage', path: SESSION_PATH.DSHTerminalManage, action: 'panelTools', write: true, live: true, workspace: 'mkdir' },
  closeUserTerminal: { key: 'dsh.terminal.manage', path: SESSION_PATH.DSHTerminalManage, action: 'panelClose', write: true, live: true, workspace: 'mkdir' },

  reconnectMcp: { key: 'pi.mcp.manage', path: SESSION_PATH.PiMcpManage, action: 'reconnect', write: true, workspace: 'mkdir' },
  piAuth: { key: 'pi.mcp.auth', path: SESSION_PATH.PiMcpAuth, action: 'status', write: true },
  piCallback: { key: 'pi.mcp.auth', path: SESSION_PATH.PiMcpAuth, action: 'redirect', write: true },
  piCancel: { key: 'pi.mcp.auth', path: SESSION_PATH.PiMcpAuth, action: 'cancel', write: true },
  piLogout: { key: 'pi.mcp.auth', path: SESSION_PATH.PiMcpAuth, action: 'logout', write: true },
  retryState: { key: 'pi.session', path: SESSION_PATH.PiSession, action: 'state' },
  stopRetry: { key: 'pi.session.manage', path: SESSION_PATH.PiRetryAbort, action: 'abort', write: true, live: true },

  hunks: { key: 'grok.changes', path: SESSION_PATH.GrokChanges, action: 'hunks' },
  grokTerminals: { key: 'grok.terminal', path: SESSION_PATH.GrokTerminal, action: 'list' },
  stopTerminal: { key: 'grok.terminal.manage', path: SESSION_PATH.GrokTerminalManage, action: 'stop', write: true, live: true, workspace: 'mkdir' },
} satisfies Record<string, NativeAction>

export function nativeRpc(runtimeId: string) {
  const allowed = new Set<NativeAction>(Object.values(native).filter(item => item.key.startsWith(runtimeId + '.')))
  return async function (this: TransportCore, item: NativeAction, target: Target, params: Record<string, unknown>, signal?: AbortSignal) {
    if (!allowed.has(item) || item.path.split('/')[3] !== runtimeId || !target.sessionId || !target.cwd) {
      throw new Error('操作与当前会话不匹配')
    }
    const result = await postResult(this, item.path, { ...params, action: item.action || undefined, ...target, runtimeId }, {
      signal, timeoutMs: 120000, idempotencyKey: item.write ? newIdempotencyKey() : undefined,
    })
    return item.key === 'grok.changes' ? unwrapExtResult<unknown>(result) : result
  }
}
