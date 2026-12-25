import { usePane } from '../../../hooks/usePane'
import { useState } from 'react'
import type { AgentSkill } from '../../../api/types/sessions'
import { commandsFor } from '../../../commands/registry'
import { sharedFor } from '../../../commands/shared'
import { commandAccess } from '../../../store/chat/commandAccess'
import { catalog, readCatalog } from '../../../store/chat/commandCatalog'
import { currentFeature, extensionScope, feature } from '../../../store/chat/extensions'
import { Spinner } from '../../ui/Spinner'

export function SkillItem({ s, busy, onToggle }: {
  s: AgentSkill
  busy?: string
  onToggle: (skill: AgentSkill) => void
}) {
  const { paneScope, useChatStore, useUiStore } = usePane()
  const { sendPrompt } = sharedFor(paneScope)
  const { matchSlash } = commandsFor(paneScope)
  const [open, setOpen] = useState(false)
  const [showContent, setShowContent] = useState(false)
  const [args, setArgs] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const scope = useChatStore(extensionScope)
  const manage = useChatStore(state => feature(state, 'manageSkills'))
  const idle = useChatStore(state => commandAccess(state).idle)
  const prompt = useChatStore(state => commandAccess(state).prompt)
  const discovery = useChatStore(state => commandAccess(state).discovery)
  const input = useChatStore(state => feature(state, 'skillInput'))
  const invocable = input && s.enabled !== false && s.userInvocable === true &&
    (input.blocks ? !!s.id : discovery === 'session' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s.name))

  async function invoke() {
    const { getState: get, setState: set } = useChatStore
    const current = currentFeature(get, 'skillInput', scope)
    const valid = () => current() && commandAccess(get()).prompt && catalog(get(), 'skills')?.data?.includes(s)
    if (!valid() || !invocable || busy || pending) return
    if (input.blocks) {
      const blocks = input.blocks(s, args.trim())
      sendPrompt(blocks[0].text, blocks)
    } else {
      // A skill and a control can share a name. Only the active skill command may receive the arguments.
      const overlay = useUiStore.getState().overlay
      setPending(true)
      await readCatalog(get, set, 'commands')
      setPending(false)
      if (!valid() || useUiStore.getState().overlay !== overlay) return
      const name = (input.commandPrefix ?? '') + s.name
      const cmd = matchSlash('/' + name)?.cmd
      if (!cmd || cmd.source !== 'skill' || cmd.disabled || cmd.name !== name) {
        setError(catalog(get(), 'commands')?.error ?? '当前会话没有可用的同名技能命令')
        return
      }
      void cmd.run(args.trim())
    }
    useUiStore.getState().closeOverlay('extensions')
  }

  return (
    <div className="border-b border-gn-prompt-border/50 px-4 py-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="truncate font-mono text-[12.5px] text-gn-fg">{s.qualifiedName ?? s.name}</span>
            <span
              className={`shrink-0 rounded border px-1 text-[9px] leading-[14px] ${
                s.scope === 'user'
                  ? 'border-gn-cyan/60 text-gn-cyan'
                  : s.scope === 'bundled'
                    ? 'border-gn-prompt-border text-gn-muted'
                    : 'border-gn-prompt-border text-gn-gutter'
              }`}
            >
              {s.scope ?? 'unknown'}
            </span>
            {s.enabled !== undefined && (
              <span
                className={`shrink-0 rounded border px-1 text-[9px] leading-[14px] ${
                  s.enabled
                    ? 'border-gn-green/60 text-gn-green'
                    : 'border-gn-prompt-border text-gn-muted'
                }`}
              >
                {s.enabled ? 'enabled' : 'disabled'}
              </span>
            )}
          </div>
          {s.description && <p className="mt-1 break-words text-[11px] text-gn-muted">{s.description}</p>}
        </div>
        <div className="flex shrink-0 flex-col items-end sm:flex-row">
          {s.content && (
            <button type="button" aria-expanded={showContent}
              className="rounded px-2 py-1.5 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
              onClick={() => setShowContent(v => !v)}>{showContent ? '收起' : '详情'}</button>
          )}
          {invocable && (
            <button type="button" aria-expanded={open} disabled={pending || !!busy}
              className="rounded px-2 py-1.5 text-[11px] text-gn-cyan hover:bg-gn-bg-highlight disabled:opacity-50"
              onClick={() => setOpen(!open)}>{open ? '收起' : '使用'}</button>
          )}
          {manage && s.canToggle !== false && (
            <button type="button" onClick={() => onToggle(s)} disabled={!!busy || pending || (manage.idle && !idle)}
              className="shrink-0 rounded px-2 py-1.5 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-50">
              {busy === (s.id ?? s.name) ? <Spinner size={10} /> : null}
              {s.enabled === false ? '启用' : '禁用'}
            </button>
          )}
        </div>
      </div>
      {s.content && showContent && (
        <pre className="mt-2 max-h-56 overflow-y-auto whitespace-pre-wrap break-words rounded border border-gn-prompt-border/70 bg-gn-bg-dark px-2 py-1.5 font-mono text-[11px] leading-snug text-gn-fg2">
          {s.content}
        </pre>
      )}
      {invocable && open && (
        <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={event => { event.preventDefault(); void invoke() }}>
          <input className="min-w-0 flex-1 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1.5 text-[12px] text-gn-fg"
            aria-label={s.name + ' 的任务说明'} value={args} placeholder={s.argHint || '任务说明（可选）'}
            disabled={pending} onChange={event => setArgs(event.target.value)} />
          <button type="submit" disabled={!prompt || !!busy || pending}
            className="rounded bg-gn-bg-highlight px-3 py-1.5 text-[12px] text-gn-fg disabled:opacity-50">
            {pending ? <Spinner size={10} /> : '发送'}
          </button>
          {error && <span role="alert" className="w-full text-[11px] text-gn-red">{error}</span>}
        </form>
      )}
    </div>
  )
}
