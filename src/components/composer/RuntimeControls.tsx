import { useEffect, useMemo, useRef, useState } from 'react'
import { transport } from '../../api/client'
import { runtimeDefault, runtimeScope, setRuntimeDefault } from '../../store/chat/runtimes'
import { selectRuntimeModel } from '../../store/chat/runtimeModel'
import type { ModelOption } from '../../api/types'
import { useChatStore } from '../../store/chat'
import { useUiStore } from '../../store/ui'
import { pushToast } from '../../store/toast'
import { useAnchoredMenu } from '../../hooks/useAnchoredMenu'
import { formatEffortLabel, ModelMenu } from './ModelMenu'

type Props = { runtimeId: string; sessionId?: string; guest: boolean }

/**
 * 非 grok runtime（pi / codex / dsh…）的 composer 底栏。
 *
 * 模型槽与 grok 底栏同款：caption 显示 `模型名 (档位)`，点开是同一份
 * ModelMenu（模型行 + effort chips）。数据源不同（grok 走会话 models
 * 快照，这里走 `/api/runtime-models`），外观与交互不另起一套——不再用
 * 原生 `<select>` 特化某个 runtime。
 */
export function RuntimeControls({ runtimeId, sessionId, guest }: Props) {
  const runtime = useChatStore((state) => state.runtimes?.find((item) => item.id === runtimeId))
  const busy = useChatStore((state) => state.conn === 'busy' || state.newSessionPending)
  const pending = useChatStore((state) => state.pendingModel)
  const hostId = useChatStore((s) => s.hostId)
  const key = runtimeScope(hostId, runtimeId, sessionId)
  const catalog = useChatStore((s) => s.runtimeModels?.key === key ? s.runtimeModels.data : undefined)
  const refresh = useChatStore((s) => s.runtimeModelRevision)
  const menuRequest = useChatStore((s) => s.runtimeMenuRequest)
  const [setAsDefault, setSetAsDefault] = useState(false)
  const saved = runtime?.capabilities.modelPreference ? runtimeDefault(hostId, runtimeId) : undefined
  const [loading, setLoading] = useState(false)
  const [revision, setRevision] = useState(0)
  // 空状态下的模型预览只认 runtime 自己声明的能力（pi 的 driver 已声明
  // modelPreview）——不再按 runtimeId 特化。
  const preview = runtime?.capabilities.modelPreview === true
  const supported = runtime?.capabilities.modelSwitch && !guest && (!!sessionId || preview)

  useEffect(() => {
    const autoLoad = preview && (sessionId || saved?.modelId)
    if (!supported || (!autoLoad && revision === 0)) return
    let active = true
    setLoading(true)
    void transport.runtimeModels(runtimeId, sessionId).then((data) => {
      if (!active) return
      useChatStore.setState({ runtimeModels: { key, data } })
      const preferred = runtimeDefault(hostId, runtimeId)
      if (!sessionId && hostId && preferred && !data.availableModels.some((m) => m.modelId === preferred.modelId)) {
        setRuntimeDefault(hostId, runtimeId)
        pushToast('默认模型已不可用，请重新选择')
      }
    }).catch((error: unknown) => {
      if (active) pushToast(error instanceof Error ? error.message : '模型列表加载失败')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [runtimeId, sessionId, supported, preview, revision, refresh, hostId, key, saved?.modelId])

  const selection = sessionId ? undefined : pending ?? saved
  const modelId = selection?.modelId ?? catalog?.currentModelId ?? ''
  const effort = (selection ? selection.reasoningEffort : catalog?.reasoningEffort) ?? ''

  /** 目录 → grok 底栏用的同一份 ModelOption 形状（档位是纯字符串列表）。 */
  const models = useMemo<ModelOption[]>(
    () =>
      (catalog?.availableModels ?? []).map((m) => {
        const levels = m.reasoningEfforts ?? []
        return {
          modelId: m.modelId,
          name: m.name,
          supportsReasoningEffort: levels.length > 0,
          reasoningEfforts: levels.map((level) => ({
            id: level,
            label: level,
            value: level,
          })),
        }
      }),
    [catalog],
  )

  const [modelOpen, setModelOpen] = useState(false)
  const modelRef = useRef<HTMLSpanElement | null>(null)
  const modelBtnRef = useRef<HTMLButtonElement | null>(null)
  const modelMenuPos = useAnchoredMenu({
    open: modelOpen,
    anchorRef: modelBtnRef,
    menuRef: modelRef,
    setOpen: setModelOpen,
    minHeight: 120,
    maxHeight: 320,
    maxWidth: 288,
    gap: 6,
    pad: 8,
  })

  // 菜单关闭即丢弃草稿（与 useModelMenu 一样：下次打开从当前值重新点）。
  const [drafts, setDrafts] = useState<Record<string, { effort?: string }>>({})
  useEffect(() => {
    if (!modelOpen) {
      setDrafts({})
      setSetAsDefault(false)
    }
  }, [modelOpen])

  const seenRequest = useRef(menuRequest)
  const [openAfterLoad, setOpenAfterLoad] = useState(false)
  useEffect(() => {
    if (!supported || menuRequest === seenRequest.current) return
    seenRequest.current = menuRequest
    if (models.length) setModelOpen(true)
    else {
      setOpenAfterLoad(true)
      setRevision((v) => v + 1)
    }
  }, [supported, menuRequest, models.length])
  useEffect(() => {
    if (openAfterLoad && models.length) {
      setOpenAfterLoad(false)
      setModelOpen(true)
    }
  }, [openAfterLoad, models.length])

  const model = models.find((item) => item.modelId === modelId)
  const captionBase = model?.name || modelId || runtime?.name || runtimeId
  const captionEffort = effort ? formatEffortLabel({ value: effort }) || effort : ''

  // ── ModelMenu 适配：同一份菜单组件，动作接到本 runtime 的 set_model ──
  const effortActive = (opt: { id: string; value: string }) => {
    const cur = effort.trim().toLowerCase()
    if (!cur) return false
    return cur === opt.value.toLowerCase() || cur === opt.id.toLowerCase()
  }
  const modelActive = (m: { modelId: string; name?: string }) => m.modelId === modelId
  const switchModel = (next: string, level?: string) => {
    setModelOpen(false)
    void selectRuntimeModel(useChatStore.getState, useChatStore.setState, runtimeId, sessionId, next, level, setAsDefault)
    setSetAsDefault(false)
  }
  const pickOption = (
    target: string,
    categories: number,
    patch: { effort?: string },
    fallbackEffort?: string,
  ) => {
    const next = { ...(drafts[target] ?? {}), ...patch }
    setDrafts((d) => ({ ...d, [target]: next }))
    if (categories === 0 || Object.keys(next).length >= categories) {
      switchModel(target, next.effort ?? fallbackEffort)
    }
  }
  const menu = {
    reasoningEffort: effort,
    setAsDefault,
    setSetAsDefault,
    switchModel,
    pickOption,
    draftEffort: (id: string) => drafts[id]?.effort,
    draftWindow: (_id: string) => undefined,
    effortActive,
    modelActive,
  }

  return (
    <div className="absolute -bottom-[6px] right-2 left-8 flex justify-end text-[11px] leading-none text-gn-muted">
      <div className="flex min-w-0 max-w-full items-center gap-1.5 bg-gn-bg-base px-1">
        {sessionId && runtime?.capabilities.sessionInfo && !guest ? (
          <button
            type="button"
            className="shrink-0 text-gn-cyan hover:underline"
            title="查看会话信息"
            onClick={() => useUiStore.getState().openOverlay({ kind: 'session-info' })}
          >{runtime.name}</button>
        ) : <span className="shrink-0 text-gn-cyan">{runtime?.name ?? runtimeId}</span>}
        {supported && (models.length ? (
          <span ref={modelRef} className="relative z-30 flex min-w-0 shrink">
            <button
              ref={modelBtnRef}
              type="button"
              disabled={guest || busy || loading}
              onClick={() => {
                if (guest) return
                setModelOpen((v) => !v)
              }}
              className="pointer-events-auto inline-flex min-w-0 max-w-full items-center gap-1 rounded px-0.5 text-gn-fg2 transition-colors hover:bg-gn-bg-highlight disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent"
              title={`${captionEffort ? `${captionBase} (${captionEffort})` : captionBase} · 点击切换模型`}
            >
              <span className="min-w-0 truncate">{captionBase}</span>
              {captionEffort && (
                <span className="shrink-0 whitespace-nowrap">({captionEffort})</span>
              )}
            </button>
            {!guest && modelOpen && modelMenuPos && (
              <ModelMenu
                models={models}
                pos={modelMenuPos}
                menu={menu}
                showAsDefault={!!hostId && runtime?.capabilities.modelPreference === true}
                defaultScope="browser"
                onResetDefault={hostId && saved ? () => {
                  setRuntimeDefault(hostId, runtimeId)
                  setSetAsDefault(false)
                  setModelOpen(false)
                  pushToast('新对话将使用运行时默认模型')
                } : undefined}
              />
            )}
          </span>
        ) : (
          <button
            type="button"
            disabled={loading || busy}
            className="shrink-0 disabled:opacity-60"
            onClick={() => setRevision((value) => value + 1)}
          >
            {loading ? '读取模型…' : catalog ? '未找到可用模型 · 重试' : '选择模型'}
          </button>
        ))}
      </div>
    </div>
  )
}
