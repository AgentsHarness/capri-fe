import { transport } from './client'
import { SESSION_PATH } from './types/session.generated'

export const runtimeBinaries = [
  { id: 'codex', name: 'Codex', automatic: false },
  { id: 'dsh', name: 'DSH', automatic: false },
  { id: 'grok', name: 'Grok Build', automatic: true },
  { id: 'pi', name: 'Pi', automatic: true },
] as const

export type RuntimeID = typeof runtimeBinaries[number]['id']
export const binaryKeys = runtimeBinaries.map(runtime => `${runtime.id}_bin` as const)
export type RuntimeConfig = Partial<Record<typeof binaryKeys[number] | 'default_runtime', string>>

export async function detectBinary(target: RuntimeID, options?: { configured: boolean }): Promise<string> {
  const response = await transport.apiFetch(SESSION_PATH.DetectRuntime, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target, configured: options?.configured }),
  })
  const data = await response.json()
  if (!response.ok || !data.ok || typeof data.path !== 'string' || !data.path) {
    throw new Error(data.error || '找不到运行时可执行文件')
  }
  return data.path
}
