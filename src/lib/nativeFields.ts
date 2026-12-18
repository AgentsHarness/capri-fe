import { isJsonObject } from '../api/rpc/core'
import { safeHttpUrl } from './mcpElicit'

export function nativeOutcome(value: unknown) {
  if (!isJsonObject(value)) return
  if (value.status === 'conflicts' && Array.isArray(value.conflicts)) return { error: true, text: '合并冲突' }
  if (typeof value.submitted === 'boolean' || typeof value.success === 'boolean') {
    if (value.outcome === 'local_only') return { error: true, text: '反馈仅保存在本机' }
    if (value.outcome === 'outcome_unknown') return { error: true, text: '请先核实反馈是否已提交' }
    if (value.submitted === true || value.success === true) {
      if (value.outcome === 'submitted_cleanup_failed') return { error: true, text: '反馈已提交，草稿清理失败' }
      if (value.traceUploaded === false) return { error: true, text: '反馈已提交，追踪未上传' }
      if (value.traceUploaded === true) return { error: false, text: '反馈和追踪已提交' }
      if (value.outcome === 'submitted') return { error: false, text: '反馈已提交' }
    }
  }
  const decision = value.status === 'settled' && isJsonObject(value.decision) ? value.decision : undefined
  if (value.isError === true || value.is_error === true || value.success === false || value.ok === false ||
    value.submitted === false || decision?.phase === 'failed') return { error: true, text: '执行失败' }
  if (value.application === 'restart-required' || (isJsonObject(decision?.data) && decision.data.application === 'restart-required')) {
    return { error: false, text: '重启 Agent 后生效' }
  }
}

// Remember only identifiers in the latest result while the operation panel
// is open. A suggestion always requires an explicit selection by the user.
export type FieldSuggestions = Map<string, string[]>

type SessionChoice = { id: string; cwd: string; title?: string }

export function sessionChoices(result: unknown, offset: number) {
  const page = result as { items?: SessionChoice[]; offset?: number; total?: number }
  if (page?.offset !== offset || typeof page.total !== 'number' || !Number.isSafeInteger(page.total) || page.total < 0 ||
    !Array.isArray(page.items) || !page.items.every(row => typeof row?.id === 'string' && row.id &&
      typeof row.cwd === 'string' && (row.title == null || typeof row.title === 'string'))) {
    throw new Error('无法读取 DSH 会话列表')
  }
  return { items: page.items, total: page.total }
}

export function fieldSuggestions(result: unknown): FieldSuggestions {
  const fields = new Map<string, Set<string>>()
  const aliases: Record<string, string> = {
    nextCursor: 'cursor', updatedAt: 'expectedUpdatedAt', sessionId: 'destination', version: 'ifVersion',
    modelId: 'model', ns: 'namespace', serverName: 'server', sourceUrlOrPath: 'source', pluginRelativePath: 'path',
    prompt_index: 'promptIndex',
  }
  let remaining = 400
  function visit(value: unknown, depth: number) {
    if (!value || typeof value !== 'object' || depth > 4 || remaining <= 0) return
    if (Array.isArray(value)) {
      for (const row of value.slice(0, 100)) visit(row, depth + 1)
      return
    }
    for (const [key, item] of Object.entries(value)) {
      if (--remaining < 0) return
      if (key !== 'environmentId' && /env|auth|header|secret|token|key|credential|password|content|cookie|args|argv|login|challenge/i.test(key)) continue
      if (item && typeof item === 'object') {
        visit(item, depth + 1)
        continue
      }
      if (!Object.hasOwn(aliases, key) && !/^(id|name|path|version|revision|cursor|provider|model|server|url|spec|ref|branch|sha|namespace|promptIndex|[a-zA-Z]+Id)$/.test(key)) continue
      if (typeof item !== 'string' && typeof item !== 'number') continue
      const text = String(item)
      if (!text || text.length > 512 || /[\r\n]/.test(text)) continue
      if (key === 'url' || /:\/\//.test(text)) {
        if (!safeHttpUrl(text) || /[?#]/.test(text) || 'loginId' in value || 'code' in value || 'authorizationUrl' in value) continue
      }
      const alias = key === 'id' ? identifierField(value) : aliases[key]
      for (const name of [key, alias]) {
        if (!name) continue
        const values = fields.get(name) ?? new Set<string>()
        if (values.size < 50) values.add(text)
        fields.set(name, values)
      }
    }
  }
  visit(result, 0)
  return new Map(Array.from(fields, ([name, values]) => [name, [...values]]))
}

function identifierField(row: object) {
  if ('lineInfo' in row && 'path' in row) return 'hunkId'
  if ('revision' in row && 'title' in row) return 'draftId'
  if ('cwd' in row && 'live' in row) return 'destination'
  if ('roots' in row && 'name' in row) return 'projectId'
  if ('appearance' in row && 'name' in row) return 'sectionId'
  if ('itemsView' in row && 'items' in row) return 'turnId'
  if ('clientUserMessageId' in row && 'input' in row) return 'queuedSubmissionId'
}
