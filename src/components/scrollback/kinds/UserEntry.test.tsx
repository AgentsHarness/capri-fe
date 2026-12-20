import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import type { ScrollEntry } from '../../../api/types'
import { useChatStore } from '../../../store/chat'
import { connectedRuntime } from '../../../test/runtime'
import { workspaceScope } from '../../../store/chat/workspace'
import { useThemeStore } from '../../../store/theme'
import type { EntryChrome } from '../chrome'
import { UserEntry } from './UserEntry'

function makeChrome(
  e: ScrollEntry,
  selected = false,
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
  }
}

describe('Codex 提问回填', () => {
  const user = { id: 'u', kind: 'user', text: '第一行\n第二行\n第三行\n最后一行', expanded: false } as const
  beforeEach(() => {
    useChatStore.setState({ ...connectedRuntime('codex'), conn: 'ready' })
    useThemeStore.setState({ preference: 'codex' })
  })
  afterEach(() => {
    useThemeStore.setState({ preference: 'groknight' })
    useChatStore.setState({ entries: [], branchDraft: undefined })
  })

  it('回填折叠前的完整提问，只包含这条提问的图片', () => {
    const image = 'data:image/png;base64,YQ=='
    useChatStore.setState({ entries: [
      user,
      { kind: 'image', id: 'first', role: 'user', data: image },
      { kind: 'image', id: 'second', role: 'assistant', data: 'data:image/png;base64,Yg==' },
    ] })
    const chrome = makeChrome(user)
    chrome.toggleUser = vi.fn()
    render(<UserEntry e={user} chrome={chrome} />)
    expect(screen.queryByText('最后一行')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '编辑消息' }))
    expect(useChatStore.getState().branchDraft).toMatchObject({
      scope: workspaceScope(useChatStore.getState()), text: user.text, images: [{ data: image }],
    })
    expect(chrome.toggleUser).not.toHaveBeenCalled()
  })

  it.each([{ readonly: true }, { inMini: true }])('只读或迷你会话只允许复制 %o', override => {
    render(<UserEntry e={user} chrome={{ ...makeChrome(user), ...override }} />)
    expect(screen.queryByRole('button', { name: '编辑消息' })).toBeNull()
    expect(screen.getByRole('button', { name: '复制' })).toBeEnabled()
  })

  it('编辑以斜杠开头的原文时保留输入框的命令转义', () => {
    const literal = { ...user, text: '/clear' }
    render(<UserEntry e={literal} chrome={makeChrome(literal)} />)
    fireEvent.click(screen.getByRole('button', { name: '编辑消息' }))
    expect(useChatStore.getState().branchDraft?.text).toBe('\\/clear')
  })
})

describe('UserEntry', () => {
  it('送达未知从发送时计时，超时只显示状态，收到回执后移除', () => {
    vi.useFakeTimers()
    try {
      const pending = { id: 'delayed', kind: 'user', text: '消息', delivery: 'unknown', ts: Date.now() - 9000 } as const
      const { rerender } = render(<UserEntry e={pending} chrome={makeChrome(pending)} />)
      act(() => vi.advanceTimersByTime(999))
      expect(screen.queryByRole('status')).toBeNull()
      act(() => vi.advanceTimersByTime(1))
      expect(screen.getByRole('status')).toBeVisible()
      expect(screen.getAllByRole('button')).toHaveLength(1)
      const accepted = { ...pending, delivery: 'accepted' } as const
      rerender(<UserEntry e={accepted} chrome={makeChrome(accepted)} />)
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('渲染标准用户消息', () => {
    const e: Extract<ScrollEntry, { kind: 'user' }> = {
      id: 'u1',
      kind: 'user',
      text: '普通问题',
    }
    render(<UserEntry e={e} chrome={makeChrome(e)} />)
    expect(screen.getByText('普通问题')).toBeTruthy()
    expect(screen.queryByText('引导')).toBeNull()
  })

  it('渲染带 isInterjection: true 的插话消息（显示引导徽标）', () => {
    const e: Extract<ScrollEntry, { kind: 'user' }> = {
      id: 'u2',
      kind: 'user',
      text: '提交完了就部署fe',
      isInterjection: true,
    }
    render(<UserEntry e={e} chrome={makeChrome(e)} />)
    expect(screen.getByText('提交完了就部署fe')).toBeTruthy()
    expect(screen.getByText('引导')).toBeTruthy()
    const button = screen.getByRole('button')
    expect(button.getAttribute('title')).toContain('引导 (steer)')
  })

  it('未送达的用户行带重试按钮，普通行没有', () => {
    const undelivered: Extract<ScrollEntry, { kind: 'user' }> = {
      id: 'u3',
      kind: 'user',
      text: '没发出去的那条',
      delivery: 'not_delivered',
    }
    const { unmount } = render(
      <UserEntry e={undelivered} chrome={makeChrome(undelivered)} />,
    )
    expect(screen.getByText('[重试]')).toBeTruthy()
    unmount()

    const normal: Extract<ScrollEntry, { kind: 'user' }> = {
      id: 'u4',
      kind: 'user',
      text: '正常的那条',
    }
    render(<UserEntry e={normal} chrome={makeChrome(normal)} />)
    expect(screen.queryByText('[重试]')).toBeNull()
  })

  it('访客只读视图不渲染重试按钮', () => {
    const e: Extract<ScrollEntry, { kind: 'user' }> = {
      id: 'u5',
      kind: 'user',
      text: '只读会话',
      delivery: 'not_delivered',
    }
    render(
      <UserEntry e={e} chrome={{ ...makeChrome(e), readonly: true }} />,
    )
    expect(screen.queryByText('[重试]')).toBeNull()
  })
})
