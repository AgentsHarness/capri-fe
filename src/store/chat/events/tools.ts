import { applyUsage } from '../metrics'
import type { AcpEvent, ScrollEntry, ToolCall } from '../../../api/types'
import type { ChatState, SetState } from '../types'
import { nid } from '../ids'
import { collapsedEditBlocks } from '../modePersist'
import { toolCallDensity } from '../../settings'
import { readPathOf } from '../../../scrollback/toolDetail'
import { resultFields } from '../../../scrollback/toolResult'
import { toolDefaultDisplay } from '../../../scrollback/toolDefault'
import { isEditToolKind } from '../../../theme/toolFamily'
import { planTodos, toolVerb } from '../format'
import { preserveCommandResult } from '../commandTasks'
import {
  toolsFor,
  agySteps,
  absorbBashOutputIntoBgTask,
  absorbTaskOutputIntoBgTask,
  extractTarget,
  isBashModeTool,
  isOrphanBashStreamUpdate,
  mergeToolCall,
  shouldSuppressToolFromScrollback,
  toolCallIdOf,
  toolKindName,
} from '../tools'
import {
  sealAssistantStream,
  sealThought,
} from '../stream'
import { busyPlausibleForView } from '../turnStatus'
import { liteAfterLiveBody } from '../historyFill'
import { globalsFor } from '../globals'

// Patch-capable providers may only disclose the other paths on completion.
function singleEditPath(call: ToolCall) {
  if (call.toolFormat === 'patch.v1' || call.runtimeId === 'opencode' || call.runtimeId === 'agy' || call.runtimeId === 'codex') {
    if (resultFields(call).fileCount !== 1) return
  }
  if (Array.isArray(call.locations) && call.locations.length > 1) return
  return readPathOf(call)
}

function todoPatch(entries: unknown) {
  const { items, counts } = planTodos(entries)
  return { todos: items, todoCounts: counts }
}

