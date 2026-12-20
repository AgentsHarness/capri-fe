import { Check, ChevronRight, Infinity as InfinityIcon, Zap } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { ModelOption, ReasoningEffortOption } from '../../api/types/extensions'
import { effortWeight, formatEffortLabel, resolveEffort } from '../../lib/modelEffort'
import {
  activeContextWindow,
  contextWindowOptions,
  formatContextWindow,
  modelRowDetail,
  modelRowTitle,
} from '../../store/chat/model'
import { useCodexTheme } from '../../store/theme'
import type { AnchoredMenuPos } from '../../hooks/useAnchoredMenu'
import type { useModelMenu } from './useModelMenu'

type ModelMenuProps = {
  models: ModelOption[]
  pos: AnchoredMenuPos
  menu: Pick<ReturnType<typeof useModelMenu>, 'activeId' | 'reasoningEffort' | 'switchModel' | 'setModelOpen'>
  codex?: boolean
  readOnly?: boolean
  writing?: boolean
  loading?: boolean
  loaded?: boolean
  onRetry?: () => void
}

function EffortSlider({ levels, selected, disabled, preview, commit, codexTheme }: {
  levels: ReasoningEffortOption[]
  selected: ReasoningEffortOption
  disabled: boolean
  preview: (value?: string) => void
  commit: (value: string) => void
  codexTheme: boolean
}) {
  const dragging = useRef(false)
  const index = levels.indexOf(selected)
  const last = levels.length - 1
  const width = `${(index / last) * 100}%`
  return (
    <div className="gn-effort-slider relative flex h-9 min-w-0 flex-1 items-center">
      {codexTheme ? (
        <div className="pointer-events-none relative mx-3 h-[18px] flex-1">
          <div className="absolute inset-y-0 -inset-x-[9px] rounded-full bg-gn-muted/20 ring-1 ring-inset ring-gn-muted/10" />
          <div className="gn-effort-fill absolute inset-y-0 left-0" style={{ width }}>
            <span className="absolute inset-y-0 -left-[9px] right-0 rounded-l-full bg-[#0785ff]" />
            <span className="gn-effort-thumb absolute right-0 top-1/2 z-10 size-6 translate-x-1/2 -translate-y-1/2 rounded-full border border-black/10 bg-white shadow-sm" />
          </div>
          <div className="absolute inset-y-0 -inset-x-0.5 flex items-center justify-between">
            {levels.map((level, tick) => (
              <span key={level.value} className={`gn-effort-tick size-1 rounded-full ${
                tick < index ? 'bg-white/45' : 'bg-gn-muted/55'
              }`} />
            ))}
          </div>
        </div>
      ) : (
        <div className="pointer-events-none relative mx-3 h-0.5 flex-1 bg-gn-prompt-border">
          <span className="gn-effort-fill absolute inset-y-0 left-0 bg-gn-cyan" style={{ width }} />
          <div className="absolute -inset-x-0.5 top-1/2 flex -translate-y-1/2 items-center justify-between">
            {levels.map((level, tick) => (
              <span key={level.value} className={`gn-effort-tick size-1 rounded-[1px] ${tick <= index ? 'bg-gn-cyan' : 'bg-gn-gray'}`} />
            ))}
          </div>
          <span className="gn-effort-thumb absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px] bg-gn-cyan ring-2 ring-gn-bg-base"
            style={{ left: width }} />
        </div>
      )}
      <input
        type="range" min={0} max={last} step={1} value={index}
        aria-label="思考强度" aria-valuetext={formatEffortLabel(selected)} disabled={disabled}
        className="absolute inset-0 h-full w-full cursor-pointer touch-none opacity-0"
        onPointerDown={event => {
          if (event.button !== 0) return
          dragging.current = true
          event.currentTarget.setPointerCapture?.(event.pointerId)
        }}
        onChange={event => {
          const value = levels[event.currentTarget.valueAsNumber].value
          if (dragging.current) preview(value)
          else commit(value)
        }}
        onPointerUp={event => {
          if (!dragging.current) return
          dragging.current = false
          commit(levels[event.currentTarget.valueAsNumber].value)
        }}
        onPointerCancel={() => {
          dragging.current = false
          preview()
        }}
      />
    </div>
  )
}

