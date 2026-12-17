import { act, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { transport } from '../../../api/client'
import type { HostPerformance } from '../../../api/rpc/hosts'
import { HostPerformancePanel } from './HostPerformancePanel'

const host = { hostId: 'studio', hostName: 'Studio', online: true }
const sample: HostPerformance = {
  hostId: host.hostId, logicalCpus: 4, cpuPercent: 27, memoryUsed: 256, memoryTotal: 1024,
  capri: { name: 'Capri Host', pid: 42, cpuPercent: 0.5, rss: 128 }, agents: [],
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('慢请求不重叠；后台暂停，恢复时忽略过期响应，卸载取消在途请求', async () => {
  vi.useFakeTimers()
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  const defer = () => {
    let resolve!: (value: HostPerformance) => void
    const promise = new Promise<HostPerformance>((done) => { resolve = done })
    return { promise, resolve }
  }
  const first = defer()
  const pending = defer()
  const load = vi.spyOn(transport, 'hostPerformance')
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(sample)
    .mockReturnValue(pending.promise)
  const view = render(<HostPerformancePanel host={host} onClose={() => {}} />)
  await act(() => vi.advanceTimersByTimeAsync(12_000))
  expect(load).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(true)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(load.mock.calls[0][1]?.aborted).toBe(true)
  await act(() => vi.advanceTimersByTimeAsync(12_000))
  expect(load).toHaveBeenCalledTimes(1)
  hidden.mockReturnValue(false)
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(screen.getByText('27.0%')).toBeInTheDocument()
  await act(async () => { first.resolve({ ...sample, cpuPercent: 98 }) })
  expect(screen.getByText('27.0%')).toBeInTheDocument()
  await act(() => vi.advanceTimersByTimeAsync(4_000))
  expect(load).toHaveBeenCalledTimes(3)
  view.unmount()
  expect(load.mock.calls[2][1]?.aborted).toBe(true)
  pending.resolve(sample)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(load).toHaveBeenCalledTimes(3)
})

it('进程列表的 Agent 名字始终显示，不只显示图标', async () => {
  vi.spyOn(transport, 'hostPerformance').mockResolvedValue({
    ...sample,
    agents: [{ name: 'Grok Build', pid: 43, cpuPercent: 1.2, rss: 512 }],
  })
  render(<HostPerformancePanel host={host} onClose={() => {}} />)
  const name = await screen.findByText('Grok Build')
  expect(screen.getByText('Capri Host').closest('th')?.querySelector('svg')).toBeInTheDocument()
  expect(name).toBeInTheDocument()
  expect(name).not.toHaveClass('sr-only')
})
