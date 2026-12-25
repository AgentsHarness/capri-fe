import type { McpServerInfo } from '../store/chat/typesPublic'
import type { McpResourceInfo, McpToolInfo } from '../api/transport'
import { mcpTone } from '../store/chat/mcpStatus'

/** Merged display row: event stream + agent-list supplement. */
export type McpRow = McpServerInfo

export function rowStatus(row: McpRow): string | undefined {
  if (row.enabled === false) return 'disabled'
  if (row.status) return row.status
  if (row.setupRequired) return 'setup_required'
  if (row.authRequired) return 'needs_auth'
  return undefined
}

export function isMcpConnected(row: McpRow): boolean {
  return mcpTone(rowStatus(row)) === 'ok'
}

export function serverGroup(row: McpRow) {
  const status = rowStatus(row)
  if (status === 'disabled') return 'disabled'
  const tone = mcpTone(status)
  if (tone === 'error' || tone === 'auth' || row.authRequired || row.setupRequired ||
      status === 'setup_required' || status === 'setuprequired' || row.toolsError || row.resourceError) return 'attention'
  return tone === 'ok' ? 'ready' : 'other'
}

export function serverLabel(row: McpRow): string {
  const status = rowStatus(row)
  if (status === 'disabled') return '已禁用'
  if (status === 'configured') return '已配置'
  if (status === 'setup_required' || status === 'setuprequired') return '需要配置'
  if (!status) return '状态未知'
  const labels = { ok: '已连接', error: '连接异常', pending: '连接中', auth: '需要认证', unknown: '未连接' }
  return labels[mcpTone(status)]
}

export function rowSource(row: McpRow): string | undefined {
  return row.sourceLabel ?? row.source
}

export function toolCountOf(row: McpRow): number | undefined {
  if (rowStatus(row) === 'disabled') return 0
  if (row.tools?.length) return row.tools.filter(tool => tool.enabled !== false).length
  return row.toolCount ?? row.tools?.length
}

export function toolMatchesQuery(tool: McpToolInfo, query: string): boolean {
  return [tool.name, tool.displayName, tool.description].some(value => value?.toLowerCase().includes(query))
}

export function resourceMatchesQuery(resource: McpResourceInfo, query: string): boolean {
  return [resource.name, resource.uri, resource.uriTemplate, resource.description]
    .some(value => value?.toLowerCase().includes(query))
}

export function serverResources(row: McpRow) {
  return [...(row.resources ?? []), ...(row.resourceTemplates ?? [])]
}

export function rowMatchesQuery(row: McpRow, query: string): boolean {
  return [row.name, row.displayName, rowSource(row)]
    .some(value => value?.toLowerCase().includes(query)) ||
    !!row.tools?.some(tool => toolMatchesQuery(tool, query)) ||
    serverResources(row).some(resource => resourceMatchesQuery(resource, query))
}
