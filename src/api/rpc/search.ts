import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'
import { assertRpcOk, readRpcJson, requireRpcObject } from './core'

type WorkspaceSearch = {
  matches: { path: string; matchedIndices?: number[]; score?: number }[]
  total: number
  truncated?: boolean
}

/** 搜索：workspace 内容全文检索与 @ 文件模糊选择器。 */
export const searchRpc = {
  async workspaceContent(this: TransportCore, opts: { cwd: string; sessionId?: string; query: string; limit: number }, signal: AbortSignal) {
    const path = SESSION_PATH.WorkspaceContent
    const response = await this.fetch(this.url(path), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts), signal,
    })
    const raw = await readRpcJson(response)
    assertRpcOk(response, raw, '无法检索文件正文')
    const result = requireRpcObject(requireRpcObject(raw, path, response.status).result, path, response.status)
    if (!Array.isArray(result.files)) throw new Error('正文搜索结果格式错误')
    return result
  },

  async workspaceSearch(
    this: TransportCore,
    opts: { cwd: string; sessionId?: string; query: string; limit?: number },
    signal?: AbortSignal,
  ): Promise<WorkspaceSearch> {
    const path = SESSION_PATH.WorkspaceSearch
    const response = await this.fetch(this.url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
      signal,
    })
    const raw = await readRpcJson(response)
    assertRpcOk(response, raw, '无法搜索工作区')
    const data = requireRpcObject(raw, path, response.status).result as WorkspaceSearch | undefined
    if (!Array.isArray(data?.matches)) throw new Error('工作区搜索结果格式错误')
    return data
  },
}
