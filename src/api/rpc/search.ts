import { SESSION_PATH } from '../types/session.generated'
import { withTransferProgress, type TransferProgress } from '../../lib/fileTransfer'
import { chunkSize, FileChanged, transferFile } from '../../lib/rangeTransfer'
import { workspaceFileKey, type WorkspaceFileInfo, type WorkspaceFileRequest } from '../../lib/fileTransfer'
import type { TransportCore } from '../transport'
import { assertRpcOk, readRpcJson, requireRpcObject } from './core'

type WorkspaceSearch = {
  matches: { path: string; matchedIndices?: number[]; score?: number }[]
  total: number
  truncated?: boolean
}

/** 工作区只读操作，使用直连和 Hub 共享的鉴权与路由。 */
export const searchRpc = {
  async workspaceFileInfo(
    this: TransportCore,
    opts: { cwd: string; sessionId: string; path: string; offset: number },
    signal: AbortSignal,
  ): Promise<WorkspaceFileInfo> {
    const path = SESSION_PATH.WorkspaceFile
    const response = await this.fetch(this.url(path), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
      body: JSON.stringify({ ...opts, inspect: true }),
    })
    const raw = await readRpcJson(response)
    assertRpcOk(response, raw, '无法读取路径')
    const info = requireRpcObject(raw, path, response.status).result as WorkspaceFileInfo | undefined
    if (!info || typeof info.path !== 'string' || typeof info.directory !== 'boolean' || !Number.isSafeInteger(info.total) ||
      (info.entries != null && (!Array.isArray(info.entries) || info.entries.some(entry => typeof entry?.name !== 'string' || typeof entry.directory !== 'boolean')))) {
      throw new Error('目录响应格式错误')
    }
    return info
  },

  async workspaceFile(
    this: TransportCore,
    opts: WorkspaceFileRequest,
    signal: AbortSignal,
    report?: (progress: TransferProgress) => void,
  ) {
    const path = SESSION_PATH.WorkspaceFile
    const url = this.url(path)
    const { cwd, sessionId, path: filePath, imageOnly } = opts
    return transferFile(workspaceFileKey(opts), signal, async (offset, version, update) => {
      const response = await this.fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ cwd, sessionId, path: filePath, imageOnly, offset, chunkSize, version }),
      })
      if (response.status === 409) throw new FileChanged()
      const raw = await readRpcJson(withTransferProgress(response, value => {
        // JSON includes base64 overhead. Only report decoded bytes to the UI.
        update({ received: Math.floor(value.received * 3 / 4) })
      }))
      assertRpcOk(response, raw, '无法读取工作区文件')
      const result = requireRpcObject(requireRpcObject(raw, path, response.status).result, path, response.status)
      const { mimeType, data } = result
      if (typeof mimeType !== 'string' || typeof data !== 'string') throw new Error('文件响应格式错误')
      if (imageOnly && !/^image\/(png|jpeg|webp|gif|bmp|svg\+xml)$/.test(mimeType)) throw new Error('图片格式错误')
      const bytes = atob(data)
      const buffer = new Uint8Array(bytes.length)
      for (let i = 0; i < bytes.length; i++) buffer[i] = bytes.charCodeAt(i)
      const blob = new Blob([buffer], { type: mimeType })
      // Pre-range Hosts return a single complete payload.
      if (result.size === undefined && !offset) return { offset: 0, size: blob.size, version: '', blob }
      if (typeof result.size !== 'number' || typeof result.offset !== 'number' || typeof result.version !== 'string') {
        throw new Error('文件分段格式错误')
      }
      return { size: result.size, offset: result.offset, version: result.version, blob }
    }, report)
  },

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
