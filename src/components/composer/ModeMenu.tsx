import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { RuntimePermissionsData } from '../../api/types/extensions'
import { usePane } from '../../hooks/usePane'
import { feature } from '../../store/chat/extensions'
import { workspaceCwd, workspaceScope } from '../../store/chat/workspace'
import { useCodexTheme } from '../../store/theme'
import { PERMISSION_OPTIONS, type useModeMenu } from './useModeMenu'

type ModeMenuProps = {
  pos: NonNullable<ReturnType<typeof useModeMenu>['modeMenuPos']>
  menu: ReturnType<typeof useModeMenu>
}

/**
 * 运行模式与权限菜单弹出层（composer 底部右下角）。
 * 分为 MODE（Plan 独立开关）、PERMISSION（权限单选）与按需显示的 规则 列表。
 */
export function ModeMenu({ pos, menu }: ModeMenuProps) {
  const codex = useCodexTheme()
  const { pushToast, useChatStore } = usePane()
  const [confirm, setConfirm] = useState<string>()
  const { currentPermId, inPlan, switchPerm, togglePlan } = menu
  const sessionId = useChatStore(s => s.sessionId)
  const cwd = useChatStore(workspaceCwd)
  const scope = useChatStore(workspaceScope)
  const permsFeature = useChatStore(s => feature(s, 'permissions'))
  const managePerms = useChatStore(s => feature(s, 'managePermissions'))
  const [rules, setRules] = useState<RuntimePermissionsData>()
  const [rulesBusy, setRulesBusy] = useState<string>()
  const [rulesError, setRulesError] = useState<string>()

  useEffect(() => {
    if (!permsFeature || !sessionId) {
      setRules(undefined)
      setRulesError(undefined)
      return
    }
    let active = true
    setRulesError(undefined)
    permsFeature.list(sessionId, cwd).then(data => {
      if (active) setRules(data)
    }).catch(err => {
      if (active) setRulesError(err instanceof Error ? err.message : String(err))
    })
    return () => { active = false }
  }, [permsFeature, sessionId, cwd, scope, currentPermId])

  const customRules = (rules?.sessionRules ?? []).filter(r => !(r.action === '*' && r.resource === '*'))
  const savedRules = rules?.saved ?? []
  const showRules = !!permsFeature && !!sessionId && (!!rulesError || customRules.length > 0 || savedRules.length > 0)

  const clearSessionRules = async () => {
    if (!managePerms || !sessionId || rulesBusy) return
    setRulesBusy('clear')
    try {
      await managePerms.clearSession(sessionId, cwd)
      setRules(prev => prev ? { ...prev, sessionRules: [] } : prev)
      menu.retry()
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '重置规则失败')
    } finally {
      setRulesBusy(undefined)
    }
  }

  const removeSavedRule = async (id: string) => {
    if (!managePerms || !sessionId || rulesBusy) return
    setRulesBusy(id)
    try {
      await managePerms.remove(sessionId, id, cwd)
      setRules(prev => prev ? { ...prev, saved: prev.saved.filter(item => item.id !== id) } : prev)
    } catch (err) {
      pushToast(err instanceof Error ? err.message : '删除规则失败')
    } finally {
      setRulesBusy(undefined)
    }
  }

  return (
    <div
      role="dialog"
      aria-label="会话权限"
      className="pointer-events-auto fixed z-50 flex flex-col gn-modal-panel gn-mode-menu"
      style={{
        bottom: pos.bottom,
        right: pos.right,
        maxHeight: pos.maxH,
        width: pos.width,
      }}
    >
      {menu.error ? (
        <div className="flex items-center gap-2 px-3 py-2 text-xs">
          <span role="alert" className="min-w-0 flex-1 break-words text-gn-muted">{menu.error}</span>
          <button type="button" className="shrink-0 rounded px-2 py-1 text-gn-cyan hover:bg-gn-bg-highlight" onClick={menu.retry}>重试</button>
        </div>
      ) : menu.notice && (
        <div role="status" className="px-3 py-2 text-xs text-gn-muted">{menu.notice}</div>
      )}
      {menu.hasPlan !== false && <>
      {/* MODE 分组标题 */}
      <div className="shrink-0 border-b border-gn-prompt-border px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gn-muted">
        {codex ? '模式' : 'MODE'}
      </div>

      {/* Plan 模式独立开关行（样式与下方列表完全统一） */}
      <div>
        <button
          type="button"
          disabled={menu.disabled || menu.planDisabled}
          aria-pressed={inPlan}
          onClick={() => { setConfirm(undefined); togglePlan() }}
          className={`block w-full cursor-pointer px-3 py-2 text-left transition-colors hover:bg-gn-bg-highlight/80 disabled:cursor-default disabled:opacity-50 ${
            inPlan ? 'bg-gn-bg-highlight/60' : ''
          }`}
        >
          <div className="flex items-center justify-between">
            <span
              className={`text-[12px] ${
                inPlan ? 'font-semibold text-gn-fg' : 'font-medium text-gn-fg2'
              }`}
            >
              Plan
            </span>
            {inPlan && (
              <span className="font-mono text-[10px] text-gn-orange">
                生效中
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[11px] leading-[1.3] text-gn-muted">
            只读探索并规划方案，可与任意权限叠加
          </div>
        </button>
      </div>

      </>}
      {menu.options?.length !== 0 && <>
      {/* PERMISSION 分组标题 */}
      <div className="shrink-0 border-t border-b border-gn-prompt-border/40 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gn-muted">
        {codex ? '权限' : 'PERMISSION'}
      </div>

      {/* 权限单选列表 */}
      <div className="min-h-0 flex-1 overflow-y-auto touch-pan-y overscroll-contain">
        {(menu.options ?? PERMISSION_OPTIONS).map((item) => {
          const active = currentPermId === item.id
          return (
            <button
              key={item.id}
              aria-pressed={active}
              type="button"
              disabled={menu.disabled || item.disabled}
              onClick={() => {
                if (item.unrestricted && !active && confirm !== item.id) setConfirm(item.id)
                else switchPerm(item.id)
              }}
              className={`block w-full cursor-pointer border-b border-gn-prompt-border/30 px-3 py-2 text-left transition-colors last:border-b-0 hover:bg-gn-bg-highlight/80 disabled:cursor-default disabled:opacity-50 ${
                active ? 'bg-gn-bg-highlight/60' : ''
              }`}
            >
              <div className="flex items-center justify-between">
                <span
                  className={`text-[12px] ${
                    active ? 'font-semibold text-gn-fg' : 'font-medium text-gn-fg2'
                  }`}
                >
                  {confirm === item.id ? '再次点击确认 · ' : ''}{item.label}
                </span>
                {active && (
                  <span className="font-mono text-[10px] text-gn-cyan">
                    生效中
                  </span>
                )}
              </div>
              <div className="mt-0.5 text-[11px] leading-[1.3] text-gn-muted">
                {item.desc}
              </div>
            </button>
          )
        })}
      </div>
      </>}
      {showRules && <>
      <div className="flex shrink-0 items-center justify-between border-t border-b border-gn-prompt-border/40 px-3 py-1.5 text-[10px] font-bold uppercase tracking-wider text-gn-muted">
        <span>规则</span>
        {customRules.length > 0 && managePerms && (
          <button
            type="button"
            disabled={!!rulesBusy}
            onClick={() => void clearSessionRules()}
            className="rounded px-1.5 py-0.5 text-[10px] font-normal normal-case tracking-normal text-gn-cyan hover:bg-gn-bg-highlight disabled:opacity-50"
          >
            重置
          </button>
        )}
      </div>
      <div className="max-h-36 overflow-y-auto overscroll-contain">
        {rulesError && (
          <div role="alert" className="px-3 py-2 text-[11px] text-gn-red">{rulesError}</div>
        )}
        {customRules.map((rule, idx) => (
          <div key={`${rule.effect}:${rule.action}:${rule.resource}:${idx}`} className="flex items-center gap-2 border-b border-gn-prompt-border/30 px-3 py-1.5 text-[11px] last:border-b-0">
            <span className="shrink-0 font-mono text-gn-orange">{rule.effect}</span>
            <span className="shrink-0 text-gn-fg2">{rule.action}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-gn-muted" title={rule.resource}>{rule.resource}</span>
          </div>
        ))}
        {savedRules.map(rule => (
          <div key={rule.id} className="flex items-center gap-2 border-b border-gn-prompt-border/30 px-3 py-1.5 text-[11px] last:border-b-0">
            <span className="shrink-0 text-gn-fg2">{rule.action}</span>
            <span className="min-w-0 flex-1 truncate font-mono text-gn-muted" title={rule.resource}>{rule.resource}</span>
            {managePerms && (
              <button
                type="button"
                aria-label={`删除规则 ${rule.action} ${rule.resource}`}
                disabled={!!rulesBusy}
                onClick={() => void removeSavedRule(rule.id)}
                className="shrink-0 rounded p-0.5 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-red disabled:opacity-50"
              >
                <X size={12} aria-hidden />
              </button>
            )}
          </div>
        ))}
      </div>
      </>}
    </div>
  )
}
