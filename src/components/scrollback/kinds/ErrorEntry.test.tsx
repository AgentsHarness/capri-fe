import { describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { useChatStore } from '../../../store/chat'
import type { ScrollEntry } from '../../../api/types'
import type { EntryChrome } from '../chrome'
import { ErrorEntry } from './MiscEntries'

// AccentRail 依赖 ResizeObserver / matchMedia（jsdom 均未实现）。
class ROStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
window.ResizeObserver = ROStub as unknown as typeof ResizeObserver
window.matchMedia = window.matchMedia ?? (() => ({ matches: false })) as never

function makeChrome(e: ScrollEntry): EntryChrome {
  return {
    shell: {
      e,
      selected: false,
      hovered: false,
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

const err = (
  o: Partial<Extract<ScrollEntry, { kind: 'error' }>> & { id: string },
): Extract<ScrollEntry, { kind: 'error' }> =>
  ({
    kind: 'error',
    text: 'agent unreachable',
    ...o,
  }) as Extract<ScrollEntry, { kind: 'error' }>

describe('ErrorEntry — 行内重启动作', () => {
  it('传输级错误只在当前设备授予重启能力时开放操作', () => {
    const e = err({ id: 'e1', action: 'restart-agent' })
    render(<ErrorEntry e={e} chrome={makeChrome(e)} />)
    expect(screen.queryByRole('button', { name: /重启/ })).toBeNull()
    act(() => useChatStore.setState({
      hostId: 'h', runtimeHost: 'h', conn: 'error', runtimeChoice: 'grok',
      runtimes: [{ id: 'grok', name: 'Grok', available: true, capabilityVersion: 10, capabilities: { 'grok.restart': true } }],
    }))
    const btn = screen.getByRole('button', { name: '[重启]' })
    expect(btn.textContent).toBe('[重启]')
    expect(btn.className).not.toMatch(/border/)
    expect(btn.className).not.toMatch(/\bpy-/)
    act(() => useChatStore.setState({ selectedHostId: 'another' }))
    expect(screen.queryByRole('button', { name: /重启/ })).toBeNull()
    act(() => useChatStore.setState(useChatStore.getInitialState(), true))
  })

  it('无 action 的普通错误行不渲染动作', () => {
    const e = err({ id: 'e2' })
    render(<ErrorEntry e={e} chrome={makeChrome(e)} />)
    expect(screen.queryByRole('button', { name: /重启/ })).toBeNull()
  })
})
