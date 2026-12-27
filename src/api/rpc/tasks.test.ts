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

describe('tasksRpc.messageSubagent', () => {
  const target = { sessionId: 'parent', cwd: '/w', runtimeId: 'dsh' }
  const content = [{ type: 'text', text: '继续' }]
  it('将消息和排队状态绑定到父会话与指定的子代理', async () => {
    const t = rpcThis({ ok: true, result: { messageId: 'r1' } })
    await expect(tasksRpc.messageSubagent.call(t, target, 'child', content, true)).resolves.toBe('r1')
    expect(t.fetch).toHaveBeenCalledWith('/api/subagent/message', expect.objectContaining({
      body: JSON.stringify({ ...target, agentAddress: 'child', content, queue: true }),
    }), expect.objectContaining({ idempotencyKey: expect.any(String) }))
  })
  it('按 UTF-8 字节限定纯文本单条消息，拒绝来自其他子代理的回执', async () => {
    const grok = { ...target, runtimeId: 'grok' }
    const t = rpcThis({ ok: true, result: { subagentId: 'child', messageId: 'ack' } })
    const limit = '😀'.repeat(8192)
    await expect(tasksRpc.messageSubagent.call(t, grok, 'child', [{ type: 'text', text: limit + 'a' }], false, true)).rejects.toThrow()
    await expect(tasksRpc.messageSubagent.call(t, grok, 'child', [...content, ...content], true, true)).rejects.toThrow()
    await expect(tasksRpc.messageSubagent.call(t, grok, 'child', [{ type: 'image', data: 'eA==' }], true, true)).rejects.toThrow()
    expect(t.fetch).not.toHaveBeenCalled()
    await expect(tasksRpc.messageSubagent.call(t, grok, 'child', [{ type: 'text', text: limit }], false, true)).resolves.toBe('ack')
    await expect(tasksRpc.messageSubagent.call(t, grok, 'other', content, false, true)).rejects.toThrow()
  })
  it('拒绝无目标、空消息和缺少回执的请求', async () => {
    const t = rpcThis({ ok: true, result: {} })
    await expect(tasksRpc.messageSubagent.call(t, target, '', content, false)).rejects.toThrow()
    await expect(tasksRpc.messageSubagent.call(t, target, 'child', [], false)).rejects.toThrow()
    expect(t.fetch).not.toHaveBeenCalled()
    await expect(tasksRpc.messageSubagent.call(t, target, 'child', content, false)).rejects.toThrow()
  })
})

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
  await expect(tasksRpc.cancelSubagent.call(t, ' ', 's-1')).rejects.toThrow('subagentId')
  await expect(tasksRpc.cancelSubagent.call(t, 'a-1', '')).rejects.toThrow('sessionId')
  await expect(tasksRpc.sessionActivity.call(t, '', 'worker', '/w')).rejects.toThrow('sessionId')
  expect(t.fetch).not.toHaveBeenCalled()
})