export function ModelMenu({ models, pos, menu, codex, readOnly, writing, loading, loaded, onRetry }: ModelMenuProps) {
  const codexTheme = useCodexTheme()
  const active = models.find(model => model.modelId === menu.activeId)
  const activeButton = useRef<HTMLButtonElement>(null)
  const [preview, setPreview] = useState<string>()
  const [previous, setPrevious] = useState<{ modelId: string; value: string }>()
  const efforts = active?.reasoningEfforts ?? []
  const persistent = codex ? resolveEffort(efforts, 'persistent') : undefined
  const levels = efforts.filter(level => level !== persistent)
    .sort((left, right) => effortWeight(left) - effortWeight(right))
  const current = resolveEffort(efforts, menu.reasoningEffort) ?? efforts.find(level => level.default)
  const savedLevel = previous?.modelId === active?.modelId ? previous?.value : undefined
  const normal = resolveEffort(levels, current?.value) ?? resolveEffort(levels, savedLevel)
    ?? levels.find(level => level.default) ?? levels[0]
  const displayed = resolveEffort(efforts, preview) ?? current
  const selected = displayed && displayed !== persistent ? displayed : normal
  const windows = contextWindowOptions(active)
  const fast = codex && active?.supportsFast
  const disabled = readOnly || writing
  const showSlider = levels.length > 1
  const showPersistent = !!persistent && !!normal
  const showControls = showSlider || fast || showPersistent

  useEffect(() => {
    activeButton.current?.scrollIntoView?.({ block: 'nearest' })
  }, [active?.modelId])

  async function changeEffort(value: string) {
    if (!active || current?.value === value) {
      setPreview(undefined)
      return
    }
    if (value === persistent?.value && normal) setPrevious({ modelId: active.modelId, value: normal.value })
    setPreview(value)
    try {
      await menu.switchModel(active.modelId, value)
    } finally {
      setPreview(undefined)
    }
  }

  const slider = showSlider && (
    <EffortSlider key={active?.modelId} levels={levels} selected={selected}
      disabled={!!disabled} preview={setPreview} commit={changeEffort} codexTheme={codexTheme} />
  )

  return (
    <div role="dialog" aria-label={readOnly ? '模型目录' : '切换模型'} aria-busy={writing || loading}
      className="pointer-events-auto fixed z-50 flex flex-col gn-modal-panel gn-model-menu text-gn-fg"
      style={{ bottom: pos.bottom, right: pos.right, maxHeight: pos.maxH, width: pos.width }}>
      <div className="min-h-0 flex-1 overflow-y-auto touch-pan-y overscroll-contain">
        {!models.length && <button type="button" className="px-3 py-2" disabled={loading} onClick={onRetry}>
          {loading ? '读取模型…' : loaded ? '使用 Agent 默认模型 · 刷新' : '读取模型失败 · 重试'}
        </button>}
        {models.map(model => {
          const detail = modelRowDetail(models, model)
          const on = model === active
          const adjustable = (model.reasoningEfforts?.length ?? 0) > 1 || contextWindowOptions(model).length > 0 || (codex && model.supportsFast)
          return (
            <button key={model.modelId} type="button" ref={on ? activeButton : undefined}
              aria-pressed={on} disabled={disabled} title={model.description || modelRowTitle(model)}
              className="gn-model-row flex w-full items-center gap-2 px-2.5 py-2 text-left text-[13px] leading-5 enabled:hover:bg-gn-bg-hover aria-pressed:bg-gn-bg-highlight"
              onClick={() => {
                if (!on) void menu.switchModel(model.modelId)
                if (on || !adjustable) menu.setModelOpen(false)
              }}>
              {!codexTheme && <ChevronRight size={14} aria-hidden className={on ? 'shrink-0 text-gn-cyan' : 'invisible shrink-0'} />}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">{modelRowTitle(model)}</span>
                {detail && <span className="block truncate font-mono text-[10px] leading-tight text-gn-muted" title={detail}>{detail}</span>}
              </span>
              {on && displayed && <span key={displayed.value} className={showSlider && !codexTheme
                ? 'sr-only'
                : 'gn-effort-label max-w-[40%] truncate font-medium text-gn-fg2 first-letter:uppercase'}>
                {formatEffortLabel(displayed)}
              </span>}
              {codexTheme && on && <Check size={16} className="shrink-0" aria-hidden />}
            </button>
          )
        })}
      </div>
      {active && (showControls || windows.length > 0) && (
        /* 优先滚动模型列表。极矮窗口给列表留一行（36px）和边框，再让控件滚动。 */
        <div className="gn-model-controls shrink-0 border-t border-gn-prompt-border/60"
          style={codexTheme ? undefined : { maxHeight: pos.maxH - 40 }}>
          {showControls && (
            <div className="gn-effort-controls flex items-center justify-center gap-2">
              {!codexTheme && slider && (
                <div className="flex w-full items-center">
                  <span>思考强度</span>
                  {slider}
                  <span aria-hidden className="gn-effort-label max-w-[36%] truncate text-gn-cyan">
                    {formatEffortLabel(displayed ?? selected)}
                  </span>
                </div>
              )}
              {fast && <button type="button" aria-label="Fast" title="Fast · 加速响应，增加用量"
                className="gn-effort-toggle"
                aria-pressed={!!active.fast} disabled={disabled}
                onClick={() => void menu.switchModel(active.modelId, current?.value, { fast: !active.fast })}>
                <Zap size={codexTheme ? 16 : 13} />{!codexTheme && 'Fast'}
              </button>}
              {codexTheme && slider}
              {showPersistent && <button type="button" aria-label="Persistent" title="Persistent"
                className="gn-effort-toggle"
                aria-pressed={displayed === persistent} disabled={disabled}
                onClick={() => changeEffort(current === persistent ? normal.value : persistent.value)}>
                <InfinityIcon size={codexTheme ? 19 : 15} />{!codexTheme && 'Persistent'}
              </button>}
            </div>
          )}
          {windows.length > 0 && <div className="gn-model-windows flex flex-wrap items-center justify-center gap-1 py-1" role="group" aria-label="上下文窗口">
            {!codexTheme && <span className="mr-auto">上下文窗口</span>}
            {windows.map(size => (
              <button key={size} type="button" disabled={disabled} aria-pressed={activeContextWindow(active) === size}
                onClick={() => void menu.switchModel(active.modelId, current?.value, { contextWindow: size })}
                title={size.toLocaleString() + ' tokens'}
                className="border border-gn-prompt-border px-2 py-1 text-[11px] text-gn-muted aria-pressed:border-gn-cyan aria-pressed:text-gn-cyan">
                {formatContextWindow(size)}
              </button>
            ))}
          </div>}
        </div>
      )}
    </div>
  )
}
