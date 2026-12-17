import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useChatStore } from '../../store/chat'
import { useToastStore } from '../../store/toast'
import { transport } from '../../api/client'
import { Markdown } from './Markdown'

const initial = useChatStore.getState()
const file = new Blob(['summary'], { type: 'text/plain' })

function click(text: string) {
  fireEvent.click(screen.getByText(text))
}

describe('助手回复中的文件', () => {
  beforeEach(() => {
    useChatStore.setState({
      hostId: 'h1', selectedHostId: 'h1', runtimeHost: 'h1', sessionId: 's1', cwd: '/project',
      workspace: { version: 1, filePreview: true, dirs: true, pathSearch: true, contentSearch: true,
        mkdir: false, gitRead: false, gitWrite: false, gitSync: false, worktree: false },
    })
    vi.stubGlobal('IntersectionObserver', undefined)
    HTMLDialogElement.prototype.showModal = function () { this.open = true }
    HTMLDialogElement.prototype.close = function () { this.open = false }
    vi.spyOn(transport, 'workspaceFile').mockResolvedValue(file)
  })
  afterEach(() => {
    cleanup()
    useChatStore.setState(initial, true)
    useToastStore.setState({ toasts: [] })
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('收口后从当前会话加载图片，保留远程图片和放大功能', async () => {
    const props = { workspaceFiles: true, source: '![本机](/project/out/a.png) ![远程](https://example.org/a.png)' }
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image')
    vi.mocked(transport.workspaceFile).mockResolvedValue(new Blob(['x'], { type: 'image/png' }))
    const view = render(<Markdown {...props} streaming />)
    expect(transport.workspaceFile).not.toHaveBeenCalled()
    view.rerender(<Markdown {...props} />)
    const image = await screen.findByAltText('本机')
    expect(image.getAttribute('src')).toBe('blob:image')
    expect(screen.getByAltText('远程').getAttribute('src')).toBe('https://example.org/a.png')
    expect(transport.workspaceFile).toHaveBeenCalledExactlyOnceWith({ hostId: 'h1', sessionId: 's1', cwd: '/project', path: 'out/a.png', imageOnly: true }, expect.any(AbortSignal))
    fireEvent.click(image)
    expect(screen.getByLabelText('下载图片').getAttribute('download')).toBe('a.png')
  })

  it('点击和取消均不取文件，确认预览后可直接下载同一份内容', async () => {
    render(<Markdown workspaceFiles source="[报告](file:///project/报告%201.txt:23)" />)
    click('报告')
    expect(screen.getByText('可预览和下载')).toBeTruthy()
    click('取消')
    click('报告')
    expect(transport.workspaceFile).not.toHaveBeenCalled()
    click('当前页预览')
    expect(screen.getByText('加载中…')).toBeTruthy()
    await screen.findByText('summary')
    expect(screen.getByRole('status').textContent).toContain('已加载')
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    click('单独下载')
    expect(save).toHaveBeenCalledOnce()
    expect(screen.getByRole('status').textContent).toContain('已发起下载')
    expect(transport.workspaceFile).toHaveBeenCalledExactlyOnceWith({ hostId: 'h1', sessionId: 's1', cwd: '/project', path: '报告 1.txt' }, expect.any(AbortSignal), expect.any(Function))
  })

  it('下载独立显示进度和错误，重试成功后提示浏览器已接手', async () => {
    vi.mocked(transport.workspaceFile).mockImplementationOnce(async (_, _signal, report) => {
      report?.({ received: 46080, percent: 45 })
      throw new Error('offline')
    })
    render(<Markdown workspaceFiles source="[归档](backup.zip)" />)
    click('归档')
    expect(screen.queryByText('当前页预览')).toBeNull()
    expect(transport.workspaceFile).not.toHaveBeenCalled()
    click('单独下载')
    expect(screen.getByText('下载中…')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('已接收 45 KiB · 45%')
    expect((await screen.findByRole('alert')).textContent).toContain('下载失败')
    const save = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    await act(async () => click('单独下载'))
    expect(save).toHaveBeenCalledOnce()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useToastStore.getState().toasts.at(-1)?.text).toBe('已发起下载 · backup.zip')
  })

  it('不读取越界文件和访客文件，过滤危险协议', () => {
    render(<Markdown workspaceFiles source="[越界](/project2/x) [脚本](javascript:alert) ![图片](../x.png)" />)
    click('越界')
    expect(screen.queryByText('单独下载')).toBeNull()
    expect(screen.getByText('脚本').closest('a')).toBeNull()
    click('取消')
    act(() => useChatStore.setState({
      guestIdentity: { role: 'guest', guest: { id: 'guest', label: '', expiresAt: 0 }, sessions: [] },
    }))
    render(<Markdown workspaceFiles source="[文件](out.txt) ![访客](in.png)" />)
    click('文件')
    expect(screen.queryByText('当前页预览')).toBeNull()
    expect(transport.workspaceFile).not.toHaveBeenCalled()
  })

  it('切换会话时取消正在下载的请求', () => {
    vi.mocked(transport.workspaceFile).mockReturnValue(new Promise(() => {}))
    render(<Markdown workspaceFiles source="[附件](file.bin)" />)
    click('附件')
    click('单独下载')
    const signal = vi.mocked(transport.workspaceFile).mock.calls[0][1]
    act(() => useChatStore.setState({ sessionId: 's2' }))
    expect(signal.aborted).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('外部网页只在确认后嵌入，不经过 Host', () => {
    render(<Markdown workspaceFiles source="[站点](https://example.org/a)" />)
    click('站点')
    expect(document.querySelector('iframe')).toBeNull()
    click('当前页预览')
    expect(document.querySelector('iframe')?.src).toBe('https://example.org/a')
    expect(transport.workspaceFile).not.toHaveBeenCalled()
  })

  it('带超链接的图片也先确认目标地址', () => {
    render(<Markdown workspaceFiles source="[![封面](https://example.org/a.png)](report.pdf)" />)
    fireEvent.click(screen.getByAltText('封面'))
    expect(screen.getByRole('dialog').textContent).toContain('/project/report.pdf')
    expect(transport.workspaceFile).not.toHaveBeenCalled()
  })
})
