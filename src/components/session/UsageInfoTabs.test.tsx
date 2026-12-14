import { useChatStore } from '../../store/chat'
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { useUiStore } from '../../store/ui'
import { UsageInfoTabs } from './UsageInfoTabs'

beforeEach(() => {
  useChatStore.setState({ hostId: 'h1', runtimeHost: 'h1', conn: 'ready' })
  useUiStore.setState({ overlay: null })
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

  it('切 tab 互斥：overlay 换成目标弹窗', () => {
    useUiStore.setState({ overlay: { kind: 'context' } })
    render(<UsageInfoTabs active="context" />)
    fireEvent.click(screen.getByRole('tab', { name: 'Session usage' }))
    expect(useUiStore.getState().overlay?.kind).toBe('session-usage')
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
