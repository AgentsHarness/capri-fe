import { describe, expect, it, vi } from 'vitest'
import { LocalTransport } from '../../api/localTransport'
import { desktopPane, PaneScope } from '../paneScope'
import { queueFor } from '../promptQueue'
import { uiFor } from '../ui'
import { disposePane } from './disposePane'
import { globalsFor } from './globals'
import { chatFor } from './store'

describe('disposePane', () => {
  it('清理分屏 transport 监听、路由与 store 会话状态', () => {
    const transport = new LocalTransport()
    const offEvent = transport.onEvent(vi.fn())
    transport.localRoutes.set('h1', { base: 'http://127.0.0.1:8765', port: 8765, authRequired: false, probe: 'open' })
    transport.knownPorts.set('h1', 8765)
    expect(transport.handlers.size).toBe(1)

    const scope = new PaneScope(transport, { hostId: 'h1', sessionId: 's1' })
    const { useChatStore } = chatFor(scope)
    useChatStore.setState({
      entries: [{ id: 'u1', kind: 'user', text: 'hi' }],
      subagentViews: { c1: { items: [{ id: 'a1', kind: 'assistant', text: 'yo' }], fetchState: 'loaded' } },
      sessions: [{ sessionId: 's1', cwd: '/w' }],
      workspaces: [{ cwd: '/w', label: 'w', sessions: [] }],
      hosts: [{ hostId: 'h1', hostName: 'H1', online: true }],
    })
    globalsFor(scope).runtime.historySnapEventKeys.set('chunk:1', 1)
    queueFor(scope).usePromptQueue.setState({
      queues: { s1: [{ id: 'q1', text: 'queued', blocks: [], ts: 1 }] },
      queue: [{ id: 'q1', text: 'queued', blocks: [], ts: 1 }],
      sessionId: 's1',
    })
    uiFor(scope).useUiStore.getState().openOverlay({ kind: 'memory' })

    disposePane(scope)

    expect(transport.handlers.size).toBe(0)
    expect(transport.localRoutes.size).toBe(0)
    expect(transport.knownPorts.size).toBe(0)
    const st = useChatStore.getState()
    expect(st.entries).toEqual([])
    expect(st.subagentViews).toEqual({})
    expect(st.sessions).toEqual([])
    expect(st.workspaces).toEqual([])
    expect(st.hosts).toEqual([])
    expect(globalsFor(scope).runtime.historySnapEventKeys.size).toBe(0)
    const qs = queueFor(scope).usePromptQueue.getState()
    expect(qs.queue).toEqual([])
    expect(qs.queues).toEqual({})
    expect(uiFor(scope).useUiStore.getState().overlay).toBeNull()
    offEvent()
  })

  it('调用 disposePane(desktopPane) 为 no-op', () => {
    const { useChatStore } = chatFor(desktopPane)
    const prev = useChatStore.getState().entries
    const marker = [{ id: 'keep', kind: 'user' as const, text: 'keep' }]
    useChatStore.setState({ entries: marker })
    try {
      disposePane(desktopPane)
      expect(useChatStore.getState().entries).toBe(marker)
    } finally {
      useChatStore.setState({ entries: prev })
    }
  })
})
