// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AcpEvent } from '../../../api/types/events'
import {
  FORWARDED_UPDATE_TYPES,
  HOST_EVENT_TRAITS,
  SILENT_HOST_TYPES,
  type HostEventType,
} from '../../../api/types/events.generated'
import { SESSION_UPDATE_TAGS, TYPED_CARRIER_TAGS } from './kinds'
import { normalizeSessionEvent } from './normalize'

// 这些是直接分派到 conn / userStream / tools / turnEnd / sessionCtrl / ext 的
// 入口。其余的消费点由 sessionDispatch.test.ts 逐个调用 SessionUpdate 处理器验证。
const direct = new Set<string>([
  'ready', 'status', 'busy', 'done', 'cancelled', 'error',
  'chunk', 'thought', 'user_chunk', 'user_message', 'image',
  'tool_call', 'tool_call_update', 'plan', 'usage', 'gen_rate',
  'modes_update', 'config_options_update', 'commands_update', 'session_info',
  'session_interjection', 'sessions_changed', 'session_rewound',
  'session_load_started', 'session_load_finished',
  'client_request', 'client_request_resolved', 'scheduled_task_inject_prompt',
  'model', 'models_update', 'queue_changed', 'inbox_changed', 'permissions_reset', 'git_head_changed',
  'mcp_server_status', 'mcp_tools_changed', 'mcp_servers_updated',
  'mcp_init_progress', 'announcements_update', 'search_fuzzy_status',
  'prompt_complete', 'turn_completed',
] satisfies (HostEventType & AcpEvent['type'])[])

describe('共享宿主事件分派覆盖', () => {
  it('所有 typed 事件都能找到直接处理器或 SessionUpdate 消费点', () => {
    const missing = Object.entries(HOST_EVENT_TRAITS)
      .filter(([type, trait]) => trait.render === 'typed' && !direct.has(type) && !SESSION_UPDATE_TAGS.has(type))
      .map(([type]) => type)
    // text 是保留的正文类型。实时宿主把文本内容块放进 chunk。
    expect(missing).toEqual(['text'])
  })

  it('静默事件不会同时注册为聊天内容', () => {
    const overlap = [...SILENT_HOST_TYPES].filter(type =>
      direct.has(type) || SESSION_UPDATE_TAGS.has(type) || TYPED_CARRIER_TAGS.has(type),
    )
    expect(overlap).toEqual([])
  })

  it('宿主原样透传的更新都转入同一处理链路，并保留会话归属和载荷', () => {
    for (const type of FORWARDED_UPDATE_TYPES) {
      const update = { sessionUpdate: type, sample: 'payload' }
      const ev = normalizeSessionEvent({ type, update, sessionId: 's1' } as AcpEvent)
      expect(ev, type).toMatchObject({ type: 'session_notification', params: update, sessionId: 's1' })
    }
  })
})
