// Generated from acp-hub/wire/events/events.json. Do not edit.
// From wire/events run go run ./gen to update or go run ./gen -check to verify.

export const HOST_EVENT_VERSION = 1

export type HostEventRender = "typed" | "generic" | "ignored"

export const DEFAULT_HOST_EVENT_TRAIT = {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"generic"} as const

export type HostEventTrait = {
  readonly [K in keyof typeof DEFAULT_HOST_EVENT_TRAIT]: K extends 'render' ? HostEventRender : boolean
}

export const HOST_EVENT_TRAITS = {
  "announcements_update": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "auto_compact_cancelled": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "auto_compact_completed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "auto_compact_failed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "auto_compact_started": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "auto_continue_completed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "auto_recovery_exhausted": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "auto_recovery_started": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "background_tasks": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "busy": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "cancelled": {"droppable":false,"trimmable":false,"terminal":true,"sessionScoped":true,"turnTerminal":true,"hubCritical":true,"forwardUpdate":false,"render":"typed"},
  "chunk": {"droppable":true,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "client_request": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":true,"forwardUpdate":false,"render":"typed"},
  "client_request_resolved": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":true,"forwardUpdate":false,"render":"typed"},
  "commands_update": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "config_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "config_options_update": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "diff_review": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "done": {"droppable":false,"trimmable":false,"terminal":true,"sessionScoped":true,"turnTerminal":true,"hubCritical":true,"forwardUpdate":false,"render":"typed"},
  "error": {"droppable":false,"trimmable":false,"terminal":true,"sessionScoped":false,"turnTerminal":false,"hubCritical":true,"forwardUpdate":false,"render":"typed"},
  "ext_notification": {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"generic"},
  "feedback_request": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "follow_ups": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "fs_index": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "fs_index_delta": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "fs_notify": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "gen_rate": {"droppable":true,"trimmable":false,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "git_head_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "git_worktree_status": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "goal_updated": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "hook_annotation": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "hook_execution": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "hook_run_started": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "hooks_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "image": {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "image_compressed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "image_dropped": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "inbox_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "interaction_resolved": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "last_turn_summary": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "leader_reconnected": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "leader_version_mismatch": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "log": {"droppable":true,"trimmable":false,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "mcp_init_progress": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "mcp_server_status": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "mcp_servers_updated": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "mcp_tools_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "memory_dream_completed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "memory_files": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "memory_flush_completed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "memory_flush_started": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "memory_session_saved": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "model": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "model_auto_switched": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "model_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "models_update": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "modes_update": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "monitor_event": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "pending_interaction": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "permissions_reset": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "plan": {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "plugin_updates_installed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "plugins_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "prompt_complete": {"droppable":false,"trimmable":false,"terminal":true,"sessionScoped":true,"turnTerminal":true,"hubCritical":true,"forwardUpdate":false,"render":"typed"},
  "pty_notification": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "queue_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "ready": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "reasoning_completed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "relay_sync_status": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "response_started": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "retry_state": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "scheduled_task_created": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "scheduled_task_deleted": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "scheduled_task_fired": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "scheduled_task_inject_prompt": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "search_content_status": {"droppable":true,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "search_fuzzy_status": {"droppable":true,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "session_info": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "session_interjection": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "session_load_finished": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "session_load_started": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "session_notification": {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"generic"},
  "session_recap": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "session_recap_unavailable": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "session_rewound": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "session_status": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "session_summary_generated": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "session_updates_chunk": {"droppable":true,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "sessions_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "settings_update": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "status": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "subagent_finished": {"droppable":false,"trimmable":false,"terminal":true,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "subagent_progress": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "subagent_spawned": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "task_backgrounded": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "task_completed": {"droppable":false,"trimmable":false,"terminal":true,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "text": {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "thought": {"droppable":true,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "tool_call": {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "tool_call_delta_chunk": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "tool_call_update": {"droppable":false,"trimmable":true,"terminal":true,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "trimmed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"ignored"},
  "turn_completed": {"droppable":false,"trimmable":false,"terminal":true,"sessionScoped":true,"turnTerminal":true,"hubCritical":true,"forwardUpdate":false,"render":"typed"},
  "usage": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "user_chunk": {"droppable":true,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "user_message": {"droppable":false,"trimmable":true,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
  "workflow_updated": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":true,"turnTerminal":false,"hubCritical":false,"forwardUpdate":true,"render":"typed"},
  "yolo_mode_changed": {"droppable":false,"trimmable":false,"terminal":false,"sessionScoped":false,"turnTerminal":false,"hubCritical":false,"forwardUpdate":false,"render":"typed"},
} as const satisfies Readonly<Record<string, HostEventTrait>>

export type HostEventType = keyof typeof HOST_EVENT_TRAITS

export function isHostEventType(type: string): type is HostEventType {
  return Object.hasOwn(HOST_EVENT_TRAITS, type)
}

export function hostEventTrait(type: string): HostEventTrait {
  return isHostEventType(type) ? HOST_EVENT_TRAITS[type] : DEFAULT_HOST_EVENT_TRAIT
}

const types = Object.keys(HOST_EVENT_TRAITS) as HostEventType[]
export const SILENT_HOST_TYPES: ReadonlySet<string> = new Set(
  types.filter(type => HOST_EVENT_TRAITS[type].render === 'ignored'),
)
export const TURN_TERMINAL_TYPES: ReadonlySet<string> = new Set(
  types.filter(type => HOST_EVENT_TRAITS[type].turnTerminal),
)

type ForwardedUpdateType = {
  [T in HostEventType]: (typeof HOST_EVENT_TRAITS)[T]['forwardUpdate'] extends true ? T : never
}[HostEventType]

export const FORWARDED_UPDATE_TYPES: readonly ForwardedUpdateType[] = types.filter(
  (type): type is ForwardedUpdateType => HOST_EVENT_TRAITS[type].forwardUpdate,
)

export type ForwardedSessionUpdate = {
  [T in ForwardedUpdateType]: {
    type: T
    sessionId?: string
    update: { sessionUpdate: T } & Record<string, unknown>
    meta?: Record<string, unknown>
  }
}[ForwardedUpdateType]
