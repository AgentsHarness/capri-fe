import { currentExtension } from '../extensions'
import { answerPending } from '../reply'
import { canCycleMode } from '../commandAccess'
import { transport } from '../../../api/client'
import { interactionKind } from '../../../api/interaction'
import type { ChatState, SetState } from '../types'
import {
  bumpReseedGen,
  currentReseedGen,
  markPlanExitApproved,
  persistConfirmedPermission,
  savePlanMode,
} from '../modePersist'
import {
  ENABLE_ALWAYS_APPROVE_OPTION_ID,
  turnOnAlwaysApprove,
} from '../modeApply'
import { appendEntry } from '../entries'
import { pushToast } from '../../toast'
import { blockGuestWrite } from '../guestMode'
import {
  inAlwaysApprove,
  inAuto,
  inPlan,
  isPlanPermissionSignal,
  permissionModeId,
  permissionOf,
} from '../modeView'

export function modeActions(set: SetState, get: () => ChatState) {
  const actions = {
  cycleMode: async () => {
    if (blockGuestWrite(get()) || !canCycleMode(get())) return
    const live = currentExtension(get, 'grok.mode')
    const cycle = bumpReseedGen()
    const s = get()
    // 会话级 RPC：请求锁定发起时的会话（缺省 = host active，多 tab /
    // 在飞切换时会打错会话）。
    const sid = s.sessionId
    const prev = {
      planMode: s.planMode,
      permissionMode: s.permissionMode,
      statusText: s.statusText,
    }
    const planOn = inPlan(s)
    const autoOn = inAuto(s)
    const alwaysOn = inAlwaysApprove(s)
    const paint = (banner: string, patch: typeof prev) => {
      get().showModeBanner(banner)
      set(patch)
    }
    const persist = async (
      run: () => Promise<void>,
      write?: 'ask' | 'auto' | 'always-approve',
    ) => {
      try {
        await run()
        if (!live()) return
        if (write === 'ask') persistConfirmedPermission({})
        else if (write === 'auto') persistConfirmedPermission({ permissionMode: 'auto' })
        else if (write === 'always-approve') {
          persistConfirmedPermission({ permissionMode: 'always-approve' })
        }
      } catch (e) {
        if (!live()) return
        if (cycle !== currentReseedGen()) return
        set(prev)
        appendEntry(set, {
          kind: 'error',
          text: `切换模式失败: ${e instanceof Error ? e.message : String(e)}`,
        })
      }
    }
    if (!planOn && !autoOn && !alwaysOn) {
      // normal → plan
      paint('Switched to mode: Plan', {
        ...prev,
        planMode: true,
        permissionMode: undefined,
        statusText: '已切换到 plan 模式',
      })
      await persist(() => transport.setMode('plan', sid))
    } else if (planOn && !autoOn && !alwaysOn) {
      // plan → auto (leave plan)
      paint('Switched to mode: Auto', {
        planMode: false,
        permissionMode: 'auto',
        statusText: '已切换到 auto 模式',
      })
      await persist(async () => {
        await transport.setMode('default', sid)
        if (!live()) return
        await transport.setMode('auto', sid)
        if (!live()) return
      }, 'auto')
    } else if (planOn && autoOn) {
      // plan·auto → always (leave plan)
      paint('Switched to mode: Always-Approve', {
        planMode: false,
        permissionMode: 'always-approve',
        statusText: '已切换到 always-approve 模式',
      })
      await persist(async () => {
        await transport.setMode('default', sid)
        if (!live()) return
        await transport.setMode('always-approve', sid)
        if (!live()) return
      }, 'always-approve')
    } else if (planOn) {
      // plan·always → normal (leave plan)
      paint('Switched to mode: Normal', {
        planMode: false,
        permissionMode: undefined,
        statusText: '已切换到 normal 模式',
      })
      await persist(async () => {
        await transport.setMode('default', sid)
        if (!live()) return
        await transport.setMode('normal', sid)
        if (!live()) return
      }, 'ask')
    } else if (autoOn) {
      // auto → always
      paint('Switched to mode: Always-Approve', {
        ...prev,
        permissionMode: 'always-approve',
        statusText: '已切换到 always-approve 模式',
      })
      await persist(() => transport.setMode('always-approve', sid), 'always-approve')
    } else {
      // always → normal
      paint('Switched to mode: Normal', {
        ...prev,
        permissionMode: undefined,
        statusText: '已切换到 normal 模式',
      })
      await persist(() => transport.setMode('normal', sid), 'ask')
    }
  },

  selectMode: async (target: 'normal' | 'plan' | 'auto' | 'always-approve') => {
    if (blockGuestWrite(get()) || !canCycleMode(get())) return
    const live = currentExtension(get, 'grok.mode')
    const s = get()
    const sid = s.sessionId
    const planOn = inPlan(s)

    if (target === 'plan') {
      // Plan 作为独立开关：点选 plan 即 toggle 开关（若已开则关闭，若关则开启）
      await actions.togglePlanMode()
      return
    }

    const currentPerm = permissionModeId(permissionOf(s))
    if (currentPerm === target && !planOn) return

    const prev = {
      planMode: s.planMode,
      permissionMode: s.permissionMode,
      statusText: s.statusText,
    }

    if (target === 'normal') {
      get().showModeBanner('Switched to mode: Normal')
      set({
        planMode: false,
        permissionMode: undefined,
        statusText: '已切换到 normal 模式',
      })
      if (sid) savePlanMode(sid, false)
      try {
        if (planOn) {
          await transport.togglePlanMode(sid)
          if (!live()) return
        }
        await transport.setMode('normal', sid)
        if (!live()) return
        persistConfirmedPermission({})
      } catch (e) {
        if (!live()) return
        set(prev)
        if (sid) savePlanMode(sid, prev.planMode)
        appendEntry(set, {
          kind: 'error',
          text: `切换 normal 模式失败: ${e instanceof Error ? e.message : String(e)}`,
        })
      }
    } else if (target === 'auto') {
      get().showModeBanner('Switched to mode: Auto')
      set({
        permissionMode: 'auto',
        statusText: planOn ? '已切换到 plan·auto 模式' : '已切换到 auto 模式',
      })
      try {
        await transport.setMode('auto', sid)
        if (!live()) return
        persistConfirmedPermission({ permissionMode: 'auto' })
      } catch (e) {
        if (!live()) return
        set(prev)
        appendEntry(set, {
          kind: 'error',
          text: `切换 auto 模式失败: ${e instanceof Error ? e.message : String(e)}`,
        })
      }
    } else if (target === 'always-approve') {
      get().showModeBanner('Switched to mode: Always-Approve')
      set({
        permissionMode: 'always-approve',
        statusText: planOn ? '已切换到 plan·always-approve 模式' : '已切换到 always-approve 模式',
      })
      try {
        const ok = await turnOnAlwaysApprove(set, planOn, sid, live)
        if (!ok) throw new Error('host 暂不支持切换 always-approve')
      } catch (e) {
        if (!live()) return
        set(prev)
        appendEntry(set, {
          kind: 'error',
          text: `切换 always-approve 模式失败: ${e instanceof Error ? e.message : String(e)}`,
        })
      }
    }
  },

  togglePlanMode: async () => {
    if (blockGuestWrite(get()) || !canCycleMode(get())) return
    const live = currentExtension(get, 'grok.mode')
    const s = get()
    const sid = s.sessionId
    const planOn = inPlan(s)
    const targetPlan = !planOn
    const prev = {
      planMode: s.planMode,
      permissionMode: s.permissionMode,
      statusText: s.statusText,
    }

    set({
      planMode: targetPlan,
      ...(targetPlan || !isPlanPermissionSignal(s.permissionMode)
        ? {}
        : { permissionMode: undefined }),
      statusText: targetPlan ? '已开启 plan 模式' : '已退出 plan 模式',
    })
    get().showModeBanner(targetPlan ? 'Switched to mode: Plan' : 'Exited mode: Plan')
    if (sid) {
      savePlanMode(sid, targetPlan)
    }

    try {
      await transport.togglePlanMode(sid)
      if (!live()) return
    } catch (error) {
      if (!live()) return
      try {
        if ((error as { httpStatus?: number })?.httpStatus !== 405) throw error
        if (targetPlan) {
          await transport.setMode('plan', sid)
          if (!live()) return
        } else {
          await transport.setMode('default', sid)
          if (!live()) return
        }
      } catch (e) {
        if (!live()) return
        set(prev)
        if (sid) {
          savePlanMode(sid, prev.planMode)
        }
        appendEntry(set, {
          kind: 'error',
          text: `切换 plan 模式失败: ${e instanceof Error ? e.message : String(e)}`,
        })
      }
    }
  },

  /**
   * /auto — toggle auto permission mode. Off plan: normal ↔ auto; in plan:
   * plan ↔ plan·auto (plan mode is preserved — the permission notification
   * does not touch it, and planMode is kept so the composer shows plan·auto).
   */
  setAutoMode: async () => {
    if (blockGuestWrite(get()) || !canCycleMode(get())) return
    const live = currentExtension(get, 'grok.mode')
    const s = get()
    const planOn = inPlan(s)
    const autoOn = inAuto(s)
    const prev = {
      permissionMode: s.permissionMode,
    }
    try {
      if (autoOn) {
        set({
          permissionMode: undefined,
          statusText: planOn ? '已退出 auto（plan 保持）' : '已切换到 normal 模式',
        })
        await transport.setMode('normal', s.sessionId)
        if (!live()) return
        persistConfirmedPermission({})
      } else {
        set({
          permissionMode: 'auto',
          statusText: planOn ? '已切换到 plan·auto 模式' : '已切换到 auto 模式',
        })
        await transport.setMode('auto', s.sessionId)
        if (!live()) return
        persistConfirmedPermission({ permissionMode: 'auto' })
      }
    } catch (e) {
      if (!live()) return
      set(prev)
      appendEntry(set, {
        kind: 'error',
        text: `切换 auto 模式失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  },

  /**
   * /always — toggle always-approve. Same shape as /auto: normal ↔
   * always-approve off plan, plan ↔ plan·always in plan. Mode ids tried in
   * order across host builds: always_approve → yolo → always-approve.
   */
  setAlwaysApproveMode: async () => {
    if (blockGuestWrite(get()) || !canCycleMode(get())) return
    const live = currentExtension(get, 'grok.mode')
    const s = get()
    const planOn = inPlan(s)
    const alwaysOn = inAlwaysApprove(s)
    const prev = {
      permissionMode: s.permissionMode,
    }
    try {
      if (alwaysOn) {
        set({
          permissionMode: undefined,
          statusText: planOn ? '已退出 always-approve（plan 保持）' : '已切换到 normal 模式',
        })
        await transport.setMode('normal', s.sessionId)
        if (!live()) return
        persistConfirmedPermission({})
        return
      }
      const ok = await turnOnAlwaysApprove(set, planOn, s.sessionId, live)
      if (!live()) return
      if (!ok) {
        set(prev)
        appendEntry(set, {
          kind: 'error',
          text: 'host 暂不支持运行时切换 always-approve',
        })
      }
    } catch (e) {
      if (!live()) return
      set(prev)
      appendEntry(set, {
        kind: 'error',
        text: `切换 always-approve 模式失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  },

  /** Forget every remembered permission rule (always-allow patterns…). */
  resetPermissions: async () => {
    if (blockGuestWrite(get()) || !canCycleMode(get())) return
    const live = currentExtension(get, 'grok.mode')
    try {
      await transport.permissionsReset(get().sessionId)
      if (!live()) return
      set({ statusText: '已重置已记忆的权限规则' })
    } catch (e) {
      if (!live()) return
      appendEntry(set, {
        kind: 'error',
        text: `重置权限规则失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  },

  respondPermission: async (requestId, optionId, cancelled, scope, followupMessage) => {
    const req = get().pending.find(r => r.requestId === requestId)
    if (!req) return
    const ok = await answerPending(set, get, req, target => {
      if (!target.interactionKind) {
        return transport.respondPermission(requestId, optionId, cancelled, scope, followupMessage, undefined, target)
      }
      const result = { outcome: cancelled ? 'cancelled' : 'accepted', optionId, scope, followupMessage }
      return transport.respondClientRequest(requestId, result, undefined, undefined, target)
    })
    if (ok && canCycleMode(get()) && optionId === ENABLE_ALWAYS_APPROVE_OPTION_ID && !cancelled && !inAlwaysApprove(get())) {
      const s = get()
      const current = currentExtension(get, 'grok.mode')
      const enabled = await turnOnAlwaysApprove(set, inPlan(s), s.sessionId, current).catch(() => false)
      if (!enabled && current()) pushToast('已允许本次请求，始终允许未确认，请核对当前模式')
    }
  },

  respondXai: async (requestId: string, result?: Record<string, unknown>, error?: string) => {
    const req = get().xaiRequests.find((r) => r.requestId === requestId)
    if (!req && !error) return
    const card = req ?? { requestId, sessionId: get().sessionId, method: '' }
    const ok = await answerPending(set, get, card, target => {
      // Legacy question cards also carry option labels. A typed permission
      // uses the exact ID even when several choices have the same label.
      const answer = target.interactionKind === 'permission' && result?.outcome === 'accepted'
        ? { outcome: result.outcome, optionId: result.optionId } : result
      return transport.respondClientRequest(requestId, answer, error, undefined, target)
    }, !!error)
    if (!ok) return
    // x.ai/exit_plan_mode with an approving/abandoning outcome leaves
    // plan mode. Clear the local plan flag immediately — the agent does
    // not reliably broadcast yolo_mode_changed afterwards, so the
    // composer's `plan` flag (planMode || legacy permissionMode==='plan')
    // would otherwise stay stuck. outcome 'cancelled' (request changes /
    // 稍后再说) keeps plan mode.
    if (
      !error &&
      req && interactionKind(req) === 'plan' &&
      (result as { outcome?: string } | undefined)?.outcome !== 'cancelled'
    ) {
      const s = get()
      set({
        planMode: false,
        ...(isPlanPermissionSignal(s.permissionMode) ? { permissionMode: undefined } : {}),
      })
      // Arm the grace window: a 'plan' broadcast queued before the
      // approval can still land after it (SSE and this HTTP response are
      // separate channels) — planOnWithinGrace() suppresses it, so the
      // flag we just cleared cannot be resurrected by a stale event.
      markPlanExitApproved()
    }
  },

  dismissXai: async (requestId) => {
    await get().respondXai(requestId, { outcome: 'cancelled' })
  },
  } satisfies Partial<ChatState>

  return actions
}
