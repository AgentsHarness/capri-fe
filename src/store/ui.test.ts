import { beforeEach, describe, expect, it } from 'vitest'
import { useUiStore } from './ui'

beforeEach(() => {
  useUiStore.setState({
    overlay: null,
    tasksBarOpen: false,
    queuePanelOpen: true,
    cancelPanelOpen: false,
    sidebarCollapsed: false,
    showTimestamps: true,
  })
})

describe('useUiStore overlay', () => {
  it('打开另一个弹窗会替换当前 overlay（单一互斥槽）', () => {
    useUiStore.getState().openOverlay({ kind: 'context' })
    useUiStore.getState().openOverlay({ kind: 'settings' })
    expect(useUiStore.getState().overlay).toEqual({ kind: 'settings' })
  })

  it('closeOverlay(kind) 只关匹配的弹窗', () => {
    useUiStore.getState().openOverlay({ kind: 'memory' })
    useUiStore.getState().closeOverlay('settings')
    expect(useUiStore.getState().overlay).toEqual({ kind: 'memory' })
    useUiStore.getState().closeOverlay('memory')
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('toggleOverlay 同 kind 关闭，不同 kind 替换', () => {
    useUiStore.getState().toggleOverlay({ kind: 'goal-panel' })
    expect(useUiStore.getState().overlay).toEqual({ kind: 'goal-panel' })
    useUiStore.getState().toggleOverlay({ kind: 'goal-panel' })
    expect(useUiStore.getState().overlay).toBeNull()
    useUiStore.getState().toggleOverlay({ kind: 'session-usage' })
    useUiStore.getState().toggleOverlay({ kind: 'settings' })
    expect(useUiStore.getState().overlay).toEqual({ kind: 'settings' })
  })

  it('extensions overlay 携带当前 tab', () => {
    useUiStore.getState().openOverlay({ kind: 'extensions', tab: 'plugins' })
    expect(useUiStore.getState().overlay).toEqual({
      kind: 'extensions',
      tab: 'plugins',
    })
  })
})

describe('useUiStore independent panels', () => {
  it('队列开关支持函数式更新', () => {
    useUiStore.getState().setQueuePanelOpen((v) => !v)
    expect(useUiStore.getState().queuePanelOpen).toBe(false)
    useUiStore.getState().setQueuePanelOpen((v) => !v)
    expect(useUiStore.getState().queuePanelOpen).toBe(true)
  })

  it('任务条 / 取消面板 / 侧栏 / 时间戳互不影响', () => {
    useUiStore.getState().setTasksBarOpen(true)
    useUiStore.getState().setCancelPanelOpen(true)
    useUiStore.getState().toggleSidebar()
    useUiStore.getState().toggleTimestamps()
    const s = useUiStore.getState()
    expect(s.tasksBarOpen).toBe(true)
    expect(s.cancelPanelOpen).toBe(true)
    expect(s.sidebarCollapsed).toBe(true)
    expect(s.showTimestamps).toBe(false)
    expect(s.overlay).toBeNull()
  })
})
