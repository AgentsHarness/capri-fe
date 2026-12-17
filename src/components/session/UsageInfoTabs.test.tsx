import { useChatStore } from '../../store/chat'
import { connectedRuntime, runtimeInfo } from '../../test/runtime'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { useUiStore } from '../../store/ui'
import { UsageInfoTabs } from './UsageInfoTabs'

beforeEach(() => {
  useChatStore.setState({
    ...connectedRuntime('grok', { contextUsage: true, sessionUsage: true, sessionInfo: true }),
    conn: 'ready',
    sessionId: 's1',
    sessions: [{ sessionId: 's1', runtimeId: 'grok' }],
  })
  useUiStore.setState({ overlay: null, overlayQuiet: false })
})

describe('UsageInfoTabs', () => {
  it('渲染三个 tab，当前 tab 为选中态', () => {
    render(<UsageInfoTabs active="context" />)
    expect(screen.getByRole('tab', { name: 'Context usage' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    expect(screen.getByRole('tab', { name: 'Session usage' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
    expect(screen.getByRole('tab', { name: 'Session info' })).toHaveAttribute(
      'aria-selected',
      'false',
    )
  })

  it('仅展示当前会话所属运行时显式声明的统计页签', () => {
    useChatStore.setState({
      runtimes: [runtimeInfo('grok', { sessionInfo: true }), runtimeInfo('pi', { sessionUsage: true })],
      sessions: [{ sessionId: 's1', runtimeId: 'pi' }],
    })
    render(<UsageInfoTabs active="session-usage" />)
    expect(screen.getByRole('tab', { name: 'Session usage' })).toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Context usage' })).toBeNull()
    expect(screen.queryByRole('tab', { name: 'Session info' })).toBeNull()
  })

  it('切 tab 互斥：overlay 换成目标弹窗', () => {
    useUiStore.setState({ overlay: { kind: 'context' }, overlayQuiet: false })
    render(<UsageInfoTabs active="context" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Session usage' }))
    expect(useUiStore.getState().overlay?.kind).toBe('session-usage')
    expect(useUiStore.getState().overlayQuiet).toBe(true)
  })

  it('从外部重新打开弹窗会恢复入场动画', () => {
    useUiStore.setState({ overlay: { kind: 'context' }, overlayQuiet: true })
    useUiStore.getState().openOverlay({ kind: 'context' })
    expect(useUiStore.getState().overlayQuiet).toBe(false)
  })

  it('点当前 tab 不重复打开', () => {
    useUiStore.setState({ overlay: { kind: 'session-info' } })
    const seen = vi.fn()
    const unsub = useUiStore.subscribe(seen)
    render(<UsageInfoTabs active="session-info" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Session info' }))
    expect(seen).not.toHaveBeenCalled()
    expect(useUiStore.getState().overlay?.kind).toBe('session-info')
    unsub()
  })
})
