import { useState } from 'react'
import { ChevronRight, FileText } from 'lucide-react'
import { ToggleTabs } from '../../settings/SettingsRows'
import { mcpTone } from '../../../../store/chat/mcpStatus'
import {
  resourceMatchesQuery, rowSource, rowStatus, serverLabel, serverResources, toolCountOf, toolMatchesQuery, type McpRow,
} from '../../../../lib/mcpPanel'

const statusColors = {
  ok: 'bg-gn-green', auth: 'bg-gn-orange', error: 'bg-gn-red', pending: 'bg-gn-yellow', unknown: 'bg-gn-gutter',
}

type McpServerCardProps = {
  row: McpRow
  query: string
  locked: boolean
  isPending: (tool?: string) => boolean
  onToggle?: (enabled: boolean) => void
  onToggleTool?: (tool: string, enabled: boolean) => void
}

export function McpServerCard({ row, query, locked, isPending, onToggle, onToggleTool }: McpServerCardProps) {
  const [collapsed, setCollapsed] = useState(false)
  const [selected, setSelected] = useState<string>()
  const status = rowStatus(row)
  const enabled = status !== 'disabled'
  const tone = mcpTone(status)
  const source = rowSource(row)
  const count = toolCountOf(row)
  const tools = row.tools ?? []
  const resources = serverResources(row)
  const toolHits = query ? tools.filter(tool => toolMatchesQuery(tool, query)) : []
  const resourceHits = query ? resources.filter(resource => resourceMatchesQuery(resource, query)) : []
  const matched = toolHits.length > 0 || resourceHits.length > 0
  const visibleTools = matched ? toolHits : tools
  const visibleResources = matched ? resourceHits : resources
  const detail = visibleTools.find(tool => tool.name === selected)
  const expandable = visibleTools.length > 0 || visibleResources.length > 0
  const expanded = expandable && (matched || !collapsed)
  const diagnostic = tone === 'error' || tone === 'auth'
  const header = (
    <>
      <span className={'size-2 shrink-0 rounded-full ' + statusColors[tone]}
        title={[status ?? 'unknown', row.reason].filter(Boolean).join(' · ')} />
      <span className="min-w-0 flex-1 break-all font-mono text-[13px] font-semibold text-gn-fg">
        {row.name}
        {row.displayName && row.displayName !== row.name && (
          <span className="ml-2 font-normal text-gn-muted">{row.displayName}</span>
        )}
      </span>
      <span className="gn-mcp-meta contents">
        <span className="shrink-0" title={status}>{serverLabel(row)}</span>
        {count != null && enabled && <span className="shrink-0">
          {count < tools.length ? '工具 ' + count + '/' + tools.length : count + ' 个工具'}
        </span>}
      </span>
      {expandable && !matched && <ChevronRight size={14} aria-hidden className={expanded ? 'rotate-90' : ''} />}
    </>
  )
  return (
    <section aria-label={row.name} className="border-b border-gn-prompt-border/60 py-2 text-[12px] text-gn-fg2 last:border-0">
      <div className="flex items-center gap-3">
        {expandable && !matched ? (
          <button type="button" aria-expanded={expanded} onClick={() => setCollapsed(!collapsed)}
            className="gn-mcp-summary flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded py-1 text-left hover:bg-gn-bg-hover">
            {header}
          </button>
        ) : <div className="gn-mcp-summary flex min-h-9 min-w-0 flex-1 items-center gap-2 py-1">{header}</div>}
        {onToggle && <ToggleTabs title={'服务器 ' + row.name} on={enabled} busy={isPending()}
          disabled={locked} onClick={() => onToggle(!enabled)} />}
      </div>
      {source && <p className="mb-1 truncate text-[11px] text-gn-muted" title={source}>{source}</p>}
      {diagnostic && (row.reason || row.detail) && (
        <p role="status" className={'whitespace-pre-wrap break-all py-1 ' + (tone === 'error' ? 'text-gn-red' : 'text-gn-orange')}>
          {[row.reason, row.detail].filter(Boolean).join(' · ')}
        </p>
      )}
      {row.toolsError && <p className="break-all py-1 text-gn-warning">{row.toolsError}</p>}
      {row.resourceError && <p className="break-all py-1 text-gn-warning">{row.resourceError}</p>}
      {expanded && <>
        {visibleTools.length > 0 && <ul className="gn-mcp-tools flex flex-wrap gap-1.5 py-1.5">
          {visibleTools.map(tool => {
            const disabled = tool.enabled === false || !enabled
            const label = <>{tool.name}{disabled && <span className="ml-1.5 text-gn-muted">已禁用</span>}</>
            return (
              <li key={tool.name} className="min-w-0 max-w-full break-all font-mono text-[12px] text-gn-fg2">
                {tool.inputSchema || tool.description || tool.displayName || (enabled && onToggleTool) ? (
                  <button type="button" aria-expanded={detail === tool} onClick={() => setSelected(detail === tool ? undefined : tool.name)}
                    className="rounded border border-gn-prompt-border/70 bg-gn-bg-dark/40 px-2 py-1.5 text-left hover:bg-gn-bg-hover aria-expanded:border-gn-prompt-border-active aria-expanded:bg-gn-bg-highlight">
                    {label}<ChevronRight size={12} aria-hidden className={detail === tool ? 'ml-1 inline rotate-90' : 'ml-1 inline'} />
                  </button>
                ) : <span className="block rounded border border-transparent bg-gn-bg-dark/60 px-2 py-1.5">{label}</span>}
              </li>
            )
          })}
        </ul>}
        {detail && <div className="gn-mcp-detail mb-1 space-y-1.5 break-words rounded bg-gn-bg-dark/50 p-3 text-gn-fg2">
          <div className="flex min-h-8 items-center justify-between gap-2">
            <strong className="break-all">{detail.displayName || detail.name}</strong>
            {enabled && onToggleTool && <ToggleTabs title={'工具 ' + detail.name} on={detail.enabled !== false}
              busy={isPending(detail.name)} disabled={locked} onClick={() => onToggleTool(detail.name, detail.enabled === false)} />}
          </div>
          {detail.description && <p className="whitespace-pre-wrap">{detail.description}</p>}
          {detail.inputSchema && <details>
            <summary className="cursor-pointer text-gn-muted">参数定义</summary>
            <pre className="mt-2 whitespace-pre-wrap break-all">{JSON.stringify(detail.inputSchema, null, 2)}</pre>
          </details>}
        </div>}
        {visibleResources.length > 0 && <details key={query} open={resourceHits.length > 0} className="py-1.5">
          <summary className="cursor-pointer"><FileText size={13} className="mr-1 inline" />资源 ({visibleResources.length})</summary>
          {visibleResources.map(resource => (
            <div key={resource.uri ?? resource.uriTemplate} className="mt-2 break-all pl-4">
              <span className="text-gn-fg2">{resource.name}</span>{resource.uriTemplate && ' · 模板'}
              <div className="font-mono">{resource.uri ?? resource.uriTemplate}</div>
              {resource.description && <p>{resource.description}</p>}
            </div>
          ))}
        </details>}
      </>}
    </section>
  )
}
