import { useUiStore } from '../../../store/ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import { useChatStore } from '../../../store/chat'
import { useThemeStore } from '../../../store/theme'
import type { ScrollEntry } from '../../../api/types'
import type { EntryChrome } from '../chrome'
import { AssistantEntry } from './AssistantEntry'
import { transport } from '../../../api/client'
import { connectedRuntime } from '../../../test/runtime'
import { MessageFilesProvider } from '../MessageFiles'

/** 最小 chrome：AssistantEntry 只消费 shell.selected / openViewer /
 *  liveText / inMini；其余字段给安全默认值。 */
function makeChrome(
  e: ScrollEntry,
  selected = true,
  hovered = false,
): EntryChrome {
  return {
    shell: {
      e,
      selected,
      hovered,
      onHover: () => {},
      onSelect: () => {},
      pendingFreeze: false,
      now: 0,
      dense: false,
      denseNext: false,
      densePrev: false,
      inGroup: false,
    },
    bullet: { color: '#000' },
    caret: null,
    bulletGlyph: undefined,
    rowBtn: '',
    openViewer: vi.fn(),
    toggleTool: () => {},
    toggleThought: () => {},
    toggleUser: () => {},
    toggleBtw: () => {},
    cancelSubagent: () => {},
    killTask: () => {},
    liveText: undefined,
    thoughtText: undefined,
    bodyRef: { current: null },
    inMini: false,
  } as EntryChrome
}

const entry = (o: Partial<ScrollEntry> & { id: string; kind: ScrollEntry['kind'] }): ScrollEntry =>
  o as ScrollEntry

/** AssistantEntry 的 e 只收 assistant 变体；测试数组混排 user/tool 行。 */
const asAssistant = (e: ScrollEntry) => e as Extract<ScrollEntry, { kind: 'assistant' }>

it('回复收口时保留已经渲染的代码和打开的链接弹窗', async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const reply = asAssistant({
    id: 'live', kind: 'assistant', text: '~~~\nhello\n~~~\n\n[文档](https://example.org/docs)',
  })
  const live = { ...reply, streaming: true }
  const view = render(<AssistantEntry e={live} chrome={makeChrome(live)} />)
  const code = screen.getByText('hello')
  fireEvent.click(screen.getByRole('link', { name: '文档' }))
  const dialog = await screen.findByRole('dialog')

  view.rerender(<AssistantEntry e={reply} chrome={makeChrome(reply)} />)
  expect(dialog).toBeInTheDocument()
  expect(screen.getByText('hello')).toBe(code)
})

it.each([true, false])('助手视频附件按连接方式加载，中继 %s', async relay => {
  const previous = useChatStore.getState()
  const reply = asAssistant({ id: 'reply', kind: 'assistant', text: '视频已生成' })
  useChatStore.setState({
    ...connectedRuntime('dsh', { 'dsh.documents': true }), conn: 'ready', sessionId: 'session',
    cwd: '/ws', entries: [reply], sessions: [{ sessionId: 'session', runtimeId: 'dsh', cwd: '/ws' }],
  })
  vi.spyOn(transport, 'getConnectionMode').mockReturnValue(relay ? 'hub' : 'local')
  vi.spyOn(transport, 'isLocalDirect').mockReturnValue(false)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:attachment')
  const read = vi.fn(() => ({ media: [{ name: 'clip.mp4', mime: 'application/octet-stream', base64: 'AQI=' }] }))
  vi.spyOn(transport.providers.dsh, 'native').mockImplementation(async (item, _target, params) => {
    if (item.action === 'delivered') return []
    if (params.attachmentId === 'clip') return read()
    return [{ attachmentId: 'clip', name: 'clip.mp4', role: 'assistant', text: reply.text }]
  })
  const view = render(<MessageFilesProvider><AssistantEntry e={reply} chrome={makeChrome(reply)} /></MessageFilesProvider>)
  try {
    if (relay) {
      const button = await screen.findByRole('button', { name: /点击加载视频/ })
      expect(read).not.toHaveBeenCalled()
      fireEvent.click(button)
    }
    expect(await screen.findByLabelText('clip.mp4')).toHaveAttribute('src', 'blob:attachment')
    expect(read).toHaveBeenCalledOnce()
  } finally {
    view.unmount()
    vi.restoreAllMocks()
    useChatStore.setState(previous, true)
  }
})

