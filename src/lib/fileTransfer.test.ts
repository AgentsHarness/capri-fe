// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { withTransferProgress } from './fileTransfer'

describe('文件接收进度', () => {
  it('以实际字节数报告百分比，并保留跨块 UTF-8 数据', async () => {
    const bytes = new TextEncoder().encode('测试')
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(bytes.slice(0, 2))
        controller.enqueue(bytes.slice(2))
        controller.close()
      },
    })
    const response = new Response(stream, { headers: { 'Content-Length': String(bytes.length) } })
    const report = vi.fn()
    expect(await withTransferProgress(response, report).text()).toBe('测试')
    expect(report.mock.calls).toEqual([[{ received: 2, percent: 33 }], [{ received: 6, percent: 100 }]])
  })

  it('缺失可比较的长度时不报告百分比', async () => {
    const report = vi.fn()
    const compressed = { 'Content-Length': '10', 'Content-Encoding': 'gzip' }
    for (const headers of [undefined, compressed]) {
      const response = new Response('test', { headers })
      expect(await withTransferProgress(response, report).text()).toBe('test')
    }
    expect(report).toHaveBeenCalledTimes(2)
    expect(report.mock.calls.every(([progress]) => progress.received === 4 && progress.percent === undefined)).toBe(true)
  })
})
