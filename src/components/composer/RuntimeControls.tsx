import { usePane } from '../../hooks/usePane'
import { Zap } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { commandsFor } from '../../commands/registry'
import { modelAccess, modelBusy, modelRows, readModels, restoreModelName } from '../../store/chat/modelCatalog'
import { currentRuntime, hostDisconnected, runtimeReadError, sessionCapability } from '../../store/chat/runtimes'
import { useHostDisplay } from '../../hooks/useHostDisplay'
import { workspaceScope } from '../../store/chat/workspace'
import { usePins } from '../../store/historyPins'
import { useAgentDefaults } from '../../store/agentDefaults'
import { rememberedModel } from '../../store/prefsEntries'
import { AgentIcon } from '../ui/AgentIcon'
import { ModelMenu } from './ModelMenu'
import { useModelMenu } from './useModelMenu'

type Props = {
  runtimeId: string
  sessionId?: string
  guest: boolean
  inline?: { color: string; nameRef: React.RefObject<HTMLSpanElement | null>; closeMode: () => void; caption: string }
}

export function RuntimeControls({ runtimeId, sessionId, guest, inline }: Props) {
  const { paneScope, pushToast, useChatStore, useUiStore } = usePane()
  const { registerModelMenuOpener } = commandsFor(paneScope)
  const menu = useModelMenu()
  const { modelOpen, setModelOpen, modelMenuPos } = menu
  const scope = useChatStore(workspaceScope)
  const runtime = useChatStore(currentRuntime)
  const access = useChatStore((s) => modelAccess(s).read)
  const canOpenInfo = useChatStore(s => (s.conn === 'ready' || s.conn === 'busy') && sessionCapability(s, 'sessionInfo'))
  const busy = useChatStore(modelBusy)
  const writing = useChatStore((s) => !!s.modelWriting)
  const revision = useChatStore((s) => s.runtimeModelRevision)
  const loadingSession = useChatStore((s) => s.historyLoading || s.newSessionPending)
  const loaded = useChatStore((s) => s.modelCatalogScope === scope)
  useChatStore(s => s.models)
  const [loading, setLoading] = useState(!loaded)
  const [retry, setRetry] = useState(0)
  const state = useChatStore.getState()
  const { write, preference: remember } = modelAccess(state)
  const pending = useChatStore(s => s.pendingModel)
  const defaults = useAgentDefaults(state.hostId, runtimeId)
  const remembered = usePins(s => !sessionId && remember ? JSON.stringify(rememberedModel(s.entries, runtimeId)) : undefined)
  const saved = !sessionId && defaults?.modelId
    ? JSON.stringify([defaults.modelId, defaults.reasoningEffort, defaults.contextWindow, defaults.fast]) : remembered
  const lastPreview = useRef(saved)
  const models = modelRows(state)
  const disconnected = useChatStore(hostDisconnected)
  const canRead = !guest && !disconnected && access
  // 没有偏好时按需读取目录，避免重复加载。
  const deferPreview = !saved && !lastPreview.current && !pending && !modelOpen && (runtimeId === 'codex' || runtimeId === 'dsh' || (runtimeId === 'grok' && !sessionId))
  const missingName = useChatStore(s => !s.modelName || s.modelName === s.currentModelId ? s.currentModelId : undefined)
  useEffect(() => {
    if (canRead && deferPreview && sessionId && missingName && !loaded && !loadingSession && !writing) {
      void restoreModelName(useChatStore.getState, useChatStore.setState).catch(() => {})
    }
  }, [useChatStore, canRead, deferPreview, sessionId, missingName, loaded, loadingSession, writing, scope])
  useEffect(() => {
    if (!canRead || deferPreview || loadingSession || writing) {
      setLoading(false)
      return
    }
    const now = useChatStore.getState()
    // Hub 的启动拉取或跨端广播可能晚于空白草稿的模型目录。
    if (now.modelCatalogScope === scope && now.modelLoadedRevision === revision && !retry && lastPreview.current === saved) return
    lastPreview.current = saved
    let active = true
    setLoading(true)
    void readModels(useChatStore.getState, useChatStore.setState).catch((error: unknown) => {
      const message = runtimeReadError(error, '模型')
      if (active && message) pushToast(message)
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [useChatStore, pushToast, canRead, deferPreview, scope, revision, retry, loadingSession, writing, saved])

  useEffect(() => {
    registerModelMenuOpener(() => {
      if (canRead && !modelBusy(useChatStore.getState())) setModelOpen(true)
    })
    return () => registerModelMenuOpener(null)
  }, [registerModelMenuOpener, useChatStore, canRead, setModelOpen])

  // A restored session can already identify its model while its catalog
  // is loading. Never borrow that label for another host or an empty draft.
  const restored = !!sessionId && sessionId === state.sessionId && canRead
  const showSelection = loaded || restored
  const placeholder = !canRead ? '模型'
    : deferPreview && !loaded ? '选择模型'
    : loading || loadingSession || writing ? '读取模型…'
    : !loaded ? '读取模型失败 · 重试'
    : models.length ? '默认模型' : '使用 Agent 默认模型'
  const { caption, effort, fast, name, showPicker, showInfo } = useHostDisplay({
    fast: runtimeId === 'codex' && models.some(model => model.modelId === menu.activeId && model.fast),
    caption: inline?.caption || (showSelection && menu.modelName) || placeholder,
    effort: showSelection && menu.modelName ? menu.reasoningEffort : undefined,
    name: runtime?.name || runtimeId || '待确认',
    showPicker: canRead,
    showInfo: canOpenInfo,
  })
  const picker = (
    <span ref={menu.modelRef} className="relative z-30 flex min-w-0 shrink">
      <button
        title={`${caption}${effort ? ` (${effort})` : ''}${fast ? ' · Fast' : ''} · ${guest ? '访客只读' : '点击切换模型'}`}
        ref={menu.modelBtnRef}
        type="button"
        disabled={!canRead || busy || writing}
        className="pointer-events-auto inline-flex min-w-0 max-w-full items-center gap-1 rounded px-0.5 transition-colors hover:bg-gn-bg-highlight disabled:cursor-default disabled:opacity-60"
        style={{ color: inline?.color }}
        onClick={() => {
          inline?.closeMode()
          if (!deferPreview && !loading && !models.length) setRetry((n) => n + 1)
          setModelOpen((open) => !open)
        }}>
        <span ref={inline?.nameRef} className="min-w-0 truncate">{caption}</span>
        {effort && <span className="shrink-0 whitespace-nowrap">({effort})</span>}
        {fast && <Zap size={13} className="shrink-0" aria-label="Fast" />}
      </button>
      {canRead && !busy && modelOpen && modelMenuPos && (
        <ModelMenu loaded={loaded} models={models} menu={menu} pos={modelMenuPos} readOnly={!write} codex={runtimeId === 'codex'} writing={writing}
          onRetry={() => setRetry((n) => n + 1)} loading={loading} />
      )}
    </span>
  )
  // 权限菜单就绪前后使用同一个 Agent 标识，会话信息能力只决定能否点击。
  const label = runtimeId ? <>
    <AgentIcon id={runtimeId} size={13} />
    <span className="sr-only @min-[30rem]/footer:not-sr-only">{name}</span>
  </> : name
  const agentClass = 'pr-1.5 inline-flex shrink-0 items-center gap-1 text-gn-cyan'
  const agent = sessionId && showInfo && !guest ? (
    <button type="button" disabled={!canOpenInfo || disconnected} className={agentClass + ' pointer-events-auto hover:underline'} title={name + ' · 查看会话信息'}
      onClick={() => useUiStore.getState().openOverlay({ kind: 'session-info' })}>{label}</button>
  ) : <span className={agentClass} title={name}>{label}</span>
  if (inline) return <>
    {agent}
    {picker}
  </>
  return (
    <div className="@container/footer absolute -bottom-[6px] right-2 left-8 flex justify-end text-[11px] leading-none text-gn-muted">
      <div className="flex min-w-0 max-w-full items-center bg-gn-bg-base px-1">
        {agent}
        {showPicker && picker}
      </div>
    </div>
  )
}