describe('tasksRpc.sessionActivity', () => {
  const target = { sessionId: 's1', runtimeId: 'worker' }
  const source = (items: unknown[] = []) => ({ state: 'ok', at: 500, complete: true, items })
  const body = { ...target, tasks: source(), probe: source(), subagents: source(), detached: [] }
  const read = (result: unknown) => tasksRpc.sessionActivity.call(rpcThis({ ok: true, result }), 's1', 'worker', '/w')

  it('同名任务与子代理独立归属，非法项降为 partial，数字与工具按公开协议解码', async () => {
    const task = { sessionId: 's1', taskId: 'a', toolCallId: 'command-1', running: true }
    const agent = { parentSessionId: 's1', subagentId: 'a', childSessionId: 'child',
      subagentType: 'reviewer', description: 'Review', startedAtEpochMs: 100, durationMs: 200,
      turnCount: 3, toolCallCount: 4, contextWindowTokens: 1024, contextUsagePct: 25, errorCount: 0 }
    const t = rpcThis({ ok: true, result: {
      ...body,
      tasks: source([task, null, { ...task, sessionId: 'other' }, { ...task, running: 'false' },
        { ...task, taskId: ' ' }, { task_id: 'x', owner_session_id: 's1', running: true }]),
      subagents: source([{ ...agent, toolsUsed: ['a', '', null, 'b'], tokensUsed: Infinity },
        { ...agent, parentSessionId: 'other' }, { ...agent, childSessionId: 's1' }, { subagentId: 'a' },
        { ...agent, subagentId: '' }, { parentSessionId: 's1', subagent_id: 'not-public' }]),
    } })
    const result = await tasksRpc.sessionActivity.call(t, 's1', 'worker', '/w')
    expect(t.fetch).toHaveBeenCalledWith('/api/session/activity', expect.objectContaining({
      body: JSON.stringify({ ...target, cwd: '/w' }),
    }), { timeoutMs: 8500 })
    expect(result.tasks).toEqual({ ...source([task]), complete: false })
    expect(result.subagents).toMatchObject({ complete: false, items: [{ ...agent, toolsUsed: ['a', 'b'] }] })
    expect(result.subagents.items[0].tokensUsed).toBeUndefined()
    expect(result.detached).toBeUndefined()
  })

  it('失败、未支持、无效来源各自隔离，完整空页保留空数组', async () => {
    const snapshot = await read({ ...body,
      tasks: { ...source([{ sessionId: 's1', taskId: 'stale', running: true }]), state: 'failed', reason: 'timeout' },
      subagents: { ...source([{ parentSessionId: 's1', subagentId: 'a' }]), state: 'unsupported' },
    })
    expect(snapshot.tasks).toEqual({ state: 'failed', at: 500, reason: 'timeout', complete: false, items: [] })
    expect(snapshot.subagents).toEqual({ state: 'unsupported', at: 500, complete: false, items: [] })
    expect(snapshot.probe).toEqual(source())
    expect(snapshot.detached).toBeUndefined()
    expect(await read(body)).toEqual(body)
    for (const probe of [undefined, { ...source(), complete: 'true' }, { ...source(), items: null },
      { ...source(), state: 'ready' }, { ...source(), at: NaN }]) {
      const invalid = await read({ ...body, probe })
      expect(invalid.probe).toMatchObject({ state: 'failed', complete: false, items: [] })
      expect(invalid.detached).toBeUndefined()
      expect(invalid.tasks).toEqual(source())
    }
  })

  it('仅两份完整结果允许归属明确的游离进程，缺字段和无效差集保持未知', async () => {
    const row = { taskId: 'd', command: 'test', monitorDescription: 'm', pid: 4 }
    const probe = source([row])
    const result = await read({ ...body, probe, detached: [{ ...row, outputFile: 'private', pid: -1 }] })
    expect(result.probe.items).toEqual([row])
    expect(result.detached).toEqual([{ taskId: 'd', command: 'test', monitorDescription: 'm' }])
    for (const patch of [
      { detached: undefined }, { detached: [null] }, { detached: [{ taskId: 'other' }] },
      { probe: source([row, { command: 'missing id' }]) }, { probe: { ...probe, complete: false } },
      { tasks: source([{ taskId: 'd', sessionId: 's1', running: false }]) },
    ]) {
      expect((await read({ ...body, probe, detached: [row], ...patch })).detached).toBeUndefined()
    }
  })

  it('拒绝跨会话、跨运行时，以及旧式嵌套信封', async () => {
    for (const result of [{ ...body, sessionId: 'other' }, { ...body, runtimeId: 'other' }, { result: body }]) {
      await expect(read(result)).rejects.toThrow('归属')
    }
  })
})

it('日志校验 Hub 信封归属及互斥终态', async () => {
  for (const data of [
    { ok: true, sessionId: 'other', task: { taskId: 'a' } },
    { ok: true, task: { taskId: 'a', completed: true, running: true } },
  ]) {
    await expect(tasksRpc.taskOutput.call(rpcThis(data), 'a', { sessionId: 's1' })).rejects.toThrow()
  }
})
