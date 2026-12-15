// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { tasksRpc } from './tasks'
import type { TransportCore } from '../transport'

function rpcThis(data: unknown) {
  return {
    url: (p: string) => p,
    fetch: vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => data }),
  } as unknown as TransportCore
}

describe('tasksRpc.killTask', () => {
  it('带 sessionId 与 source，并读出 outcome', async () => {
    const t = rpcThis({ ok: true, result: { taskId: 't-1', outcome: 'killed' } })
    const res = await tasksRpc.killTask.call(t, 't-1', 's-1', 'teardown')
    expect(t.fetch).toHaveBeenCalledWith(
      '/api/task-kill',
      expect.objectContaining({ body: JSON.stringify({ taskId: 't-1', sessionId: 's-1', source: 'teardown' }) }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
    expect(res).toBe('killed')
  })

  it.each(['not_found', 'already_exited'])('省略 source 并保留实际结果 %s', async outcome => {
    const t = rpcThis({ ok: true, result: { taskId: 't-1', outcome } })
    expect(await tasksRpc.killTask.call(t, 't-1', 's-1')).toBe(outcome)
    expect(t.fetch).toHaveBeenCalledWith(
      '/api/task-kill',
      expect.objectContaining({ body: JSON.stringify({ taskId: 't-1', sessionId: 's-1' }) }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
  })

  it.each([
    { taskId: 'other', outcome: 'killed' },
    { outcome: 'killed' },
    { taskId: 't-1', outcome: 'pending' },
    { result: { taskId: 't-1', outcome: 'killed' } },
  ])('拒绝错误归属和无效回执 %j', async result => {
    const t = rpcThis({ ok: true, result })
    await expect(tasksRpc.killTask.call(t, 't-1', 's-1')).rejects.toThrow()
  })
})

describe('tasksRpc.taskOutput', () => {
  it('直接读取会话任务日志，保留截断信息', async () => {
    const task = { taskId: 't-1', output: 'log', outputFile: '/out', truncated: true, pid: 42 }
    const t = rpcThis({ ok: true, task })
    const session = { sessionId: 's-1', cwd: '/w' }
    expect(await tasksRpc.taskOutput.call(t, 't-1', session)).toEqual(task)
    expect(t.fetch).toHaveBeenCalledWith('/api/task-output', expect.objectContaining({
      body: JSON.stringify({ taskId: 't-1', ...session }),
    }))
  })

  it.each([
    { taskId: 'other' },
    { taskId: 't-1', sessionId: 'other' },
    { task_id: 't-1' },
    { output: 'missing id' },
    { taskId: 't-1', output: 99 },
    { taskId: 't-1', completed: 'false' },
  ])('拒绝错误归属和无效日志 %j', async task => {
    const t = rpcThis({ ok: true, task })
    await expect(tasksRpc.taskOutput.call(t, 't-1', { sessionId: 's-1' })).rejects.toThrow()
  })
})

it('终端转后台按目标会话提交，显式重试键不会进入请求体', async () => {
  const t = rpcThis({ ok: true })
  await tasksRpc.terminalBackground.call(t, 'term', 's-1', 'retry')
  expect(t.fetch).toHaveBeenCalledWith('/api/terminal/background', expect.objectContaining({
    body: JSON.stringify({ terminalId: 'term', sessionId: 's-1' }),
  }), { idempotencyKey: 'retry' })
})

it('所有会话活动操作均须显式指定 sessionId', async () => {
  const t = rpcThis({ ok: true })
  await expect(tasksRpc.terminalBackground.call(t, 'term', ' ')).rejects.toThrow('sessionId')
  await expect(tasksRpc.terminalBackground.call(t, '', 's-1')).rejects.toThrow('terminalId')
  await expect(tasksRpc.killTask.call(t, 't-1', '')).rejects.toThrow('sessionId')
  await expect(tasksRpc.taskOutput.call(t, 't-1', { sessionId: '' })).rejects.toThrow('sessionId')
  await expect(tasksRpc.cancelSubagent.call(t, 'a-1', '')).rejects.toThrow('sessionId')
  await expect(tasksRpc.sessionActivity.call(t, '', 'worker', '/w')).rejects.toThrow('sessionId')
  expect(t.fetch).not.toHaveBeenCalled()
})
