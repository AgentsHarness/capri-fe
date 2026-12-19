import { describe, expect, it } from 'vitest'
import type { SessionInfo } from '../../api/types/sessions'
import { chatFor } from './store'
import { collectTasks, groupSplitTasks, nextPane, paneSnapshot, taskPaneIndex, type HostSessions, type PaneSnapshot } from './splitTasks'

const active: SessionInfo = { sessionId: 'shared', status: { state: 'active', busy: true } }
const idle: SessionInfo = { sessionId: 'shared', status: { state: 'idle' } }
const host: HostSessions = { hostId: 'one', hostName: 'Laptop', sessions: [active], views: [] }
const view: PaneSnapshot = {
  hostId: host.hostId, hostName: host.hostName, sessionId: 'shared', title: 'Build', cwd: '/repo',
  connected: true, sessions: [], loading: false, running: false, background: '', failed: false,
  hasDraft: false, waiting: undefined, finished: false,
}

describe('分屏任务总览', () => {
  it('同名 Host 分开，同一 Host 按完整目录合并不同状态的任务，保留无目录任务', () => {
    const [build, other, review, unknown, remote] = collectTasks([], [
      { ...host, sessions: [
        { ...active, cwd: '/work/app' },
        { ...active, sessionId: 'other', cwd: '/test/app' },
        { sessionId: 'review', cwd: '/work/app', status: { state: 'awaiting' } },
        { ...active, sessionId: 'unknown' },
      ] },
      { ...host, hostId: 'two', sessions: [{ ...active, cwd: '/work/app' }] },
    ])
    const groups = groupSplitTasks([build, remote, other, review, unknown])
    expect(groups.map(group => group.hostId)).toEqual(['one', 'two'])
    expect([...groups[0].directories]).toEqual([
      ['/work/app', [build, review]], ['/test/app', [other]], ['', [unknown]],
    ])
    expect([...groups[1].directories]).toEqual([['/work/app', [remote]]])
  })

  it('同一会话按设备归属去重，实际审批卡优先于尚未更新的忙碌状态', () => {
    const tasks = collectTasks([], [
      { ...host, views: [view, { ...view, waiting: 'permission' }] },
      { ...host, hostId: 'two' },
    ])
    expect(tasks.map(task => [task.hostId, task.status])).toEqual([['one', 'waiting'], ['two', 'running']])
    expect(tasks[0].key).not.toBe(tasks[1].key)
    expect(taskPaneIndex(tasks[1], [view, { hostId: 'two' }, { hostId: 'two', sessionId: 'shared' }])).toBe(2)
    expect(taskPaneIndex(tasks[1], [view])).toBe(-1)
  })

  it('Host 已确认空闲时，延迟清除的本地计时不能把任务重新标为运行中', () => {
    const running = collectTasks([], [host])
    const ended = { ...host, sessions: [idle], views: [{ ...view, running: true }] }
    expect(collectTasks(running, [ended])[0].status).toBe('completed')
    expect(collectTasks([], [ended])).toEqual([])
  })

  it('只把观察到结束的会话标为完成，继续运行后清除完成状态', () => {
    const quiet = { ...host, sessions: [idle] }
    const running = collectTasks([], [host])
    expect(collectTasks([], [quiet])).toEqual([])
    expect(collectTasks(running, [{ ...host, sessions: [] }])).toEqual([])
    expect(collectTasks(running, [{ ...quiet, hostId: 'two' }])).toEqual([])
    const done = collectTasks(running, [quiet])
    expect(done[0].status).toBe('completed')
    expect(collectTasks(done, [quiet])).toEqual(done)
    expect(collectTasks(done, [host])[0].status).toBe('running')
  })

  it('Host 省略空闲状态时，名册里的会话仍可完成，临时加载和名册缺失则不误报', () => {
    const running = collectTasks([], [host])
    const quiet = { ...host, sessions: [{ sessionId: 'shared' }] }
    expect(collectTasks(running, [quiet])[0].status).toBe('completed')
    expect(collectTasks(running, [{ ...quiet, views: [{ ...view, loading: true }] }])).toEqual(running)
    expect(collectTasks(running, [{ ...host, sessions: [], views: [view] }])).toEqual([])
  })

  it('只剩游离后台进程时仍展示工作内容，最后一个进程结束才算完成', () => {
    const state = { ...chatFor().useChatStore.getInitialState(), sessionId: idle.sessionId, sessions: [idle] }
    const process = { taskId: 'worker', description: '编译前端' }
    const working = paneSnapshot({ ...state, detachedTasks: [process] })
    const running = collectTasks([], [{ ...host, views: [working] }])
    expect(running[0]).toMatchObject({ status: 'running', background: '编译前端' })
    const done = collectTasks(running, [{ ...host, views: [paneSnapshot(state)] }])
    expect(done[0].status).toBe('completed')
  })

  it('名册之外的当前会话也跟踪至结束，后台任务和待回答会话分别计入', () => {
    const sessions: SessionInfo[] = [
      { sessionId: 'worker', bgRunning: 2 },
      { sessionId: 'question', status: { state: 'awaiting', busy: true } },
    ]
    const running = collectTasks([], [{ ...host, sessions, views: [{ ...view, running: true }] }])
    expect(running.map(task => task.status)).toEqual(['running', 'waiting', 'running'])
    const done = collectTasks(running, [{ ...host, sessions, views: [{ ...view, finished: true }] }])
    expect(done.find(task => task.sessionId === 'shared')).toMatchObject({ status: 'completed', cwd: '/repo' })
  })

  it('新分屏优先其他在线设备，用完后打开空白会话', () => {
    const online = { hostId: 'one', hostName: 'Laptop', online: true }
    const hosts = [online, { ...online, hostId: 'offline', online: false }, { ...online, hostId: 'two' }]
    expect(nextPane(hosts, [view])).toEqual({ hostId: 'two' })
    expect(nextPane(hosts, [view, { hostId: 'two' }])).toEqual({ hostId: 'one', draft: true })
  })

  it('保留进入分屏前待查看的完成项，后台工作结束才归为完成', () => {
    const source = { ...host, sessions: [idle], notices: { shared: 100 } }
    expect(collectTasks([], [source])[0].status).toBe('completed')
    const background = collectTasks([], [{ ...source, views: [{ ...view, background: 'build' }] }])
    expect(background[0]).toMatchObject({ status: 'running', background: 'build' })
    const done = collectTasks(background, [{ ...host, sessions: [idle] }])
    expect(done[0].status).toBe('completed')
    expect(done[0].background).toBeUndefined()
  })
})
