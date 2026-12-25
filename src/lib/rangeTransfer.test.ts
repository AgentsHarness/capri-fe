// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadWebFile, FileChanged, resumePoint, transferFile } from './rangeTransfer'

const first = { offset: 0, size: 5, version: 'v1', blob: new Blob(['abc']) }
const last = { ...first, offset: 3, blob: new Blob(['de']) }
const signal = new AbortController().signal

afterEach(() => vi.unstubAllGlobals())

describe('文件断点续传', () => {
  it('只持久化完整分段，重新发起时带上偏移和版本，完成后清理断点', async () => {
    const key = 'interrupted'
    const read = vi.fn().mockResolvedValueOnce(first).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(last)
    await expect(transferFile(key, signal, read)).rejects.toThrow('offline')
    expect(await resumePoint(key)).toEqual({ received: 3, total: 5, percent: 60 })
    const result = await transferFile(key, signal, read)
    expect(await result.text()).toBe('abcde')
    expect(read.mock.calls.map(args => args.slice(0, 2))).toEqual([[0, ''], [3, 'v1'], [3, 'v1']])
    expect(await resumePoint(key)).toBeUndefined()
  })

  it('IndexedDB 不可用时，大文件中断后从最后一个完整分段继续', async () => {
    vi.stubGlobal('indexedDB', undefined)
    const key = 'large-interrupted'
    const chunk = new Blob([new Uint8Array(2 * 1024 * 1024)])
    const size = 36 * chunk.size
    const interruptedAt = size - chunk.size
    const read = async (offset: number) => {
      if (offset === interruptedAt) throw new Error('offline')
      return { offset, size, version: 'v1', blob: chunk }
    }
    await expect(transferFile(key, signal, read)).rejects.toThrow('offline')
    expect((await resumePoint(key))?.received).toBe(interruptedAt)
    const result = await transferFile(key, signal, async (offset, version) => {
      expect(offset).toBe(interruptedAt)
      expect(version).toBe('v1')
      return { offset, size, version, blob: chunk }
    })
    expect(result.size).toBe(size)
    expect(await resumePoint(key)).toBeUndefined()
  })

  it('暂停时丢弃在途分段，恢复时源文件变更则丢弃旧断点', async () => {
    const controller = new AbortController()
    const key = 'paused'
    await expect(transferFile(key, controller.signal, async offset => {
      if (!offset) return first
      controller.abort()
      return last
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect((await resumePoint(key))?.received).toBe(3)
    await expect(transferFile(key, signal, async () => ({ ...last, version: 'v2' }))).rejects.toBeInstanceOf(FileChanged)
    expect(await resumePoint(key)).toBeUndefined()
  })

  it('不接受偏移错位或零长度的中间分段，允许空文件', async () => {
    await expect(transferFile('offset', signal, async () => last)).rejects.toBeInstanceOf(FileChanged)
    const empty = { ...first, blob: new Blob() }
    await expect(transferFile('bad', signal, async () => empty)).rejects.toThrow('文件分段不完整')
    expect((await transferFile('empty', signal, async () => ({ ...empty, size: 0 }))).size).toBe(0)
  })

  it('外站支持分段时检查验证器，忽略 Range 时使用完整响应', async () => {
    const url = new URL('https://example.org/file')
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response('abc', { status: 206, headers: { 'Content-Range': 'bytes 0-2/5', ETag: '"one"' } }))
      .mockResolvedValueOnce(new Response('de', { status: 206, headers: { 'Content-Range': 'bytes 3-4/5', ETag: '"two"' } }))
      .mockResolvedValueOnce(new Response('whole'))
    vi.stubGlobal('fetch', fetch)
    await expect(downloadWebFile(url, signal, vi.fn())).rejects.toBeInstanceOf(FileChanged)
    expect(fetch.mock.calls[1][1].headers.get('Range')).toMatch(/^bytes=3-/)
    expect(await (await downloadWebFile(url, signal, vi.fn())).text()).toBe('whole')
  })
})
