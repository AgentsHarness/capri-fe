import type { AcpEvent } from '../../../api/types'
import type { ChatState, McpServerInfo, SetState } from '../types'
import { runtimeStatus } from '../../../api/hostSettings'
import { paneOf } from '../../paneScope'
import { applyRuntimeCatalog } from '../runtimes'
import { globalsFor } from '../globals'
import { commandAccess } from '../commandAccess'
import { loadHistoryWithTaskProbe } from '../loadHistory'
import { hasPendingInteraction } from '../pending'
import { workspaceScope } from '../workspace'
import { applyMcpInitProgress } from '../followUps'
import { applyRosterPatch, parseRosterPatch } from '../rosterPatch'
import { isForeignSession } from './wire'

function strField(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

/**
 * Apply `x.ai/git_head_changed` to the status-bar gitInfo.
 * TUI `handle_git_head_changed` routes by payload session id; a
 * notification for another session (or a subagent) must not paint
 * this view. Envelope sessionId is the host withSid tag — payload
 * sessionId wins when both are present (active-session fallback can
 * mis-tag the envelope).
 */
export function applyGitHeadChanged(
  set: SetState,
  get: () => ChatState,
  params: Record<string, unknown> | undefined,
  envelopeSessionId?: string,
): void {
  const { runtime } = globalsFor(get)
  const p = params ?? {}
  const sid =
    strField(p.sessionId) || strField(p.session_id) || envelopeSessionId || undefined
  if (sid && sid !== get().sessionId) return
  if (p.filesChanged === true) {
    if (p.cwd === get().cwd && get().historyWriteScope !== workspaceScope(get())) {
      set({ workspaceGitRevision: (get().workspaceGitRevision ?? 0) + 1 })
      void get().refreshGitInfo()
    }
    return
  }
  const raw = p.branch
  const branch = raw == null ? undefined : String(raw)
  runtime.gitInfoEpoch += 1
  const prev = get().gitInfo
  const isWorktree = !!(p.isWorktree ?? p.is_worktree)
  const mainRepoRaw = p.mainRepo ?? p.main_repo
  const mainRepo = mainRepoRaw == null ? undefined : String(mainRepoRaw)
  const downgrade = prev?.isWorktree === true && !isWorktree && !mainRepo
  set({
    gitInfo: {
      branch: branch === '' ? '(detached)' : branch,
      isWorktree: downgrade ? true : isWorktree,
      mainRepo: downgrade ? (prev.mainRepo ?? undefined) : mainRepo,
    },
  })
}

export function handleExtSessionEvent(
  set: SetState,
  get: () => ChatState,
  ev: AcpEvent,
): boolean {
  switch (ev.type) {
      // task_backgrounded / task_completed / monitor_event / background_tasks /
      // yolo_mode_changed 已由归一入口（events/normalize.ts）转交到
      // events/sessionNotif.ts 的唯一分发点——本文件不再重复注册。
      case 'git_head_changed': {
        applyGitHeadChanged(
          set,
          get,
          (ev.params ?? {}) as Record<string, unknown>,
          (ev as { sessionId?: string }).sessionId,
        )
        break
      }
      case 'mcp_tools_changed':
      case 'mcp_servers_updated':
      case 'mcp_server_status': {
        // 会话级：MCP 服务列表随会话切换清空，别的会话的状态不能画进来。
        if (isForeignSession(ev as never, get().sessionId)) break
        // Grok 在删除和禁用服务时都会延迟发出 config_removed。以配置列表为准，
        // 避免把已删除的服务重新画成故障行，或丢掉已禁用服务的开关。
        if (ev.type !== 'mcp_server_status' || ev.params?.reason === 'config_removed') {
          set({ mcpVersion: get().mcpVersion + 1 })
          void get().syncMcpServers()
          break
        }
        const p = ev.params ?? {}
        const name = p.name ? String(p.name) : ''
        if (!name) break
        const existing = get().mcpServers.find((s) => s.name === name)
        const status = p.status ? String(p.status) : existing?.status
        // `reason` 每条事件都带（成功转移也有：首次握手完成 = initialized），
        // `detail` 只在失败事件里出现。带 status 的事件是完整快照，缺失的
        // detail 视为「本轮无诊断」清掉，否则恢复健康后旧的握手错误会一直挂着。
        const fullSnapshot = p.status != null
        const row: McpServerInfo = {
          ...existing,
          name,
          source: existing?.source ?? (p.source ? String(p.source) : undefined),
          status,
          reason: p.reason
            ? String(p.reason)
            : fullSnapshot
              ? undefined
              : existing?.reason,
          detail: p.detail
            ? String(p.detail)
            : fullSnapshot
              ? undefined
              : existing?.detail,
        }
        set({
          mcpServers: [
            ...get().mcpServers.filter((s) => s.name !== name),
            row,
          ],
        })
        break
      }
      case 'mcp_init_progress': {
        // x.ai/mcp/init_progress → mcp_init_progress (host bridge.go
        // forwards params verbatim; shell emits camelCase {total,
        // connected, sessionId} — acp_session_impl/mcp.rs). The TUI
        // status-bar chip is `MCP (connected/total)`; the startup seed
        // total==0 renders "Starting session…". No scrollback row.
        // 会话级（params.sessionId 是 agent 自报的会话）：别的会话的初始化
        // 进度不能改写本会话的 MCP 芯片。
        if (isForeignSession(ev as never, get().sessionId)) break
        applyMcpInitProgress(set, ev.params)
        break
      }
      case 'sessions_changed': {
        // 宿主对运行态翻转（busy ⇄ idle、待审批）发的是行级补丁：直接合并，
        // 不整表重拉。名册结构变化（建 / 删 / 载入 / 改名 / rewind）仍然只有
        // 空 params，那种情况必须重读列表。
        if (ev.params?.runtimesChanged === true && !get().guestIdentity) {
          // Settings may have been saved in another tab or from the tray.
          void runtimeStatus(undefined, false, paneOf(get).transport)
            .then(status => applyRuntimeCatalog(set, get, status))
            .catch(() => { /* A new hello also carries the runtime catalog. */ })
        }
        const patch = parseRosterPatch(ev.params)
        if (!patch) {
          // An idle recipient can be open here even after its native peer
          // was released. Only its own background commit needs a new page.
          const sid = strField((ev.params as Record<string, unknown> | undefined)?.historySessionId)
          const s = get()
          if (sid && sid === s.sessionId && s.cwd && commandAccess(s).idle && !hasPendingInteraction(s) &&
              s.historyWriteScope !== workspaceScope(s) && !s.pendingBranch) {
            void loadHistoryWithTaskProbe(get, sid, s.cwd)
          }
          void get().refreshSessionLists()
          break
        }
        const { unknown } = applyRosterPatch(set, get, patch)
        // 补丁里有会话不在本地名册：另一台客户端刚建的，本地连 cwd / 摘要
        // 都还没有，走一次整表拉。这是纠正而不是可合并的重复触发，绕过
        // 节流窗口立刻发，别让侧边栏在旧名册上多停 400ms。
        if (unknown > 0) {
          void get().refreshSessionLists(1, { immediate: true })
        }
        break
      }
      case 'hosts_changed':
        // Hub-level: a host paired / came online / dropped off.
        void get().refreshHosts()
        break
      case 'subscribers_changed':
        // Hub-level: 在线 FE 订阅数变了（有页面连上/离开）。顶栏 host 块
        // 右侧展示；不是数字（老 hub / 坏帧）就保持原值。
        if (typeof ev.count === 'number') set({ feSubscribers: ev.count })
        break
    default:
      return false
  }
  return true
}
