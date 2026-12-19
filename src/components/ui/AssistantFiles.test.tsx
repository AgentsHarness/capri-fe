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

  it('直连只在回复收口后加载视频，兼容 Host 返回的二进制文件，离开时释放地址', async () => {
    vi.spyOn(transport, 'getConnectionMode').mockReturnValue('hub')
    vi.spyOn(transport, 'isLocalDirect').mockReturnValue(true)
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:video')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.mocked(transport.workspaceFile).mockResolvedValue(new Blob(['mp4'], { type: 'application/octet-stream' }))
    const props = { workspaceFiles: true, source: '[演示](file:///project/out/demo%201.MP4)' }
    const view = render(<Markdown {...props} streaming />)
    expect(transport.workspaceFile).not.toHaveBeenCalled()
    view.rerender(<Markdown {...props} />)
    const video = await screen.findByLabelText('demo 1.MP4')
    expect(video).toHaveAttribute('src', 'blob:video')
    expect(video).toHaveAttribute('controls')
    expect(create.mock.calls[0][0]).toMatchObject({ type: 'video/mp4', size: 3 })
    expect(transport.workspaceFile).toHaveBeenCalledExactlyOnceWith({ hostId: 'h1', sessionId: 's1', cwd: '/project', path: 'out/demo 1.MP4' }, expect.any(AbortSignal), expect.any(Function))
    view.unmount()
    expect(revoke).toHaveBeenCalledWith('blob:video')
  })

  it('中继逐个确认，切换会话取消读取且同名视频需要重新确认', () => {
    vi.spyOn(transport, 'getConnectionMode').mockReturnValue('hub')
    vi.spyOn(transport, 'isLocalDirect').mockReturnValue(false)
    vi.mocked(transport.workspaceFile).mockImplementation((_request, signal) => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))
    const { container } = render(<Markdown workspaceFiles source="![本地](a.webm) [远程](https://example.org/b.mp4?token=test)" />)
    const buttons = () => screen.getAllByRole('button', { name: /点击加载视频/ })
    expect(buttons()).toHaveLength(2)
    expect(container.querySelector('video')).toBeNull()
    expect(transport.workspaceFile).not.toHaveBeenCalled()
    fireEvent.click(buttons()[1])
    expect(container.querySelector('video')).toHaveAttribute('src', 'https://example.org/b.mp4?token=test')
    expect(transport.workspaceFile).not.toHaveBeenCalled()
    fireEvent.click(buttons()[0])
    expect(transport.workspaceFile).toHaveBeenCalledOnce()
    const signal = vi.mocked(transport.workspaceFile).mock.calls[0][1]
    act(() => useChatStore.setState({ sessionId: 's2' }))
    expect(signal.aborted).toBe(true)
    expect(buttons()).toHaveLength(2)
    expect(container.querySelector('video')).toBeNull()
    expect(transport.workspaceFile).toHaveBeenCalledOnce()
  })

  it('视频读取失败可原位重试，失去工作区访问权限后撤下播放器', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:retry')
    vi.mocked(transport.workspaceFile).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Blob(['webm'], { type: 'video/webm' }))
    render(<Markdown workspaceFiles source="![演示](clip.webm)" />)
    fireEvent.click(await screen.findByRole('button', { name: /点击重试/ }))
    expect(await screen.findByLabelText('clip.webm')).toHaveAttribute('src', 'blob:retry')
    act(() => useChatStore.setState({ workspace: undefined }))
    expect(document.querySelector('video')).toBeNull()
    expect(transport.workspaceFile).toHaveBeenCalledTimes(2)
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

  it('过滤危险协议，访客无法浏览目录或读取文件', () => {
    const inspect = vi.spyOn(transport, 'workspaceFileInfo')
    render(<Markdown workspaceFiles source="[脚本](javascript:alert)" />)
    expect(screen.getByText('脚本').closest('a')).toBeNull()
    act(() => useChatStore.setState({
      workspace: { ...useChatStore.getState().workspace!, fileBrowse: true },
      guestIdentity: { role: 'guest', guest: { id: 'guest', label: '', expiresAt: 0 }, sessions: [] },
    }))
    render(<Markdown workspaceFiles source="[文件](/tmp) ![访客](../in.png) [视频](../demo.mp4)" />)
    click('文件')
    expect(screen.queryByText('当前页预览')).toBeNull()
    expect(inspect).not.toHaveBeenCalled()
    expect(transport.workspaceFile).not.toHaveBeenCalled()
  })

  it('临时图片和文件链接沿用当前会话，弹窗展示实际路径', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image')
    vi.mocked(transport.workspaceFile).mockResolvedValue(new Blob(['image'], { type: 'image/png' }))
    const path = '/tmp/capri-subscribers.GQn1va/mobile-final.png'
    const request = { hostId: 'h1', sessionId: 's1', cwd: '/project', path }
    render(<Markdown workspaceFiles source={`![缩略图](${path}) [移动端效果](${path})`} />)
    await screen.findByAltText('缩略图')
    click('移动端效果')
    expect(screen.getByText(path)).toBeTruthy()
    expect(transport.workspaceFile).toHaveBeenCalledExactlyOnceWith({ ...request, imageOnly: true }, expect.any(AbortSignal))
    click('当前页预览')
    await screen.findByAltText('mobile-final.png')
    expect(transport.workspaceFile).toHaveBeenLastCalledWith(request, expect.any(AbortSignal), expect.any(Function))
  })

  it('图片语法指向目录时可以继续浏览', async () => {
    useChatStore.setState({ workspace: { ...useChatStore.getState().workspace!, fileBrowse: true } })
    vi.mocked(transport.workspaceFile).mockRejectedValue(Object.assign(new Error('unsupported'), { httpStatus: 422 }))
    vi.spyOn(transport, 'workspaceFileInfo').mockResolvedValue({ path: '/tmp/output', directory: true, total: 0 })
    render(<Markdown workspaceFiles source="![输出](/tmp/output)" />)
    fireEvent.click(await screen.findByRole('link', { name: /输出/ }))
    await screen.findByText('空目录')
    expect(screen.queryByText('单独下载')).toBeNull()
  })

  it('目录翻页后打开特殊文件名，预览后能逐级返回', async () => {
    useChatStore.setState({ workspace: { ...useChatStore.getState().workspace!, fileBrowse: true } })
    const child = '图 #1%?.txt'
    const path = '/other/.hidden/' + child
    vi.spyOn(transport, 'workspaceFileInfo').mockImplementation(async request => {
      if (request.path === '../other') {
        return { path: '/other', directory: true, total: 1, entries: [{ name: '.hidden', directory: true }] }
      }
      if (request.path === '/other/.hidden') {
        return { path: request.path, directory: true, total: 2, pageSize: 1,
          entries: [{ name: request.offset ? child : 'a', directory: false }] }
      }
      return { path: request.path, directory: false, total: 0 }
    })
    render(<Markdown workspaceFiles source="[目录链接](../other)" />)
    click('目录链接')
    fireEvent.click(await screen.findByText('.hidden'))
    fireEvent.click(await screen.findByText('下一页'))
    fireEvent.click(await screen.findByText(child))
    expect(transport.workspaceFile).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByText('当前页预览'))
    await screen.findByText('summary')
    expect(transport.workspaceFile).toHaveBeenCalledExactlyOnceWith({ hostId: 'h1', sessionId: 's1', cwd: '/project', path }, expect.any(AbortSignal), expect.any(Function))
    fireEvent.click(screen.getByLabelText('返回上级目录'))
    await screen.findByText(child)
    fireEvent.click(screen.getByLabelText('返回上级目录'))
    await screen.findByText('.hidden')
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

  it('外部网页可直接跳转，也可确认后在当前页预览', () => {
    render(<Markdown workspaceFiles source="[站点](https://example.org/a)" />)
    click('站点')
    const jump = screen.getByRole('link', { name: '新标签页打开' })
    expect(jump).toHaveAttribute('href', 'https://example.org/a')
    expect(jump).toHaveAttribute('target', '_blank')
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
