import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import * as api from '../../api/client'
import { LocalTransport } from '../../api/localTransport'
import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { usePane } from '../../hooks/usePane'
import { chatFor } from '../../store/chat/store'
import { usePins } from '../../store/historyPins'
import { runtimeInfo } from '../../test/runtime'
import { SplitWorkspace } from './SplitWorkspace'

function Conversation({ onSwitchPane }: { onSwitchPane?: () => void }) {
  const { useChatStore } = usePane()
  const response = useChatStore(state => state.liveStream?.text)
  return (
    <>
      <output>{response}</output>
      <textarea onChange={event => useChatStore.setState({ composerDraftLen: event.target.value.length })} />
      {onSwitchPane && <button onClick={onSwitchPane}>从菜单切换</button>}
      <button onClick={() => useChatStore.setState({ sessionId: 'second', sessionTitle: '搜索防抖' })}>打开搜索防抖</button>
    </>
  )
}

function openPicker(name = '切换实例') {
  const dialog = document.querySelector('dialog')!
  dialog.showModal = () => { dialog.open = true }
  dialog.close = () => { dialog.open = false }
  fireEvent.click(screen.getByRole('button', { name }))
  return within(screen.getByRole('dialog'))
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  usePins.setState(usePins.getInitialState())
  const { useChatStore } = chatFor()
  useChatStore.setState(useChatStore.getInitialState(), true)
})

it('移动端切换保留四个实例的输入和实时连接，关闭一个只释放该实例', () => {
  vi.useFakeTimers()
  const connections = vi.spyOn(LocalTransport.prototype, 'connect').mockImplementation(() => {})
  const disconnect = vi.spyOn(LocalTransport.prototype, 'disconnect')
  const load = vi.spyOn(LocalTransport.prototype, 'loadSession')
  const resume = vi.spyOn(LocalTransport.prototype, 'sessionResume')
  const history = vi.spyOn(LocalTransport.prototype, 'loadSessionHistory')
  const client = new LocalTransport()
  vi.spyOn(api, 'createPaneTransport').mockReturnValueOnce(client)
  const { useChatStore } = chatFor()
  useChatStore.setState({ sessionId: 'main', sessionTitle: '登录重试' })
  usePins.setState({ fePrefs: { ...usePins.getState().fePrefs, mobilePaneSwitcher: true } })
  const { unmount } = render(<SplitWorkspace onLogout={vi.fn()}>{() => <Conversation />}</SplitWorkspace>)
  const first = screen.getByRole('textbox')
  fireEvent.change(first, { target: { value: '第一屏的草稿' } })
  fireEvent.click(openPicker().getByRole('button', { name: '添加实例' }))
  fireEvent.click(screen.getByRole('button', { name: '打开搜索防抖' }))
  const second = screen.getByRole('textbox')
  fireEvent.change(second, { target: { value: '第二屏的草稿' } })
  for (let count = 3; count <= 4; count++) {
    fireEvent.click(openPicker().getByRole('button', { name: '添加实例' }))
  }
  const full = openPicker()
  expect(full.queryByRole('button', { name: '添加实例' })).toBeNull()
  fireEvent.click(full.getByRole('button', { name: /登录重试/ }))
  expect(screen.getByRole('textbox')).toBe(first)
  expect(first).toHaveValue('第一屏的草稿')
  act(() => {
    client.emitLocal({ type: 'chunk', sessionId: 'second', text: '后台测试通过', streamStartMs: 123 })
    vi.advanceTimersToNextFrame()
  })
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  fireEvent.click(openPicker().getByRole('button', { name: /^2.*搜索防抖/ }))
  expect(screen.getByRole('textbox')).toBe(second)
  expect(second).toHaveValue('第二屏的草稿')
  expect(screen.getByRole('status')).toHaveTextContent('后台测试通过')
  expect(load).not.toHaveBeenCalled()
  expect(resume).not.toHaveBeenCalled()
  expect(history).not.toHaveBeenCalled()
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const close = openPicker().getByRole('button', { name: /关闭实例 2/ })
  fireEvent.click(close)
  expect(second).toHaveValue('第二屏的草稿')
  expect(disconnect).not.toHaveBeenCalled()
  fireEvent.click(close)
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(second).not.toBeInTheDocument()
  expect(first).toBeInTheDocument()
  expect(disconnect.mock.contexts).toEqual([client])
  expect(connections).toHaveBeenCalledTimes(3)
  unmount()
  expect(disconnect).toHaveBeenCalledTimes(3)
})

