import { viewRuntime } from '../runtimes'
import { transport } from '../../../api/client'
import type { ChatState, SetState } from '../types'
import {
  bumpReseedGen,
  currentReseedGen,
  markPlanExitApproved,
  persistConfirmedPermission,
  savePlanMode,
} from '../modePersist'
import {
  drainPendingForYolo,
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
    if (blockGuestWrite(get())) return
    if (viewRuntime(get()) !== 'grok') return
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
        if (write === 'ask') persistConfirmedPermission({})
        else if (write === 'auto') persistConfirmedPermission({ permissionMode: 'auto' })
        else if (write === 'always-approve') {
          persistConfirmedPermission({ permissionMode: 'always-approve' })
        }
      } catch (e) {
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
        await transport.setMode('auto', sid)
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
        await transport.setMode('always-approve', sid)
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
        await transport.setMode('normal', sid)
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
    if (blockGuestWrite(get())) return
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
          await transport.togglePlanMode(sid).catch(() => {})
        }
        await transport.setMode('normal', sid)
        persistConfirmedPermission({})
      } catch (e) {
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
        persistConfirmedPermission({ permissionMode: 'auto' })
      } catch (e) {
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
        const ok = await turnOnAlwaysApprove(set, planOn, sid)
        if (!ok) throw new Error('host 暂不支持切换 always-approve')
      } catch (e) {
        set(prev)
        appendEntry(set, {
          kind: 'error',
          text: `切换 always-approve 模式失败: ${e instanceof Error ? e.message : String(e)}`,
        })
      }
    }
  },

  togglePlanMode: async () => {
    if (blockGuestWrite(get())) return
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
    } catch {
      try {
        if (targetPlan) {
          await transport.setMode('plan', sid)
        } else {
          await transport.setMode('default', sid).catch(() => {})
        }
      } catch (e) {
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
    if (blockGuestWrite(get())) return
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
        persistConfirmedPermission({})
      } else {
        set({
          permissionMode: 'auto',
          statusText: planOn ? '已切换到 plan·auto 模式' : '已切换到 auto 模式',
        })
        await transport.setMode('auto', s.sessionId)
        persistConfirmedPermission({ permissionMode: 'auto' })
      }
    } catch (e) {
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
    if (blockGuestWrite(get())) return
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
        persistConfirmedPermission({})
        return
      }
      const ok = await turnOnAlwaysApprove(set, planOn, s.sessionId)
      if (!ok) {
        set(prev)
        appendEntry(set, {
          kind: 'error',
          text: 'host 暂不支持运行时切换 always-approve',
        })
      }
    } catch (e) {
      set(prev)
      appendEntry(set, {
        kind: 'error',
        text: `切换 always-approve 模式失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  },

  /** Forget every remembered permission rule (always-allow patterns…). */
  resetPermissions: async () => {
    if (blockGuestWrite(get())) return
    try {
      await transport.permissionsReset(get().sessionId)
      set({ statusText: '已重置已记忆的权限规则' })
    } catch (e) {
      appendEntry(set, {
        kind: 'error',
        text: `重置权限规则失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  },

  respondPermission: async (requestId, optionId, cancelled, scope, followupMessage) => {
    try {
      await transport.respondPermission(requestId, optionId, cancelled, scope, followupMessage)
    } catch (e) {
      // P0: 失败（网络抖动 / ok:false）不得静默——之前无 try/catch，pending
      // 不清理、无 UI 反馈、void 调用产生 unhandled rejection，权限卡停在
      // waiting on you 用户以为没点中。失败时 toast 提示并保留 pending 可重试。
      // 例外：另一标签页已应答 / 超时（host "不存在或已过期"）——卡已无主，
      // 清掉以免僵尸 UI（新 host 还会广播 client_request_resolved 兜底）。
      const msg = e instanceof Error ? e.message : String(e)
      if (/不存在|已过期|not found|expired/i.test(msg)) {
        set({ pending: get().pending.filter((p) => p.requestId !== requestId) })
        return
      }
      pushToast(`权限应答失败: ${msg}`)
      return
    }
    set({ pending: get().pending.filter((p) => p.requestId !== requestId) })
    // TUI parity — the prepended "enable always-approve mode" option
    // (position 0 on TUI-class clients) is a two-part action: the shell
    // maps the response to AllowOnce (this request allowed once), and the
    // CLIENT then flips always-approve on (TUI dispatch_permission_select
    // → set_yolo_mode(true): local flag + persist + x.ai/yolo_mode_changed
    // via host /api/set-mode, then drain the remaining queue). Without the
    // flip the badge stays off and the agent keeps prompting.
    if (optionId === ENABLE_ALWAYS_APPROVE_OPTION_ID && !cancelled) {
      const s = get()
      if (inAlwaysApprove(s)) {
        // Defensive (TUI is_yolo guard): the agent is already in
        // always-approve — no flip needed. Still drain: a stale queued
        // request can outlive the flag (multi-tab), and AllowOnce is what
        // the agent would do anyway.
        await drainPendingForYolo(set, get)
      } else {
        const ok = await turnOnAlwaysApprove(set, inPlan(s))
        if (ok) {
          await drainPendingForYolo(set, get)
        } else {
          // Request still allowed once — the session-wide toggle just
          // didn't apply (prompter.rs "worst case").
          pushToast('已允许本次请求，但 host 不支持开启 always-approve 模式')
        }
      }
    }
  },

  respondXai: async (
    requestId: string,
    result?: Record<string, unknown>,
    error?: string,
  ) => {
    const req = get().xaiRequests.find((r) => r.requestId === requestId)
    try {
      await transport.respondClientRequest(requestId, result, error)
    } catch (e) {
      // P0: 失败不得静默删卡——卡片是唯一的重试入口，删掉后 agent 会一直
      // 等到 approvalTimeout，而用户以为自己已经应答。例外：另一标签页已
      // 应答 / host 侧超时（「不存在或已过期」）——卡已无主，清掉避免僵尸
      // UI（与 respondPermission 同款策略）。
      const msg = e instanceof Error ? e.message : String(e)
      if (/不存在|已过期|not found|expired/i.test(msg)) {
        set({ xaiRequests: get().xaiRequests.filter((r) => r.requestId !== requestId) })
        return
      }
      // 程序化拒绝（调用方显式传 error，如「前端不支持方法」）不弹 toast：
      // 那些路径按事件批量触发，失败刷屏且本就没有可重试的卡片。
      if (!error) pushToast(`回执发送失败: ${msg}`)
      return
    }
    set({ xaiRequests: get().xaiRequests.filter((r) => r.requestId !== requestId) })
    // x.ai/exit_plan_mode with an approving/abandoning outcome leaves
    // plan mode. Clear the local plan flag immediately — the agent does
    // not reliably broadcast yolo_mode_changed afterwards, so the
    // composer's `plan` flag (planMode || legacy permissionMode==='plan')
    // would otherwise stay stuck. outcome 'cancelled' (request changes /
    // 稍后再说) keeps plan mode.
    if (
      !error &&
      req?.method === 'x.ai/exit_plan_mode' &&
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
