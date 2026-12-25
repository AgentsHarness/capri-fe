import { transport } from './client'
import { SESSION_PATH } from './types/session.generated'

export const runtimeBinaries = [
  { id: 'agy', name: 'Antigravity CLI' },
  { id: 'codex', name: 'Codex' },
  { id: 'dsh', name: 'DSH' },
  { id: 'grok', name: 'Grok Build' },
  { id: 'opencode', name: 'OpenCode' },
  { id: 'pi', name: 'Pi' },
] as const

export type RuntimeID = typeof runtimeBinaries[number]['id']
export const binaryKeys = runtimeBinaries.map(runtime => `${runtime.id}_bin` as const)
export type RuntimeConfig = Partial<Record<typeof binaryKeys[number] | 'default_runtime', string>>

export async function detectBinary(target: RuntimeID, options?: { configured: boolean }, client = transport): Promise<string> {
  const response = await client.apiFetch(SESSION_PATH.DetectRuntime, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, configured: options?.configured }),
  })
  const data = await response.json()
  if (!response.ok || !data.ok || typeof data.path !== 'string' || !data.path) {
    throw new Error(data.error || '找不到运行时可执行文件')
  }
  return data.path
}
