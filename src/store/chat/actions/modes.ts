import { currentExtension } from '../extensions'
import { setAgentDefaults } from '../../agentDefaults'
import { viewRuntime } from '../runtimes'
import { draftPermissionControl, modeControl } from '../commandAccess'
import { workspaceScope } from '../workspace'
import { toastFor } from '../../toast'
import type { ChatState, SetState } from '../types'
import { modesFor } from '../modePersist'
import { turnOnAlwaysApprove } from '../modeApply'
import { appendEntry } from '../entries'
import { blockGuestWrite } from '../guestMode'
import {
  inAlwaysApprove,
  inAuto,
  inPlan,
  isPlanPermissionSignal,
  permissionModeId,
  permissionOf,
  type PermissionMode,
} from '../modeView'

export function modeActions(set: SetState, get: () => ChatState) {
  const { bumpReseedGen, currentReseedGen, persistConfirmedPermission, savePlanMode } = modesFor(get)
  const { pushToast } = toastFor(get)
  function rememberPermission(permission: PermissionMode) {
    const state = get()
    if (permissionOf(state) !== permission) return
    persistConfirmedPermission({ permissionMode: permission })
    setAgentDefaults(state.hostId, viewRuntime(state), { permission: permissionModeId(permission) })
  }

  const actions = {
  cycleMode: async () => {
    if (blockGuestWrite(get())) return
    const modes = modeControl(get())
    if (!modes) return
    const live = currentExtension(get, modes.key)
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
      run: () => Promise<unknown>,
      write?: PermissionMode,
    ) => {
      try {
        await run()
        if (!live()) return
        if (write) rememberPermission(write)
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
      await persist(() => modes.set('plan', sid))
    } else if (planOn && !autoOn && !alwaysOn) {
      // plan → auto (leave plan)
      paint('Switched to mode: Auto', {
        planMode: false,
        permissionMode: 'auto',
        statusText: '已切换到 auto 模式',
      })
      await persist(async () => {
        await modes.set('default', sid)
        if (!live()) return
        await modes.set('auto', sid)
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
        await modes.set('default', sid)
        if (!live()) return
        await modes.set('always-approve', sid)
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
        await modes.set('default', sid)
        if (!live()) return
        await modes.set('normal', sid)
        if (!live()) return
      }, 'ask')
    } else if (autoOn) {
      // auto → always
      paint('Switched to mode: Always-Approve', {
        ...prev,
        permissionMode: 'always-approve',
        statusText: '已切换到 always-approve 模式',
      })
      await persist(() => modes.set('always-approve', sid), 'always-approve')
    } else {
      // always → normal
      paint('Switched to mode: Normal', {
        ...prev,
        permissionMode: undefined,
        statusText: '已切换到 normal 模式',
      })
      await persist(() => modes.set('normal', sid), 'ask')
    }
  },

  selectMode: async (target: 'normal' | 'plan' | 'auto' | 'always-approve') => {
    if (blockGuestWrite(get())) return
    const s = get()
    const sid = s.sessionId
    if (!sid) {
      const modes = draftPermissionControl(s)
      if (!modes || target === 'plan' || s.modeWriting || s.emptyWorktreeBusy || s.modelWriting) return
      const scope = workspaceScope(s)
      const generation = bumpReseedGen()
      set({ modeWriting: scope })
      try {
        await modes.set(target)
        const current = get()
        if (current.modeWriting !== scope || !draftPermissionControl(current)) return
        if (generation !== currentReseedGen() && permissionModeId(permissionOf(current)) !== target) return
        const permissionMode = target === 'normal' ? undefined : target
        set({ permissionMode, pendingMode: { scope, patch: { permission: target } } })
        persistConfirmedPermission({ permissionMode })
      } catch (error) {
        if (get().modeWriting === scope) pushToast(error instanceof Error ? error.message : '切换权限失败')
      } finally {
        if (get().modeWriting === scope) set({ modeWriting: undefined })
      }
      return
    }
    const modes = modeControl(s)
    if (!modes) return
    const live = currentExtension(get, modes.key)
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
          await modes.togglePlan(sid)
          if (!live()) return
        }
        await modes.set('normal', sid)
        if (!live()) return
        rememberPermission('ask')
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
        await modes.set('auto', sid)
        if (!live()) return
        rememberPermission('auto')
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
        const ok = await turnOnAlwaysApprove(set, get)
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
    if (blockGuestWrite(get())) return
    const modes = modeControl(get())
    if (!modes) return
    const live = currentExtension(get, modes.key)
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
      await modes.togglePlan(sid)
    } catch (e) {
      if (!live()) return
      set(prev)
      if (sid) savePlanMode(sid, prev.planMode)
      appendEntry(set, {
        kind: 'error',
        text: '切换 plan 模式失败: ' + (e instanceof Error ? e.message : String(e)),
      })
    }
  },

  /**
   * /auto — toggle auto permission mode. Off plan: normal ↔ auto; in plan:
   * plan ↔ plan·auto (plan mode is preserved — the permission notification
   * does not touch it, and planMode is kept so the composer shows plan·auto).
   */
  setAutoMode: async () => {
    if (blockGuestWrite(get())) return
    const modes = modeControl(get())
    if (!modes) return
    const live = currentExtension(get, modes.key)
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
        await modes.set('normal', s.sessionId)
        if (!live()) return
        rememberPermission('ask')
      } else {
        set({
          permissionMode: 'auto',
          statusText: planOn ? '已切换到 plan·auto 模式' : '已切换到 auto 模式',
        })
        await modes.set('auto', s.sessionId)
        if (!live()) return
        rememberPermission('auto')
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
   * always-approve off plan, plan ↔ plan·always in plan.
   */
  setAlwaysApproveMode: async () => {
    if (blockGuestWrite(get())) return
    const modes = modeControl(get())
    if (!modes) return
    const live = currentExtension(get, modes.key)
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
        await modes.set('normal', s.sessionId)
        if (!live()) return
        rememberPermission('ask')
        return
      }
      const ok = await turnOnAlwaysApprove(set, get)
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
    if (blockGuestWrite(get())) return
    const modes = modeControl(get())
    if (!modes) return
    const live = currentExtension(get, modes.key)
    try {
      await modes.reset(get().sessionId)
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
  } satisfies Partial<ChatState>

  return actions
}
