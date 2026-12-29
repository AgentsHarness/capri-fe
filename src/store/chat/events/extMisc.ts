import { currentRuntime, viewRuntime } from '../runtimes'
import { modelAccess } from '../modelCatalog'
import { observedRuntimeMode } from '../runtimeModes'
import { applyCommandUpdate } from '../commandCatalog'
import type { AcpEvent } from '../../../api/types'
import { queueFor } from '../../promptQueue'
import type { ChatState, SetState } from '../types'
import { globalsFor } from '../globals'
import { extractModeFlags, sessionModesPatch } from '../modeApply'
import { modesFor } from '../modePersist'
import { adoptTurn } from '../turnLifecycle'
import { turnIsLive } from '../turnStatus'
import { parseConfigOptions } from '../model'
import { appendEntry } from '../entries'
import { flushLiveStream, sealThought } from '../stream'
import { nid } from '../ids'
import { elicitationFor } from '../../mcpElicitWait'
import { applyConversationRewind } from '../rewind'
import { applyModelIdentity } from '../sessionIdentity'
import { applySessionInfoTitle } from './notifSessionMeta'
import { workspaceScope } from '../workspace'

export function handleExtMiscEvent(
  set: SetState,
  get: () => ChatState,
  ev: AcpEvent,
): boolean {
  const { savePlanMode } = modesFor(get)
  const { runtime } = globalsFor(get)
  const { applyQueueChanged, usePromptQueue } = queueFor(get)
  switch (ev.type) {
      case 'models_update': {
        // 多会话广播（host withSid 约定）：非当前会话的 models_update 直接忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        // 会话切换中忽略：load 时模型映射广播会带新模型的默认 effort
        // （如 low），覆盖 load 响应恢复的用户原档位（如 max）；切换
        // 期间模型状态以 HTTP load 响应为准。
        if (get().historyLoading) break
        const p = (ev.params ?? {}) as Record<string, unknown>
        const access = modelAccess(get())
        if (ev.sessionId && typeof p.currentModelId === 'string' && p.currentModelId !== get().currentModelId && !get().modelWriting) {
          void get().refreshSessionStats?.('correct')
        }
        if (ev.sessionId || (!get().sessionId && access.read)) {
          set((s) => ({ runtimeModelRevision: (s.runtimeModelRevision ?? 0) + 1 }))
        }
        break
      }
      // scheduled_task_created / _deleted / _fired 与 follow_ups 已由归一入口
      // （events/normalize.ts）转交到 events/sessionNotif.ts 的唯一分发点
      // （notifApps），本文件不再重复注册。
      case 'mcp_elicit_complete': {
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        if (ev.elicitationId) {
          elicitationFor(get).dismissUrlWait(
            get().hostId,
            ev.sessionId ?? get().sessionId,
            ev.elicitationId,
            ev.serverName,
          )
        }
        break
      }
      case 'ext_notification': {
        // Unknown extension notification — render a dim status line so nothing
        // is silently dropped (matches the host's generic forwarding).
        appendEntry(set, {
          kind: 'status',
          text: `扩展通知: ${ev.method ?? 'unknown'}`,
        })
        break
      }
      case 'modes_update': {
        const sid = ev.sessionId
        if (currentRuntime(get())?.capabilities.sessionModes) {
          if (sid && sid !== get().sessionId) {
            const flags = extractModeFlags(ev.modes)
            if (typeof flags?.planMode === 'boolean') savePlanMode(sid, flags.planMode)
            break
          }
          if (!sid || sid === get().sessionId) {
            const snap = observedRuntimeMode(get(), ev.modes).runtimeModeSnapshot
            const patch = sessionModesPatch(get, ev.modes)
            if (sid && typeof patch?.planMode === 'boolean') savePlanMode(sid, patch.planMode)
            set(s => ({
              runtimeModeRevision: (s.runtimeModeRevision ?? 0) + 1,
              ...(snap ? { runtimeModeSnapshot: snap } : {}),
              ...(patch ?? {}),
            }))
          }
          break
        }
        // 多会话广播守卫（同 ready/model）：非当前会话的 modes 快照
        // 不得覆盖本会话的模式标志。其它会话只更新 planModes 缓存。
        if (sid && sid !== get().sessionId) {
          const flags = extractModeFlags(ev.modes)
          if (typeof flags?.planMode === 'boolean') {
            savePlanMode(sid, flags.planMode)
          }
          break
        }
        // 当前会话走 sessionModesPatch（含 exit_plan_mode 宽限期）：宽限
        // 内丢掉的 plan-ON 不得写入 planModes 缓存，否则刷新会把刚退出
        // 的 composer 又涂回 plan。
        const patch = sessionModesPatch(get, ev.modes)
        if (sid && typeof patch?.planMode === 'boolean') {
          savePlanMode(sid, patch.planMode)
        }
        set({ modes: ev.modes, ...(patch ?? {}) })
        break
      }
      case 'session_info':
        // 标题写入在 notifSessionMeta.applySessionInfoTitle（规则本身在
        // sessionIdentity.ts，与 session_summary_generated 共用同一套
        // 覆盖规则）。
        applySessionInfoTitle(set, get, ev)
        break
      case 'model': {
        const sid = ev.sessionId
        // 如果是当前会话，更新当前视图的模型显示
        if (!sid || sid === get().sessionId) {
          if (!get().historyLoading) {
            const name =
              (ev.modelName && String(ev.modelName).trim()) ||
              (ev.modelId && String(ev.modelId).trim()) ||
              undefined
            const effort =
              ev.reasoningEffort && String(ev.reasoningEffort).trim()
                ? String(ev.reasoningEffort).trim()
                : undefined
            // 模型身份写入收敛到唯一入口（sessionIdentity.ts）：档位缺失
            // 且模型变了 → 清旧档位；模型没变 → 不动档位。
            applyModelIdentity(set, get, { id: ev.modelId, name, effort })
          }
        }
        // 跨会话同步：更新侧边栏 workspaces 缓存中该会话的 currentModelId，另一端即时响应
        if (sid) {
          const modelId = ev.modelId && String(ev.modelId).trim()
          if (modelId) {
            const nextWorkspaces = get().workspaces.map((ws) => ({
              ...ws,
              sessions: ws.sessions.map((s) =>
                s.sessionId === sid ? { ...s, currentModelId: modelId } : s,
              ),
            }))
            set({ workspaces: nextWorkspaces })
          }
        }
        break
      }
      case 'session_rewound': {
        const sid = ev.sessionId
        if (!sid) break
        if (sid === get().sessionId && get().cwd) {
          if (get().historyWriteScope === workspaceScope(get())) break
          const p = (ev.params ?? {}) as Record<string, unknown>
          const target = (ev as { targetPromptIndex?: unknown }).targetPromptIndex ?? p.targetPromptIndex
          void applyConversationRewind(typeof target === 'number' && Number.isSafeInteger(target) && target >= 0 ? target : undefined, set, get, true)
        }
        void get().refreshSessionLists()
        break
      }
      case 'permissions_reset':
        set({ statusText: '已重置已记忆的权限规则' })
        appendEntry(set, {
          kind: 'session_event',
          text: '已重置已记忆的权限规则',
        })
        break
      case 'config_options_update': {
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        // ACP config options carry the current model id/name and
        // reasoning_effort (composer 模型槽括号档位). Shape parsing lives in
        // model.ts parseConfigOptions — shared with the session/new|load|resume
        // response path so both spellings of the array stay in one place.
        const opts = ev.configOptions
        if (!opts) break
        if (Array.isArray(opts)) {
          const patch = parseConfigOptions(opts)
          const next: Partial<ChatState> = {}
          if (patch.modelId) next.currentModelId = patch.modelId
          if (patch.modelName) next.modelName = patch.modelName
          if (patch.reasoningEffort) next.reasoningEffort = patch.reasoningEffort
          if (Object.keys(next).length > 0) set(next)
        } else if (typeof opts === 'object') {
          // Older rails send a flat object instead of the ACP array.
          const flat = opts as {
            model?: unknown
            modelId?: unknown
            modelName?: unknown
            reasoningEffort?: unknown
          }
          const name =
            (typeof flat.modelName === 'string' && flat.modelName.trim()) ||
            (typeof flat.modelId === 'string' && flat.modelId.trim()) ||
            (typeof flat.model === 'string' && flat.model.trim()) ||
            undefined
          const effort =
            typeof flat.reasoningEffort === 'string' && flat.reasoningEffort.trim()
              ? flat.reasoningEffort.trim()
              : undefined
          if (name || effort) {
            set({
              ...(name ? { modelName: name } : {}),
              ...(effort ? { reasoningEffort: effort } : {}),
            })
          }
        }
        break
      }
      case 'commands_update':
        applyCommandUpdate(get(), set, ev)
        break
      case 'inbox_changed': {
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        const raw = Array.isArray(ev.items) ? ev.items : []
        const items = raw.filter(
          (item): item is NonNullable<typeof ev.items>[number] =>
            !!item && typeof item === 'object' && typeof item.id === 'string' && item.id.length > 0,
        ).map(item => ({
          id: item.id,
          type: typeof item.type === 'string' && item.type ? item.type : 'user',
          delivery: item.delivery === 'queue' ? 'queue' as const : 'steer' as const,
          text: typeof item.text === 'string' ? item.text : '',
          ...(typeof item.imageCount === 'number' && item.imageCount > 0 ? { imageCount: item.imageCount } : {}),
          ...(typeof item.promptId === 'string' && item.promptId ? { promptId: item.promptId } : {}),
          ...(typeof item.createdAt === 'number' ? { createdAt: item.createdAt } : {}),
        }))
        set({ sessionInbox: items })
        break
      }
      case 'announcements_update': {
        // x.ai/announcements/update: { gen, announcements: [{id?, title?,
        // message?, severity?, cta?, …}] } — surface each as a status line so
        // the event is consumed instead of silently dropped. The host/TUI
        // re-pushes the SAME list on every /new, startup, and settings
        // refresh — only append a row when an announcement's content
        // actually changed (dedup by id, content-fallback like the TUI's
        // announcement_hide_key).
        const p = (ev.params ?? {}) as Record<string, unknown>
        const items = Array.isArray(p.announcements) ? p.announcements : []
        for (const a of items) {
          if (!a || typeof a !== 'object') continue
          const o = a as Record<string, unknown>
          const title = typeof o.title === 'string' && o.title ? o.title : ''
          const message = typeof o.message === 'string' && o.message ? o.message : ''
          const sev = typeof o.severity === 'string' && o.severity ? o.severity : ''
          const text = [title, message].filter(Boolean).join(' — ')
          if (!text) continue
          // Key: the announcement id when present, else its rendered content
          // (same fallback semantics as the TUI's announcement_hide_key).
          const rawId = typeof o.id === 'string' ? o.id.trim() : ''
          const key = rawId || `content:${text}`
          const fingerprint = `${sev}\u{1f}${text}`
          if (runtime.displayedAnnouncementFingerprints.get(key) === fingerprint) continue
          runtime.displayedAnnouncementFingerprints.set(key, fingerprint)
          // 上限：超 200 条时清最旧 50 条（Map 迭代序即插入序），防止
          // 公告 id 持续变化（如时间戳类内容键）时 Map 无上限增长。
          if (runtime.displayedAnnouncementFingerprints.size > 200) {
            let dropped = 0
            for (const k of runtime.displayedAnnouncementFingerprints.keys()) {
              runtime.displayedAnnouncementFingerprints.delete(k)
              if (++dropped >= 50) break
            }
          }
          appendEntry(set, {
            kind: 'session_event',
            text,
            warning: sev === 'error' || sev === 'critical',
          })
        }
        break
      }
      case 'session_interjection': {
        if ('runtimeId' in ev && ev.runtimeId && ev.runtimeId !== viewRuntime(get())) break
        // x.ai/session/interjection (typed carrier for interjection.rs's
        // broadcast_interjection): the agent injected a queued follow-up
        // (or an explicit x.ai/interject) into the running turn at a safe
        // gap. Wire params: {sessionId, text, interjectionId?}. Rendered
        // as a user prompt row (with isInterjection marker) so the user sees
        // their steer inline like any other user message.
        const p = (ev.params ?? {}) as Record<string, unknown>
        const text = typeof p.text === 'string' ? p.text.trim() : ''
        const pid = typeof p.interjectionId === 'string' ? p.interjectionId : undefined
        const id = pid ? `interjection:${pid}` : nid()
        if (!text || get().entries.some(e => e.id === id)) break
        const sid = ev.sessionId ?? (typeof p.sessionId === 'string' ? p.sessionId : undefined)
        if (!sid || sid === get().sessionId) {
          if (pid) usePromptQueue.setState(q => ({ queue: q.queue.filter(row => row.id !== pid) }))
          const flushed = flushLiveStream(get())
          const sealed = sealThought(flushed)
          set({
            ...sealed,
            openAssistantId: undefined,
            currentStreamStartMs: undefined,
            entries: [
              ...sealed.entries,
              {
                id,
                kind: 'user',
                text,
                isInterjection: true,
                ts: Date.now(),
                expanded: false,
              },
            ],
          })
        }
        break
      }
      case 'queue_changed': {
        if ('runtimeId' in ev && ev.runtimeId && ev.runtimeId !== viewRuntime(get())) break
        // x.ai/queue/changed (host bridge.go broadcasts the TYPED carrier)
        // — the agent's authoritative prompt-queue snapshot. The FE's
        // local queue mirrors the host (see store/promptQueue.ts sync
        // layer: mutations are mirrored fire-and-forget, the snapshot is
        // applied here). Guard on session id: withSid attaches the
        // emitting session — a stale broadcast from another session must
        // not clobber our queue. The emitting sessionId also tags the
        // queue so drains stay session-scoped. When the broadcast carries
        // a running_prompt_id that matches a local queue row, the agent
        // has auto-drained it into the running slot — adopt it: render
        // the user row (server-authoritative turn start, no prompt RPC).
        if (!ev.sessionId || ev.sessionId === get().sessionId) {
          const adopted = applyQueueChanged(ev.params, ev.sessionId)
          if (adopted) {
            const s = get()
            // FIFO 交接：新 running prompt 广播可能先于上一回合的终态
            // 到达（旧回合在本端仍 live）。此刻收养会截断在飞回合，先
            // 暂存；handleChatEvent 在终态处理完后 flush。
            if (turnIsLive(s) && s.currentPromptId !== adopted.id) {
              set({ pendingRunningAdoption: adopted })
            } else {
              if (s.pendingRunningAdoption) set({ pendingRunningAdoption: undefined })
              adoptTurn(set, get, adopted)
            }
          }
        }
        break
      }
    default:
      return false
  }
  return true
}
