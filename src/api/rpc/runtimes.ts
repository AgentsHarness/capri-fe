import { SESSION_PATH, type Capability } from '../types/session.generated'
import type {
  BranchRequest, BranchResult, Command, CommandsRequest, CompactRequest, ModelCatalog,
  RewindRequest as WireRewindRequest, RewindResult, RuntimeInfo as WireRuntimeInfo, RuntimeModelsRequest,
} from '../types/session.payloads.generated'
import type { TransportCore } from '../transport'
import { newIdempotencyKey } from '../idempotency'
import { postResult, assertRpcOk, readRpcJson, requireRpcObject } from './core'

// Discovery may still be waiting for the Host handshake, and newer drivers
// can advertise additional capabilities alongside the generated keys.
export type RuntimeInfo = Omit<WireRuntimeInfo, 'capabilities' | 'capabilityVersion' | 'runningSessions'> &
  Partial<Pick<WireRuntimeInfo, 'capabilityVersion' | 'runningSessions'>> & {
    capabilities: Partial<Record<Capability, boolean>> & Record<string, boolean | undefined>
  }

// A preview can arrive before the driver has an active model or effort.
export type RuntimeModels = Pick<ModelCatalog, 'availableModels'> & Partial<ModelCatalog>
export type RuntimeCommand = Command

function token(value: unknown): value is string {
  return typeof value === 'string' && !!value && !/[\s/\\\p{Cc}]/u.test(value)
}

// Legacy ACP announcements include private provider metadata. Copy only the
// public fields, using the same token rules as the Host for both transports.
export function publicCommands(rows: unknown[]): RuntimeCommand[] {
  const out: RuntimeCommand[] = []
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue
    const row = raw as Record<string, unknown>
    const name = typeof row.name === 'string' ? row.name.trim() : ''
    if (!token(name)) continue
    const invocation = row.invocation ?? `/${name}`
    if (typeof invocation !== 'string' || !invocation.startsWith('/') || !token(invocation.slice(1))) continue
    const meta = row._meta as Record<string, unknown> | undefined
    const qualified = row.qualifiedName ?? meta?.qualifiedName
    const scope = row.scope ?? meta?.scope
    const input = row.input as { hint?: unknown } | string | undefined
    const hint = row.argHint ?? (typeof input === 'string' ? input : input?.hint)
    const skill = meta?.bareName || meta?.qualifiedName || (meta?.scope && meta?.path)
    out.push({
      name, invocation,
      source: token(row.source) ? row.source : skill ? 'skill' : 'runtime',
      id: token(row.id) ? row.id : undefined,
      aliases: Array.isArray(row.aliases) ? row.aliases.filter(token) : undefined,
      qualifiedName: token(qualified) ? qualified : undefined,
      scope: token(scope) ? scope : undefined,
      enabled: typeof row.enabled === 'boolean' ? row.enabled : undefined,
      description: typeof row.description === 'string' ? row.description : undefined,
      argHint: typeof hint === 'string' ? hint.trim() : undefined,
    })
  }
  return out
}
export type { BranchMessage, BranchNode, BranchResult } from '../types/session.payloads.generated'
export type HistoryTarget = Required<Pick<BranchRequest, 'runtimeId' | 'cwd'>>
export type RewindRequest = WireRewindRequest & HistoryTarget

