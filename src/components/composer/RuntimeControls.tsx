import { useEffect, useState } from 'react'
import { registerModelMenuOpener } from '../../commands/registry'
import { extensionScope, feature } from '../../store/chat/extensions'
import { useChatStore } from '../../store/chat'
import { modelAccess, modelBusy, modelRows, readModels } from '../../store/chat/modelCatalog'
import { currentRuntime, runtimeDefault, setRuntimeDefault, sessionCapability } from '../../store/chat/runtimes'
import { workspaceScope } from '../../store/chat/workspace'
import { useUiStore } from '../../store/ui'
import { pushToast } from '../../store/toast'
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
  const [loading, setLoading] = useState(!loaded)
  const [retry, setRetry] = useState(0)
  const state = useChatStore.getState()
  const { write, manage, preference } = modelAccess(state)
  const saved = preference && runtimeDefault(state.hostId, runtimeId)
  const models = modelRows(state)
  const canRead = !guest && access
  // 浏览原生历史时，打开菜单才请求需要启动 Agent 的模型目录。
  const deferPreview = !modelOpen && (runtimeId === 'codex' || runtimeId === 'dsh' || (runtimeId === 'grok' && !sessionId))
  useEffect(() => {
    if (!canRead || deferPreview || loadingSession || writing) {
      setLoading(false)
      return
    }
    const now = useChatStore.getState()
    if (now.modelCatalogScope === scope && now.modelLoadedRevision === revision && !retry) return
    let active = true
    setLoading(true)
    void readModels(useChatStore.getState, useChatStore.setState).catch((error: unknown) => {
      if (active) pushToast(error instanceof Error ? error.message : '读取模型失败')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [canRead, deferPreview, scope, revision, retry, loadingSession, writing])

  useEffect(() => {
    registerModelMenuOpener(() => {
      if (canRead && !modelBusy(useChatStore.getState())) setModelOpen(true)
    })
    return () => registerModelMenuOpener(null)
  }, [canRead, setModelOpen])

  const reset = () => {
    if (workspaceScope(useChatStore.getState()) !== scope || !state.hostId) return
    setRuntimeDefault(state.hostId, runtimeId)
    setModelOpen(false)
    if (!sessionId) useChatStore.setState({ pendingModel: undefined, modelName: undefined, currentModelId: undefined, reasoningEffort: undefined })
    setRetry((n) => n + 1)
  }
  const saveNative = async () => {
    const s = useChatStore.getState()
    const defaults = feature(s, 'defaultModel')
    if (workspaceScope(s) !== scope || !defaults || !s.currentModelId || modelBusy(s)) return
    const target = extensionScope(s)
    setModelOpen(false)
    try {
      const result = await defaults.save(s.currentModelId, s.reasoningEffort)
      if (target === extensionScope(useChatStore.getState())) {
        useChatStore.setState((cur) => ({ runtimeModelRevision: (cur.runtimeModelRevision ?? 0) + 1 }))
        if (result?.warning) pushToast(result.warning, { type: 'warning' })
        else if (result?.reloaded === false) pushToast('已保存原生默认模型，运行时重新加载失败', { type: 'warning' })
        else pushToast('已写入原生默认模型')
      }
    } catch (error) {
      if (target === extensionScope(useChatStore.getState())) pushToast(error instanceof Error ? error.message : '保存失败')
    }
  }
  // A restored session can already identify its model while its catalog
  // is loading. Never borrow that label for another host or an empty draft.
  const restored = !!sessionId && sessionId === state.sessionId && canRead
  const showSelection = loaded || restored
  const placeholder = !canRead ? '模型'
    : deferPreview && !loaded ? '选择模型'
    : loading || loadingSession || writing ? '读取模型…'
    : !loaded ? '读取模型失败 · 重试'
    : models.length ? '默认模型' : '未找到可用模型 · 重试'
  const caption = inline?.caption || (showSelection && menu.modelName) || placeholder
  const effort = showSelection && menu.modelName ? menu.reasoningEffort : undefined
  const picker = (
    <span ref={menu.modelRef} className="relative z-30 flex min-w-0 shrink">
      <button
        title={`${caption}${effort ? ` (${effort})` : ''} · ${guest ? '访客只读' : '点击切换模型'}`}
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
      </button>
      {canRead && !busy && modelOpen && modelMenuPos && (
        <ModelMenu models={models} menu={menu} pos={modelMenuPos} readOnly={!write}
          showAsDefault={preference && write} onResetDefault={saved ? reset : undefined}
          onSaveNative={manage && write && models.some(menu.modelActive) ? saveNative : undefined}
          onRetry={() => setRetry((n) => n + 1)} loading={loading} />
      )}
    </span>
  )
  // 权限菜单就绪前后使用同一个 Agent 标识，会话信息能力只决定能否点击。
  const name = runtime?.name || runtimeId || '待确认'
  const label = runtimeId ? <>
    <AgentIcon id={runtimeId} size={13} />
    <span className="sr-only @min-[30rem]/footer:not-sr-only">{name}</span>
  </> : name
  const agentClass = 'mr-1.5 inline-flex shrink-0 items-center gap-1 text-gn-cyan'
  const agent = sessionId && canOpenInfo && !guest ? (
    <button type="button" className={agentClass + ' pointer-events-auto hover:underline'} title={name + ' · 查看会话信息'}
      onClick={() => useUiStore.getState().openOverlay({ kind: 'session-info' })}>{label}</button>
  ) : <span className={agentClass} title={name}>{label}</span>
  if (inline) return <>
    {sessionId && agent}
    {picker}
  </>
  return (
    <div className="@container/footer absolute -bottom-[6px] right-2 left-8 flex justify-end text-[11px] leading-none text-gn-muted">
      <div className="flex min-w-0 max-w-full items-center bg-gn-bg-base px-1">
        {agent}
        {canRead && picker}
      </div>
    </div>
  )
}
