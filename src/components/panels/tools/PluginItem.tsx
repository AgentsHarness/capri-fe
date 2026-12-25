import { usePane } from '../../../hooks/usePane'
import type { ExtensionPlugin } from '../../../api/types/extensions'
import { commandAccess } from '../../../store/chat/commandAccess'
import { feature } from '../../../store/chat/extensions'
import { Spinner } from '../../ui/Spinner'

export function PluginItem({
  p,
  busy,
  onToggle,
}: {
  p: ExtensionPlugin
  busy?: string
  onToggle: (p: ExtensionPlugin) => void
}) {
  const { useChatStore } = usePane()
  const manage = useChatStore(s => feature(s, 'managePlugins'))
  const idle = useChatStore(s => commandAccess(s).idle)
  const isOff = p.enabled === false
  return (
    <div className="gn-plugin-row flex items-center gap-2.5 border-b border-gn-prompt-border/50 px-4 py-2">
      <div className="min-w-0 flex-1">
        <div className="gn-plugin-summary flex items-baseline gap-2">
          <span className="truncate font-mono text-[12.5px] text-gn-fg">{p.name}</span>
          {p.enabled !== undefined && (
            <span
              className={`gn-plugin-status shrink-0 rounded border px-1 text-[9px] leading-[14px] ${
                p.enabled
                  ? 'border-gn-green/60 text-gn-green'
                  : 'border-gn-prompt-border text-gn-muted'
              }`}
            >
              {p.enabled ? 'enabled' : 'disabled'}
            </span>
          )}
        </div>
        {p.description && <p className="mt-1 break-all text-[11px] text-gn-muted">{p.description}</p>}
        {(p.status || p.version) && (
          <p className="mt-0.5 text-[11px] text-gn-gutter">{[p.version, p.status].filter(Boolean).join(' · ')}</p>
        )}
        {p.source && !p.status && !p.version ? (
          <div className="mt-0.5 truncate font-mono text-[11px] text-gn-gutter" title={p.source}>
            {p.source}
          </div>
        ) : null}
      </div>
      {manage && p.enabled !== undefined && (
        <button
          type="button"
          onClick={() => onToggle(p)}
          disabled={!!busy || (manage.idle && !idle)}
          className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-50"
        >
          {busy === p.name ? <Spinner size={10} /> : null}
          {isOff ? '启用' : '停用'}
        </button>
      )}
    </div>
  )
}
