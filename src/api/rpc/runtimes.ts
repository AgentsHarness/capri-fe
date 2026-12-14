import type { TransportCore } from '../transport'
import { newIdempotencyKey } from '../idempotency'
import { postResult, assertRpcOk, readRpcJson, requireRpcObject } from './core'

export type RuntimeInfo = {
  id: string
  name: string
  available: boolean
  runningSessions?: number
  capabilityVersion?: number
  capabilities: Record<string, boolean>
}

export type RuntimeModels = {
  supportsImages?: boolean
  currentModelId?: string
  reasoningEffort?: string
  availableModels: {
    modelId: string
    name: string
    available?: boolean
    description?: string
    agentType?: string
    supportsImages?: boolean
    defaultEffort?: string
    effortOptions?: { id?: string; value: string; label?: string; default?: boolean }[]
    contextWindows?: number[]
    contextWindowSelection?: number
    contextWindow?: number
    supportsReasoning?: boolean
    reasoningEfforts?: string[]
  }[]
}

export type RuntimeCommand = import('../types/tools').AgentCommand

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
export type BranchMessage = { entryId: string; text: string }
export type BranchNode = BranchMessage & { role: string; label?: string; depth: number; leaf: boolean; forkable: boolean }
export type BranchResult = { sessionId?: string; text?: string; messages?: BranchMessage[]; tree?: BranchNode[]; leafId?: string }

export const runtimesRpc = {
  async runtimeCommands(this: TransportCore, sessionId: string, runtimeId?: string, cwd?: string): Promise<RuntimeCommand[]> {
    const commands = await postResult(this, '/api/session/commands', { sessionId, runtimeId, cwd })
    if (!Array.isArray(commands)) throw new Error('命令列表格式错误')
    return publicCommands(commands)
  },

  async compactSession(this: TransportCore, sessionId: string, customInstructions?: string, legacy = false) {
    // Choose once, before sending. An unknown outcome must keep its URI and key.
    const result = await postResult(this, legacy ? '/api/compact' : '/api/session/compact',
      legacy ? { sessionId, note: customInstructions } : { sessionId, customInstructions },
      { timeoutMs: 0, idempotencyKey: newIdempotencyKey() })
    if (result === undefined) throw new Error('未收到压缩结果，请检查会话状态')
    return result
  },

  async sessionBranch(this: TransportCore, sessionId: string, action: 'clone' | 'fork' | 'list' | 'tree', entryId?: string): Promise<BranchResult> {
    const result = await postResult(this, '/api/session/branch', { sessionId, action, entryId }, {
      idempotencyKey: action === 'clone' || action === 'fork' ? newIdempotencyKey() : undefined,
    })
    if (!result || typeof result !== 'object') throw new Error('会话分支格式错误')
    return result as BranchResult
  },

  async runtimeModels(this: TransportCore, runtimeId: string, sessionId?: string): Promise<RuntimeModels> {
    const response = await this.fetch(this.url('/api/runtime-models'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runtimeId, sessionId }),
    })
    const raw = await readRpcJson(response)
    assertRpcOk(response, raw, '无法加载模型')
    const data = requireRpcObject(raw, '/api/runtime-models', response.status)
    const models = data.models as RuntimeModels | undefined
    if (!Array.isArray(models?.availableModels)) throw new Error('模型列表格式错误')
    return models
  },
}