export const runtimesRpc = {
  async runtimeCommands(this: TransportCore, sessionId: string, runtimeId?: string, cwd?: string): Promise<RuntimeCommand[]> {
    const commands = await postResult(this, SESSION_PATH.Commands, { sessionId, runtimeId, cwd } satisfies CommandsRequest)
    if (!Array.isArray(commands)) throw new Error('命令列表格式错误')
    return publicCommands(commands)
  },

  async compactSession(this: TransportCore, sessionId: string, customInstructions?: string) {
    const result = await postResult(this, SESSION_PATH.Compact, { sessionId, customInstructions } satisfies CompactRequest,
      { timeoutMs: 0, idempotencyKey: newIdempotencyKey() })
    if (result === undefined) throw new Error('未收到压缩结果，请检查会话状态')
    return result
  },

  async sessionBranch(this: TransportCore, sessionId: string, action: BranchRequest['action'], entryId?: string, target?: HistoryTarget, key?: string): Promise<BranchResult> {
    if ((action === 'fork') !== (entryId != null) || entryId?.trim() === '') throw new Error('分叉点无效')
    const body: BranchRequest = { sessionId, action, entryId, ...target }
    const result = await postResult(this, SESSION_PATH.Branch, body, {
      idempotencyKey: action === 'clone' || action === 'fork' ? key ?? newIdempotencyKey() : undefined,
    })
    if (!result || typeof result !== 'object') throw new Error('会话分支格式错误')
    const data = result as BranchResult
    if (action === 'list' || action === 'tree') {
      const rows = action === 'list' ? data.messages : data.tree
      if (!Array.isArray(rows) || rows.some(row => typeof row?.entryId !== 'string' || !row.entryId.trim() || typeof row.text !== 'string') ||
        new Set(rows.map(row => row.entryId)).size !== rows.length) throw new Error('历史标识无效')
      if (action === 'tree' && data.tree?.some(row => typeof row.role !== 'string' || typeof row.forkable !== 'boolean' ||
        typeof row.leaf !== 'boolean' || !Number.isSafeInteger(row.depth) || row.depth < 0 ||
        row.label != null && typeof row.label !== 'string')) throw new Error('分支树节点格式错误')
    } else if (typeof data.sessionId !== 'string' || !data.sessionId.trim() || sessionId === data.sessionId ||
      (target && (data.runtimeId !== target.runtimeId || data.cwd !== target.cwd))) {
      throw new Error('派生结果与源会话不匹配，请核对名册')
    }
    return data
  },

  async sessionRewind(this: TransportCore, req: RewindRequest, key?: string): Promise<RewindResult> {
    const result = await postResult(this, SESSION_PATH.Rewind, req, {
      idempotencyKey: req.action === 'execute' ? key ?? newIdempotencyKey() : undefined,
    }) as RewindResult & { success?: boolean; error?: unknown }
    if (!result || result.success === false || result.error) throw new Error('原生回退未获确认')
    if (req.action === 'list') {
      const points = result.points
      if (!Array.isArray(points) || points.some(p => !p?.entryId || typeof p.entryId !== 'string' ||
        typeof p.hasFileChanges !== 'boolean' || !Number.isSafeInteger(p.index) || p.index < 0) ||
        new Set(points.map(p => p.index)).size !== points.length || new Set(points.map(p => p.entryId)).size !== points.length) throw new Error('回退点格式错误')
    } else if (result.mode !== req.mode || !Number.isSafeInteger(result.targetPromptIndex) || (result.targetPromptIndex ?? -1) < 0) {
      throw new Error('回退结果与所选模式不一致')
    } else if (req.action === 'preview' && (!result.previewId || !(result.cleanFiles?.length || result.conflicts?.length) ||
      result.cleanFiles?.some(path => typeof path !== 'string' || !path) || result.conflicts?.some(c => !c?.path || !c.conflictType))) {
      throw new Error('无法核实受影响的文件')
    }
    return result
  },

  async runtimeModels(this: TransportCore, runtimeId: string, sessionId?: string): Promise<RuntimeModels> {
    const response = await this.fetch(this.url(SESSION_PATH.RuntimeModels), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runtimeId, sessionId } satisfies RuntimeModelsRequest),
    })
    const raw = await readRpcJson(response)
    assertRpcOk(response, raw, '无法加载模型')
    const data = requireRpcObject(raw, SESSION_PATH.RuntimeModels, response.status)
    const models = data.models as RuntimeModels | undefined
    if (!Array.isArray(models?.availableModels)) throw new Error('模型列表格式错误')
    return models
  },
}