it('桌面缩窄和关闭悬浮按钮后仍可从菜单切换，回到单实例才移除菜单入口', () => {
  vi.useFakeTimers()
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => media)
  const resize = (desktop: boolean) => act(() => {
    media.matches = desktop
    media.dispatchEvent(new Event('change'))
  })
  const toggle = (enabled: boolean) => act(() => {
    usePins.setState({ fePrefs: { ...usePins.getState().fePrefs, mobilePaneSwitcher: enabled } })
  })
  const connections = vi.spyOn(LocalTransport.prototype, 'connect').mockImplementation(() => {})
  const { unmount } = render(
    <SplitWorkspace onLogout={vi.fn()}>
      {(onSplit, onSwitchPane) => <>
        {onSplit && <button onClick={onSplit}>进入分屏</button>}
        <Conversation onSwitchPane={onSwitchPane} />
      </>}
    </SplitWorkspace>,
  )
  const first = screen.getByRole('textbox')
  fireEvent.click(screen.getByRole('button', { name: '进入分屏' }))
  const second = screen.getAllByRole('textbox')[1]
  fireEvent.pointerDown(second)
  resize(false)
  expect(screen.getByRole('textbox')).toBe(second)
  expect(screen.queryByRole('button', { name: '切换实例' })).toBeNull()
  fireEvent.click(openPicker('从菜单切换').getByRole('button', { name: /^1/ }))
  expect(screen.getByRole('textbox')).toBe(first)
  toggle(true)
  fireEvent.click(openPicker().getByRole('button', { name: /^2/ }))
  toggle(false)
  expect(screen.getByRole('textbox')).toBe(second)
  expect(screen.queryByRole('button', { name: '切换实例' })).toBeNull()
  fireEvent.click(openPicker('从菜单切换').getByRole('button', { name: /关闭实例 2/ }))
  expect(screen.queryByRole('button', { name: '从菜单切换' })).toBeNull()
  expect(screen.getByRole('textbox')).toBe(first)
  expect(connections).toHaveBeenCalledOnce()
  unmount()
})

it('直连新实例首次连接就能选择按目录分组的历史，来回切换不再拉取', async () => {
  const client = new LocalTransport()
  vi.spyOn(api, 'createPaneTransport').mockReturnValueOnce(client)
  vi.spyOn(client, 'connect').mockImplementation(() => {})
  const row = { sessionId: 'existing', runtimeId: 'grok', cwd: '/app', title: '现有的会话' }
  vi.spyOn(client, 'listSessions').mockResolvedValue({ sessions: [row] })
  const recent = vi.spyOn(client, 'workspaceListRecent').mockResolvedValue({
    groups: [{ cwd: row.cwd, label: 'app', sessions: [row] }], count: 1,
  })
  function History() {
    const { useChatStore } = usePane()
    const groups = useChatStore(state => state.workspaces)
    return <output>{groups[0]?.sessions[0]?.title}</output>
  }
  usePins.setState({ fePrefs: { ...usePins.getState().fePrefs, mobilePaneSwitcher: true } })
  const { unmount } = render(<SplitWorkspace onLogout={vi.fn()}>{() => <History />}</SplitWorkspace>)
  fireEvent.click(openPicker().getByRole('button', { name: '添加实例' }))
  await act(async () => {
    client.emitLocal({
      type: 'hello', hostId: 'local', capabilityVersion: CAPABILITY_VERSION,
      ready: true, sessionId: 'other', runtimes: [runtimeInfo()],
    })
  })
  expect(screen.getByRole('status')).toHaveTextContent(row.title)
  fireEvent.click(openPicker().getByRole('button', { name: /^1/ }))
  expect(screen.getByRole('status')).toBeEmptyDOMElement()
  fireEvent.click(openPicker().getByRole('button', { name: /^2/ }))
  expect(screen.getByRole('status')).toHaveTextContent(row.title)
  expect(recent).toHaveBeenCalledOnce()
  unmount()
})
