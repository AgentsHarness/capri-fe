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

export type RuntimeCommand = { name: string; description?: string; source?: string }
export type BranchMessage = { entryId: string; text: string }
export type BranchNode = BranchMessage & { role: string; label?: string; depth: number; leaf: boolean; forkable: boolean }
export type BranchResult = { sessionId?: string; text?: string; messages?: BranchMessage[]; tree?: BranchNode[]; leafId?: string }

export const runtimesRpc = {
  async runtimeCommands(this: TransportCore, sessionId: string): Promise<RuntimeCommand[]> {
    const commands = await postResult(this, '/api/session/commands', { sessionId })
    if (!Array.isArray(commands)) throw new Error('命令列表格式错误')
    return commands.filter((c) => c && typeof c.name === 'string' && c.name.trim() && (c.description == null || typeof c.description === 'string'))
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