export function handleToolEvent(
  set: SetState,
  get: () => ChatState,
  ev: AcpEvent,
  draftToolIndex?: ChatState['toolIndex'],
): boolean {
  const { suppressedToolIds, pendingStepCalls } = toolsFor(get)
  const { historyReplayActive } = globalsFor(get)

  function handleSteps(tc: ToolCall, toolCallId: string | undefined, sealed?: ReturnType<typeof sealThought>) {
    const steps = agySteps(tc)
    if (!steps) return false
    const patch: Partial<ChatState> = sealed ? { ...sealed, currentStreamStartMs: undefined } : {}
    const entryId = toolCallId && get().toolIndex[toolCallId]
    let status = tc.status
    if (toolCallId && entryId) {
      // Arguments may arrive late, or a newer history page may already have
      // rendered the ID-only completion before we load the original call.
      const entries = sealed?.entries ?? get().entries
      if (sealed && get().historyLoadingMore) {
        const existing = entries.find(e => e.id === entryId)
        if (existing?.kind === 'tool' && existing.raw?.status) status = existing.raw.status
        if (status === 'failed') return true
      }
      const { [toolCallId]: _drop, ...toolIndex } = get().toolIndex
      patch.toolIndex = toolIndex
      patch.entries = entries.filter(e => e.id !== entryId)
    }
    if (toolCallId && (status === 'pending' || status === 'in_progress')) {
      pendingStepCalls.set(toolCallId, tc)
    } else {
      if (toolCallId) {
        pendingStepCalls.delete(toolCallId)
        suppressedToolIds.add(toolCallId)
      }
      Object.assign(patch, todoPatch(steps))
    }
    set(patch)
    return true
  }

  switch (ev.type) {
      case 'tool_call': {
        // 多会话广播（host withSid 约定）：非当前会话忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        // Seal assistant stream (liveStream → entry + streaming:false) so
        // the streaming flag drops immediately; then seal
        // any open thought. Do not leave assistant streaming:true until
        // turn-end settleTurnEntries.
        const sealedAsst = sealAssistantStream(get())
        const sealed = sealThought(sealedAsst)
        const tc = ev.toolCall || {}
        const toolCallId = toolCallIdOf(tc)
        // TUI: bg-task plumbing / background execute / task-spawn / todo /
        // goal / scheduler / workflow never become tool rows — their UI
        // lives on BgTask / Subagent / chips. Otherwise get_*_output dumps
        // appear as "Ran other" with the full task log in scrollback.
        if (toolCallId && suppressedToolIds.has(toolCallId)) {
          absorbTaskOutputIntoBgTask(get, set, tc)
          break
        }
        if (handleSteps(tc, toolCallId, sealed)) break
        if (shouldSuppressToolFromScrollback(tc)) {
          if (toolCallId) suppressedToolIds.add(toolCallId)
          absorbTaskOutputIntoBgTask(get, set, tc)
          // Still seal thought so the next real row doesn't sit under an
          // open Thinking… shell (TUI finish_thinking on tool start).
          set({
            ...sealed,
            openAssistantId: undefined,
            openThoughtId: undefined,
            currentStreamStartMs: undefined,
          })
          break
        }
        const status = (tc.status as string) || 'pending'
        const kindName = toolKindName(tc, undefined)
        const running = status === 'pending' || status === 'in_progress'
        const title = extractTarget(tc) || (tc.title as string) || kindName
        const id = nid()

        // 回放分页边界：该 call 的 rich update 先于 tool_call 到达并已按
        // 「未知 id 当作新行」建过行（loadHistory 新页先回放、loadMoreHistory
        // 旧页后回放时，调用与结果可能被拆到两次抓取）——此时再无条件新建
        // 一行，会把同一 call 渲染成「有内容 + 无内容」两条（旧页行只有
        // tool_call/元数据、没有 rawOutput）。id 已知且已有行 → 按 update
        // 合并语义并入既有行（保留先到 update 的 rawOutput，补齐标题等）。
        if (toolCallId && get().toolIndex[toolCallId]) {
          const existingId = get().toolIndex[toolCallId]
          const plug = get().entries.find((e) => e.id === existingId)
          if (plug?.kind === 'tool') {
            // 合并编辑行（collapsed_edit_blocks）：子调用走 update 槽位
            // 语义（mergedRaws 保持行自己的首个调用在 raw 上）。
            if (plug.mergedRaws?.length) {
              get().handleEvent({ type: 'tool_call_update', toolCallUpdate: tc } as AcpEvent)
              break
            }
            const merged = preserveCommandResult(plug, mergeToolCall(plug.raw || {}, tc))
            const status = merged.status || plug.status
            const kindName = toolKindName(merged, plug.kindName)
            const running = status === 'pending' || status === 'in_progress'
            set({
              ...sealed,
              conn: 'busy',
              awaitingNext: false,
              openAssistantId: undefined,
              openThoughtId: undefined,
              currentStreamStartMs: undefined,
              entries: get().entries.map((e) =>
                e.kind === 'tool' && e.id === existingId
                  ? {
                      ...e,
                      status,
                      kindName,
                      verb: toolVerb(kindName, running),
                      title: extractTarget(merged) || e.title,
                      raw: merged,
                      ...liteAfterLiveBody(e, merged),
                    }
                  : e,
              ),
            })
            break
          }
        }

        // TUI [ui] collapsed_edit_blocks=true: edits render as one-line
        // +N/-M diffstats (collapsed) and back-to-back same-file edits
        // merge into one row (default false = diffs expanded, no merge).
        if (isEditToolKind(kindName) && collapsedEditBlocks()) {
          const prev = sealed.entries[sealed.entries.length - 1]
          const path = singleEditPath(tc)
          if (
            prev &&
            prev.kind === 'tool' &&
            isEditToolKind(prev.kindName) &&
            path && prev.raw && singleEditPath(prev.raw) === path
          ) {
            const toolIndex = draftToolIndex ?? { ...get().toolIndex }
            // Route the new call's updates into the merged row.
            if (toolCallId) toolIndex[toolCallId] = prev.id
            const mergedEntry: ScrollEntry = {
              ...prev,
              mergedRaws: [...(prev.mergedRaws ?? []), tc],
              status,
              verb: toolVerb(kindName, running),
            }
            set({
              ...sealed,
              conn: 'busy',
              awaitingNext: false,
              openAssistantId: undefined,
              openThoughtId: undefined,
              currentStreamStartMs: undefined,
              toolIndex,
              entries: [...sealed.entries.slice(0, -1), mergedEntry],
            })
            break
          }
        }

        const isBash = isBashModeTool(tc)
        const defaultMode = isBash
          ? ('expanded' as const)
          : toolDefaultDisplay(kindName, toolCallDensity())
        const entry: ScrollEntry = {
          id,
          kind: 'tool',
          toolCallId,
          title,
          verb: toolVerb(kindName, running),
          status,
          kindName,
          detail: tc.title as string | undefined,
          // 密度决定工具行的初始形态：detailed 的编辑/命令展开，探查类
          // 收成一行；diff focus 的编辑展示行内 diff，其余档位收成一行。
          // 直连 bash（`!` 命令）是用户主动执行的，恒显示全量输出。
          expanded: defaultMode !== 'collapsed',
          displayMode: defaultMode,
          raw: tc,
          // Activity start for the turn status line's phase timer (TUI
          // tracker started_at); replay/completed snapshots omit it.
          ...(running ? { startedAt: Date.now() } : {}),
        }
        const toolIndex = draftToolIndex ?? { ...get().toolIndex }
        if (toolCallId) toolIndex[toolCallId] = id
        set({
          ...sealed,
          // 回合确实在跑（envelope 归属的 tool_call 可信）：busy 事件可能
          // 被 host 错标/缺省而没点亮状态行——工具先行回合（无 thought/
          // chunk 前置）在这里补上 busy，turn-status 行才能显示工具活动。
          // 回放路径同样适用（回放 chunk 本就驱动 conn busy，load 页末
          // 统一复位 ready）。
          conn: 'busy',
          awaitingNext: false,
          openAssistantId: undefined,
          openThoughtId: undefined,
          currentStreamStartMs: undefined,
          toolIndex,
          entries: [...sealed.entries, entry],
        })
        break
      }
      case 'tool_call_update': {
        // 多会话广播（host withSid 约定）：非当前会话忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        const update = ev.toolCallUpdate || {}
        const toolCallId = toolCallIdOf(update)
        // 空 id 由 host 打上 synth:call:<ts>:<k> 后再到这里；没打上就丢弃，
        // 不再做匿名猜谜（歧义时错配正文比转圈更糟）。
        if (!toolCallId) break
        const pending = pendingStepCalls.get(toolCallId)
        const tc = pending ? mergeToolCall(pending, update) : update
        if (pending) pendingStepCalls.delete(toolCallId)
        if (suppressedToolIds.has(toolCallId)) {
          // Final TaskOutput / Bash stream — fold log into bg_task.
          absorbTaskOutputIntoBgTask(get, set, tc)
          absorbBashOutputIntoBgTask(get, set, tc)
          break
        }
        const entryId = get().toolIndex[toolCallId]
        const entries = get().entries
        const index = entryId ? entries.findLastIndex(e => e.id === entryId) : -1
        const existing = entries[index]
        const combined = existing?.kind === 'tool' ? mergeToolCall(existing.raw || {}, tc) : tc
        if (handleSteps(combined, toolCallId)) break
        // Late classification: raw_input arrives on update (is_background,
        // variant=TaskOutput, …). Demote any flash row and suppress further
        // updates — stdout belongs on the bg_task block (dblclick viewer).
        if (entryId) {
          if (shouldSuppressToolFromScrollback(combined)) {
            suppressedToolIds.add(toolCallId)
            const { [toolCallId]: _drop, ...toolIndex } = get().toolIndex
            set({
              toolIndex,
              entries: get().entries.filter((e) => e.id !== entryId),
            })
            absorbTaskOutputIntoBgTask(get, set, combined)
            absorbBashOutputIntoBgTask(get, set, combined)
            break
          }
        } else if (
          shouldSuppressToolFromScrollback(tc) ||
          isOrphanBashStreamUpdate(tc)
        ) {
          // Page-boundary orphan: history tail is pure Bash stream deltas
          // for a backgrounded execute whose tool_call lived on an earlier
          // page ("start acpfe" last-100 = vite/host logs as "Ran other").
          suppressedToolIds.add(toolCallId)
          absorbTaskOutputIntoBgTask(get, set, tc)
          absorbBashOutputIntoBgTask(get, set, tc)
          break
        }
        if (!entryId) {
          // treat as new
          get().handleEvent({ type: 'tool_call', toolCall: tc })
          break
        }
        // A running tool settling is a wait-for-next-token window (TUI
        // Waiting(Model) between tool completion and the next inference
        // stream) — the status line reads "Waiting for response…" until
        // the next streamed event.
        if (existing?.kind !== 'tool') break
        const wasRunningBefore =
          (existing.status === 'pending' || existing.status === 'in_progress')
        const settledNow =
          wasRunningBefore &&
          (tc.status === 'completed' || tc.status === 'failed')
        const updateEntry = (e: Extract<ScrollEntry, { kind: 'tool' }>): ScrollEntry => {
          // TUI collapsed_edit_blocks merged row: an update for a
          // merged sub-call patches that slot — raw stays the row's own
          // first call, mergedRaws keep the others (display order).
          const mergedIdx =
            e.mergedRaws?.findIndex((m) => toolCallIdOf(m) === toolCallId) ??
            -1
          if (mergedIdx >= 0) {
            const mergedRaws = [...(e.mergedRaws ?? [])]
            mergedRaws[mergedIdx] = mergeToolCall(mergedRaws[mergedIdx], tc)
            const status = (tc.status as string) || e.status
            const kindName = toolKindName(tc, e.kindName)
            const running = status === 'pending' || status === 'in_progress'
            // 回放收口不盖完成时刻：历史块不参与「新块预览再收起」。
            const finishedAt =
              wasRunningBefore && !running && !historyReplayActive()
                ? Date.now()
                : e.finishedAt
            return {
              ...e,
              status,
              kindName,
              verb: toolVerb(kindName, running),
              mergedRaws,
              finishedAt,
              // 合并行：主 raw 与本格子调用都算候选，任一还欠正文就不撤占位。
              ...liteAfterLiveBody(e, e.raw ?? {}, {
                candidates: [e.raw ?? {}, mergedRaws[mergedIdx]],
              }),
            }
          }
          const merged = preserveCommandResult(e, combined)
          const status = (merged.status as string) || e.status
          const kindName = toolKindName(merged, e.kindName)
          const running = status === 'pending' || status === 'in_progress'
          // Finish flash: stamp finishedAt when a running tool settles
          // live; replay settles must stay stamp-free (no block preview).
          const finishedAt =
            wasRunningBefore && !running && !historyReplayActive()
              ? Date.now()
              : e.finishedAt
          // TUI replace_tool_block: Other → Edit rematerializes to the
          // current density default (detailed/diff focus = truncated,
          // grouped/compact = collapsed). Already-Edit keeps the current
          // fold (user gesture).
          const becameEdit =
            isEditToolKind(kindName) && !isEditToolKind(e.kindName)
          const isBash = isBashModeTool(merged)
          const defaultMode = toolDefaultDisplay(kindName, toolCallDensity())
          return {
            ...e,
            status,
            kindName,
            verb: toolVerb(kindName, running),
            title: extractTarget(merged) || e.title,
            raw: merged,
            finishedAt,
            ...liteAfterLiveBody(e, merged),
            // 直连 bash 恒显示全量输出（用户主动执行）；普通命令跟着密度。
            ...(isBash
              ? { expanded: true, displayMode: 'expanded' as const }
              : becameEdit
                ? {
                    expanded: defaultMode !== 'collapsed',
                    displayMode: defaultMode,
                  }
                : {}),
          }
        }
        set({
          ...(settledNow ? { phaseText: 'Waiting for response…' } : {}),
          entries: entries.with(index, updateEntry(existing)),
        })
        break
      }
      case 'plan': {
        // 多会话广播（host withSid 约定）：非当前会话忽略（后台回合的
        // plan 不能覆盖当前会话的 todo 面板）。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        // Plan updates are the todo source (TUI todo pane + status-bar
        // badge). Matches the TUI: plan entries never land in the
        // scrollback — the TopBar TodoChip is the single display surface.
        const planFlag = (ev as unknown as { planMode?: unknown }).planMode
        // Plan can arrive mid-stream: seal assistant (merge live text +
        // streaming:false) before the openAssistantId pointer drops.
        const sealedAsst = sealAssistantStream(get())
        set({
          ...sealedAsst,
          currentStreamStartMs: undefined,
          ...todoPatch(ev.entries),
          // Some hosts piggyback the plan-mode flag on the plan event —
          // apply it when present, otherwise keep the local value.
          ...(typeof planFlag === 'boolean' ? { planMode: planFlag } : {}),
        })
        break
      }
      case 'gen_rate': {
        // 多会话广播（host withSid 约定）：非当前会话的 gen_rate 直接忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        // 同 busy 防线：gen_rate 由 host 合成，sid 可能错标或缺省（见
        // 模块头 sessionIdFrom 注释）——别的会话的生成速率不能显示在
        // 本会话的状态行上。只有当前视图确实在跑回合才接受；回放不
        // 派发 gen_rate，无需豁免。
        if (!busyPlausibleForView(get())) break
        // 生成输出速率（字符/秒）由 host 推送：只在输出过程中显示。
        // 流式期间 ≥250ms 一条 live 值（active:true + rate）；输出结束
        // （工具执行 / 回合终态）host 广播 active:false 且不带 rate——
        // 清除显示，不做回合末冻结（冻结值在数学上系统性高估，见
        // host genrate.go 顶部注释）；user_message_chunk 时 host 静默
        // 复位不发事件（FE 在 send 时清空）。
        if (ev.active === false) {
          set({ genRate: undefined })
          break
        }
        if (ev.rate == null) break
        set({ genRate: ev.rate })
        break
      }
      case 'usage':
        // 多会话广播（host withSid 约定）：非当前会话的 usage 直接忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        // 同 busy 防线（错标/缺省 sid 的 usage 会把别的会话的 token 数
        // 画在已完成会话的 context chip 上）：当前视图没有 live 回合时
        // 不接受无 sid 的 usage。回放（loadHistory / loadMoreHistory）的
        // usage 无 sid 且属于正在加载的会话本身，照常应用（历史页只在新
        // 页应用 usage）。显式带 sid 且等于当前会话的 live 值不受此限：
        // 回合末（turn_completed 之后的收尾 chunk）busy 已清，丢掉它会让
        // 顶栏停在上一轮的数，而 /session-info 弹窗读的是同一时刻的
        // 权威值——两处就对不上了。
        if (
          !ev.sessionId &&
          !get().historyLoading &&
          !get().historyLoadingMore &&
          !busyPlausibleForView(get())
        ) {
          break
        }
        set((s) => applyUsage(s, ev))
        break
    default:
      return false
  }
  return true
}