describe('AssistantEntry — 消息级 Fork', () => {
  beforeEach(() => {
    useChatStore.setState({ hostId: 'h', runtimeHost: 'h', conn: 'ready', sessionId: 'opaque', cwd: '/ws', sessions: [{ sessionId: 'opaque', cwd: '/ws', runtimeId: 'test' }], runtimes: [{ id: 'test', name: 'test', available: true, capabilities: { fork: true, forkIncludesTurn: true } }], forkSession: vi.fn().mockResolvedValue(undefined) })
  })

  it('重复提问及 shell 行只按原生标识分叉', () => {
    const entries: ScrollEntry[] = [
      entry({ id: 'u0', kind: 'user', text: 'first' }),
      entry({ id: 'a0', kind: 'assistant', text: 'reply 1' }),
      // shell `!` 直执行行不经 agent、不开新轮 → 不计数。
      entry({ id: 's0', kind: 'user', text: 'ls', isShell: true }),
      entry({ id: 'u1', kind: 'user', text: 'first' }),
      entry({ id: 'a1', kind: 'assistant', text: 'reply 2', branchEntryId: 'native-2' }),
    ]
    const forkSession = useChatStore.getState().forkSession as ReturnType<typeof vi.fn>
    useChatStore.setState({ entries, historyTurnIdx: 3 })

    const a1 = entries[4]
    render(<AssistantEntry e={asAssistant(a1)} chrome={makeChrome(a1)} />)
    fireEvent.click(screen.getByRole('button', { name: /分叉/ }))
    expect(forkSession).toHaveBeenCalledWith({ entryId: 'native-2' })
  })

  it('Codex 中间回复仅选中时显示操作，最后一条回复结束后默认可操作', async () => {
    const e = asAssistant({ id: 'a1', kind: 'assistant', text: 'reply', branchEntryId: 'turn-id' })
    const chrome = makeChrome(e, false)
    useThemeStore.setState({ preference: 'codex' })
    const { rerender, unmount } = render(<AssistantEntry e={e} chrome={makeChrome(e, false, true)} />)
    try {
      expect(screen.queryByRole('button', { name: '复制' })).toBeNull()
      rerender(<AssistantEntry e={e} chrome={makeChrome(e, true)} />)
      expect(screen.getByRole('button', { name: '复制' })).toBeEnabled()
      rerender(<AssistantEntry e={e} chrome={{ ...chrome, liveText: '...' }} showActionsByDefault />)
      expect(screen.queryByRole('button', { name: '更多操作' })).toBeNull()
      rerender(<AssistantEntry e={e} chrome={chrome} showActionsByDefault />)
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
      fireEvent.click(await screen.findByRole('button', { name: /查看/ }))
      expect(chrome.openViewer).toHaveBeenCalledWith(e.id)
      expect(screen.queryByRole('button', { name: /分叉/ })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
      fireEvent.click(await screen.findByRole('button', { name: /分叉/ }))
      expect(useChatStore.getState().forkSession).toHaveBeenCalledWith({ entryId: 'turn-id' })
    } finally {
      unmount()
      useThemeStore.setState({ preference: 'groknight' })
    }
  })

  it('缺失定位标识 → 打开分叉点列表', () => {
    const entries: ScrollEntry[] = [
      entry({ id: 'u0', kind: 'user', text: 'first' }),
      entry({ id: 'a0', kind: 'assistant', text: 'reply 1' }),
    ]
    const forkSession = useChatStore.getState().forkSession as ReturnType<typeof vi.fn>
    useChatStore.setState({ entries, historyTurnIdx: 7 })

    render(<AssistantEntry e={asAssistant(entries[1])} chrome={makeChrome(entries[1])} />)
    fireEvent.click(screen.getByRole('button', { name: /分叉/ }))
    expect(forkSession).not.toHaveBeenCalled()
    expect(useUiStore.getState().overlay).toMatchObject({ kind: 'branches', tab: 'list', sessionId: 'opaque' })
  })

  it('未选中行不显示操作行（悬停也不出「查看」）', () => {
    const e = entry({ id: 'a0', kind: 'assistant', text: 'reply' })
    render(<AssistantEntry e={asAssistant(e)} chrome={makeChrome(e, false)} />)
    expect(screen.queryByRole('button', { name: /分叉/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /查看/ })).not.toBeInTheDocument()
  })

  it('选中行显示「查看」；点击打开查看器', () => {
    const e = entry({ id: 'a0', kind: 'assistant', text: 'reply' })
    const chrome = makeChrome(e, true)
    render(<AssistantEntry e={asAssistant(e)} chrome={chrome} />)
    fireEvent.click(screen.getByRole('button', { name: /查看/ }))
    expect(chrome.openViewer).toHaveBeenCalledWith('a0')
  })

  it('未选中只悬停不显示「查看」', () => {
    const e = entry({ id: 'a0', kind: 'assistant', text: 'reply' })
    render(<AssistantEntry e={asAssistant(e)} chrome={makeChrome(e, false, true)} />)
    expect(screen.queryByRole('button', { name: /查看/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /分叉/ })).not.toBeInTheDocument()
  })
})
