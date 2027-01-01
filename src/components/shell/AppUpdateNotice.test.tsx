import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AppUpdateNotice } from './AppUpdateNotice'

function page(script: string, style = 'base') {
  return new Response(`
    <script type="module" src="/assets/index-${script}.js"></script>
    <link rel="stylesheet" href="/assets/index-${style}.css">
    <div id="root"></div>
  `, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
}

const request = vi.fn<typeof fetch>()
const refresh = () => screen.queryByRole('button', { name: '刷新页面' })
const advance = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('fetch', request)
  request.mockReset()
  document.body.innerHTML = `
    <script type="module" src="/assets/index-current.js"></script>
    <link rel="stylesheet" href="/assets/index-base.css">
    <div id="root"></div>
  `
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  document.body.replaceChildren()
})

it('入口变更后持续提示，关闭后仅在发现另一构建时再次出现，回滚后收起', async () => {
  request.mockResolvedValueOnce(page('current'))
    .mockResolvedValueOnce(page('next'))
    .mockResolvedValueOnce(page('next'))
    .mockResolvedValueOnce(page('next', 'updated'))
    .mockResolvedValueOnce(page('current'))
  render(<AppUpdateNotice />)
  await advance()
  expect(refresh()).toBeNull()
  await advance(300_000)
  expect(refresh()).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '关闭更新提示' }))
  await advance(300_000)
  expect(refresh()).toBeNull()
  fireEvent(window, new Event('vite:preloadError'))
  await advance()
  expect(refresh()).toBeVisible()
  await advance(300_000)
  expect(refresh()).toBeNull()
})

it('后台暂停探测，回到前台合并并发请求，忽略断网和网关错误页', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
  let resolve!: (response: Response) => void
  request.mockReturnValueOnce(new Promise<Response>(done => { resolve = done }))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page('next'))
  const view = render(<AppUpdateNotice />)
  await advance(600_000)
  expect(request).not.toHaveBeenCalled()
  visibility.mockReturnValue('visible')
  fireEvent(document, new Event('visibilitychange'))
  fireEvent(window, new Event('online'))
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith('/', expect.objectContaining({ cache: 'no-store' }))
  resolve(new Response('<html>Gateway</html>', { headers: { 'Content-Type': 'text/html' } }))
  await advance(300_000)
  expect(refresh()).toBeNull()
  fireEvent(window, new Event('online'))
  await advance()
  expect(refresh()).toBeVisible()
  view.unmount()
  fireEvent(window, new Event('online'))
  await advance(300_000)
  expect(request).toHaveBeenCalledTimes(3)
})
