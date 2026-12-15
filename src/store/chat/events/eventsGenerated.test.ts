// @vitest-environment node
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { AcpEvent } from '../../../api/types/events'
import { hostEventTrait, isHostEventType } from '../../../api/types/events.generated'
import { TURN_TERMINAL_TYPES } from '../turnLifecycle'

describe('实时事件契约', () => {
  it.each(['future_kind', '', 'constructor', 'toString', '__proto__'])('未登记类型 %s 使用完整默认策略', type => {
    expect(isHostEventType(type)).toBe(false)
    expect(hostEventTrait(type)).toEqual({
      droppable: false,
      trimmable: true,
      terminal: false,
      sessionScoped: false,
      turnTerminal: false,
      hubCritical: false,
      forwardUpdate: false,
      render: 'generic',
    })
  })

  it('回合终态会受到 Hub 保护，工具、任务、子代理结束和错误各自处理', () => {
    expect([...TURN_TERMINAL_TYPES].sort()).toEqual(['cancelled', 'done', 'prompt_complete', 'turn_completed'])
    for (const type of TURN_TERMINAL_TYPES) {
      expect(hostEventTrait(type)).toMatchObject({ terminal: true, hubCritical: true, droppable: false })
    }
    for (const type of ['tool_call_update', 'task_completed', 'subagent_finished', 'error']) {
      expect(hostEventTrait(type)).toMatchObject({ terminal: true, turnTerminal: false })
    }
    expect(hostEventTrait('client_request')).toMatchObject({ terminal: false, hubCritical: true })
    expect(hostEventTrait('chunk')).toMatchObject({ droppable: true, hubCritical: false })
  })

  it('透传事件按类型名缩窄，显式建模的同名事件保留原始字段', () => {
    type Summary = Extract<AcpEvent, { type: 'session_summary_generated' }>
    expectTypeOf<Summary['update']['sessionUpdate']>().toEqualTypeOf<'session_summary_generated'>()
    type Fired = Extract<AcpEvent, { type: 'scheduled_task_fired' }>
    expectTypeOf<Fired['taskId']>().toEqualTypeOf<string | undefined>()
  })
})
