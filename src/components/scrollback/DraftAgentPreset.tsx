import { usePane } from '../../hooks/usePane'
import { useRef, useState } from 'react'
import { Check, ChevronDown, Layers } from 'lucide-react'
import type { AgentPresetOption } from '../../api/types/session.payloads.generated'
import { draftMode, selectAgentPreset } from '../../store/chat/runtimeModes'
import { workspaceScope } from '../../store/chat/workspace'
import { useRuntimeModes } from '../composer/useRuntimeModes'
import { ChipDropdown } from '../ui/ChipDropdown'

const builtins: Record<string, { name: string; description: string }> = {
  standard: { name: '标准模式', description: '搜索、编辑文件和运行命令' },
  chat: { name: '聊天模式', description: '日常问答、联网搜索和阅读链接' },
  ptc: { name: 'PTC 模式', description: '通过代码批量调用工具、处理结果' },
  minimal: { name: '极简模式', description: '使用持久终端和图片读取工具' },
  cordis: { name: '创造模式', description: '为 DSH 编写插件、定制工具和提示词' },
}

function presetName(row: AgentPresetOption) {
  return row.name || builtins[row.id]?.name || row.id
}

export function DraftAgentPreset({ disabled }: { disabled: boolean }) {
  const { useChatStore } = usePane()
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const scope = useChatStore(workspaceScope)
  const draft = useChatStore(draftMode)
  const { state, reason, error, retry } = useRuntimeModes(open)
  const presets = state?.agentPresets
  const selected = draft?.agentPreset ?? presets?.find(row => row.id === state?.agentPreset)
  const choose = (row: AgentPresetOption) => {
    useChatStore.setState(current => selectAgentPreset(current, scope, row))
    setOpen(false)
    anchor.current?.focus()
  }
  return (
    <div className="max-w-full text-left" onKeyDown={event => {
      if (event.key === 'Escape') { setOpen(false); anchor.current?.focus() }
    }}>
      <button
        ref={anchor}
        type="button"
        aria-label={selected ? '对话模式，' + presetName(selected) : '选择对话模式'}
        aria-haspopup="menu"
        aria-expanded={open && !disabled}
        disabled={disabled}
        onClick={() => setOpen(value => !value)}
        className="inline-flex max-w-full items-center gap-2 rounded-full border border-gn-prompt-border px-3 py-1.5 text-[13px] text-gn-fg2 hover:bg-gn-bg-highlight disabled:opacity-60"
      >
        <Layers size={14} aria-hidden className="shrink-0" />
        <span className="truncate">{selected ? presetName(selected) : '选择对话模式'}</span>
        <ChevronDown size={13} aria-hidden className="shrink-0" />
      </button>
      <ChipDropdown open={open && !disabled} anchorRef={anchor} onClose={() => setOpen(false)} widthClass="w-80">
        {error || (state && !presets?.length) ? (
          <div role="alert" className="px-3 py-2 text-xs text-gn-muted">
            {error || '没有可用的对话模式'}
            <button type="button" className="ml-2 text-gn-cyan" onClick={retry}>重试</button>
          </div>
        ) : !presets ? (
          <div role="status" className="px-3 py-2 text-xs text-gn-muted">正在读取对话模式…</div>
        ) : (
          <div role="menu" aria-label="DSH 对话模式">
            {presets.map(row => {
              const description = row.description || builtins[row.id]?.description
              const active = row.id === selected?.id
              return (
                <button key={row.id} type="button" role="menuitemradio" aria-checked={active}
                  disabled={!!reason} onClick={() => choose(row)}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-gn-bg-highlight aria-checked:bg-gn-bg-highlight/60 disabled:opacity-60">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] text-gn-fg">{presetName(row)}</span>
                    {description && <span className="block text-xs text-gn-muted">{description}</span>}
                    {draft?.patch?.plan && !row.supportsPlan && <span className="block text-xs text-gn-orange">选择后会关闭 Plan</span>}
                  </span>
                  {active && <Check size={15} aria-hidden className="shrink-0 text-gn-cyan" />}
                </button>
              )
            })}
          </div>
        )}
      </ChipDropdown>
    </div>
  )
}
