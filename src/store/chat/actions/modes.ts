import { paneOf } from '../../paneScope'
import type { ModePatch, RuntimeModes } from '../../../api/types/session.payloads.generated'
import { currentExtension } from '../extensions'
import { setAgentDefaults } from '../../agentDefaults'
import { viewRuntime } from '../runtimes'
import { canCycleMode, modeControl } from '../commandAccess'
import { confirmedRuntimeMode } from '../modeSnapshot'
import { workspaceScope } from '../workspace'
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
  const { transport } = paneOf(get)
  const { bumpReseedGen, currentReseedGen, persistConfirmedPermission, savePlanMode } = modesFor(get)

  function rememberPermission(permission: PermissionMode) {
    const state = get()
    if (permissionOf(state) !== permission) return
    persistConfirmedPermission({ permissionMode: permission })
    setAgentDefaults(state.hostId, viewRuntime(state), { permission: permissionModeId(permission) })
  }

  function applyConfirmedSnapshot(result: RuntimeModes | undefined) {
    if (!result) return
    set(confirmedRuntimeMode(get(), result))
  }

  const actions = {
    cycleMode: async () => {
      if (blockGuestWrite(get())) return
      if (!canCycleMode(get())) return
      const s = get()
      const sid = s.sessionId
      if (!sid) return
      const scope = workspaceScope(s)
      const runtimeId = viewRuntime(s)
      const isCurrent = () => workspaceScope(get()) === scope && canCycleMode(get())
      const cycle = bumpReseedGen()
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
      const persist = async (patch: ModePatch, write?: PermissionMode) => {
        try {
          const result = await transport.setRuntimeMode(runtimeId, sid, patch)
          if (!isCurrent() || cycle !== currentReseedGen()) return
          applyConfirmedSnapshot(result)
          if (write) rememberPermission(write)
        } catch (e) {
          if (!isCurrent()) return
          if (cycle !== currentReseedGen()) return
          set(prev)
          appendEntry(set, {
            kind: 'error',
            text: `切换模式失败: ${e instanceof Error ? e.message : String(e)}`,
          })
        }
      }
      if (!planOn && !autoOn && !alwaysOn) {
        paint('Switched to mode: Plan', {
          ...prev,
          planMode: true,
          permissionMode: undefined,
          statusText: '已切换到 plan 模式',
        })
        await persist({ plan: true })
      } else if (planOn && !autoOn && !alwaysOn) {
        paint('Switched to mode: Auto', {
          planMode: false,
          permissionMode: 'auto',
          statusText: '已切换到 auto 模式',
        })
        await persist({ plan: false, permission: 'auto' }, 'auto')
      } else if (planOn && autoOn) {
        paint('Switched to mode: Always-Approve', {
          planMode: false,
          permissionMode: 'always-approve',
          statusText: '已切换到 always-approve 模式',
        })
        await persist({ plan: false, permission: 'always-approve' }, 'always-approve')
      } else if (planOn) {
        paint('Switched to mode: Normal', {
          planMode: false,
          permissionMode: undefined,
          statusText: '已切换到 normal 模式',
        })
        await persist({ plan: false, permission: 'normal' }, 'ask')
      } else if (autoOn) {
        paint('Switched to mode: Always-Approve', {
          ...prev,
          permissionMode: 'always-approve',
          statusText: '已切换到 always-approve 模式',
        })
        await persist({ permission: 'always-approve' }, 'always-approve')
      } else {
        paint('Switched to mode: Normal', {
          ...prev,
          permissionMode: undefined,
          statusText: '已切换到 normal 模式',
        })
        await persist({ permission: 'normal' }, 'ask')
      }
    },

    togglePlanMode: async () => {
      if (blockGuestWrite(get())) return
      if (!canCycleMode(get())) return
      const s = get()
      const sid = s.sessionId
      if (!sid) return
      const scope = workspaceScope(s)
      const runtimeId = viewRuntime(s)
      const isCurrent = () => workspaceScope(get()) === scope && canCycleMode(get())
      const planOn = inPlan(s)
      if (s.modelDeferred) {
        if (s.modeWriting || s.modelWriting) return
        const plan = !(s.pendingMode?.patch?.plan ?? planOn)
        set({ pendingMode: { scope, patch: { ...s.pendingMode?.patch, plan } } })
        return
      }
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
      savePlanMode(sid, targetPlan)

      try {
        const result = await transport.setRuntimeMode(runtimeId, sid, { plan: targetPlan })
        if (!isCurrent()) return
        applyConfirmedSnapshot(result)
      } catch (e) {
        if (!isCurrent()) return
        set(prev)
        savePlanMode(sid, prev.planMode)
        appendEntry(set, {
          kind: 'error',
          text: '切换 plan 模式失败: ' + (e instanceof Error ? e.message : String(e)),
        })
      }
    },

    setAutoMode: async () => {
      if (blockGuestWrite(get())) return
      if (!canCycleMode(get())) return
      const s = get()
      const sid = s.sessionId
      if (!sid) return
      const scope = workspaceScope(s)
      const runtimeId = viewRuntime(s)
      const isCurrent = () => workspaceScope(get()) === scope && canCycleMode(get())
      const planOn = inPlan(s)
      const autoOn = inAuto(s)
      const prev = { permissionMode: s.permissionMode }
      try {
        if (autoOn) {
          set({
            permissionMode: undefined,
            statusText: planOn ? '已退出 auto（plan 保持）' : '已切换到 normal 模式',
          })
          const result = await transport.setRuntimeMode(runtimeId, sid, { permission: 'normal' })
          if (!isCurrent()) return
          applyConfirmedSnapshot(result)
          rememberPermission('ask')
        } else {
          set({
            permissionMode: 'auto',
            statusText: planOn ? '已切换到 plan·auto 模式' : '已切换到 auto 模式',
          })
          const result = await transport.setRuntimeMode(runtimeId, sid, { permission: 'auto' })
          if (!isCurrent()) return
          applyConfirmedSnapshot(result)
          rememberPermission('auto')
        }
      } catch (e) {
        if (!isCurrent()) return
        set(prev)
        appendEntry(set, {
          kind: 'error',
          text: `切换 auto 模式失败: ${e instanceof Error ? e.message : String(e)}`,
        })
      }
    },

    setAlwaysApproveMode: async () => {
      if (blockGuestWrite(get())) return
      if (!canCycleMode(get())) return
      const s = get()
      const sid = s.sessionId
      if (!sid) return
      const scope = workspaceScope(s)
      const runtimeId = viewRuntime(s)
      const isCurrent = () => workspaceScope(get()) === scope && canCycleMode(get())
      const planOn = inPlan(s)
      const alwaysOn = inAlwaysApprove(s)
      const prev = { permissionMode: s.permissionMode }
      try {
        if (alwaysOn) {
          set({
            permissionMode: undefined,
            statusText: planOn ? '已退出 always-approve（plan 保持）' : '已切换到 normal 模式',
          })
          const result = await transport.setRuntimeMode(runtimeId, sid, { permission: 'normal' })
          if (!isCurrent()) return
          applyConfirmedSnapshot(result)
          rememberPermission('ask')
          return
        }
        const ok = await turnOnAlwaysApprove(set, get)
        if (!isCurrent()) return
        if (!ok) {
          set(prev)
          appendEntry(set, {
            kind: 'error',
            text: 'host 暂不支持运行时切换 always-approve',
          })
        }
      } catch (e) {
        if (!isCurrent()) return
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
