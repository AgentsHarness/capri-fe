import type {
  Command, GuestStatus, HostHello, PendingReq, ReadySnapshot, Status, WorkspaceCapabilities as WireWorkspace,
} from './session.payloads.generated'
import type {
  BackgroundTasksEventPayload, BusyEventPayload, CancelledEventPayload, ChunkEventPayload,
  ClientRequestResolvedEventPayload, ConfigOptionsUpdateEventPayload, DoneEventPayload,
  ErrorEventPayload, ExtNotificationEventPayload, GenRateEventPayload, GitHeadChangedParams,
  ImageEventPayload, LiveGapEventPayload, LogEventPayload, McpElicitCompleteEventPayload,
  McpInitProgressEventPayload, McpServerStatusEventPayload, ModelEventPayload,
  ModesUpdateEventPayload, ParamsEventPayload, PlanEventPayload, ResyncEventPayload,
  RuntimeParamsEventPayload, ScheduledTaskCreatedEventPayload, ScheduledTaskDeletedEventPayload,
  SessionInfoEventPayload, SessionLoadFinishedEventPayload,
  SessionLoadStartedEventPayload, SessionNotificationEventPayload, SessionRewoundEventPayload,
  StatusEventPayload, SubscribersChangedEventPayload, TaskLifecycleEventPayload,
  ThoughtEventPayload, ToolCallEventPayload, ToolCallUpdateEventPayload,
  TrimmedEventPayload, TurnCompletedEventPayload, UpdateEventPayload,
  UsageEventPayload, UserChunkEventPayload, UserMessageEventPayload, YoloModeChangedEventPayload,
} from './session.events.generated'
import type { HostInfo } from './sessions'
import type { HubPrefsDoc } from './core'
import type { InboxItem } from './extensions'
import type { ToolCall } from './tools'

export type {
  AskQuestion,
  AskUserQuestionReq,
  ExitPlanModeReq,
} from './session.extensions.generated'

// A capability missing from a partial handshake is opt-in and stays disabled.
export type WorkspaceCapabilities = Pick<WireWorkspace, 'version'> & Partial<Omit<WireWorkspace, 'version'>>

type SnapshotFields<T> = Partial<Omit<T, 'runtimes' | 'workspace'>> & {
  runtimes?: import('../rpc/runtimes').RuntimeInfo[]
  workspace?: WorkspaceCapabilities
}

export type AcpEvent = ExplicitEvent | Exclude<
  import('./events.generated').ForwardedSessionUpdate,
  { type: ExplicitEvent['type'] }
>

type ExplicitEvent =
  | (SnapshotFields<HostHello> & {
      type: 'hello'
      /** 本机 /events 首帧携带的 Host 进程标识。 */
      instanceId?: string
      /** Hub hello carries the device registry and this subscriber's identity. */
      service?: 'hub'
      hosts?: HostInfo[]
      defaultHostId?: string
      feSubscribers?: number
      subscriberId?: number
      role?: 'admin' | 'guest'
    })
  | (Partial<ReadySnapshot> & { type: 'ready'; runtimeId?: string })
  | ({ type: 'chunk' } & ChunkEventPayload)
  | ({ type: 'user_chunk' } & UserChunkEventPayload)
  | ({ type: 'image' } & ImageEventPayload)
  | ({ type: 'task_lifecycle' } & TaskLifecycleEventPayload)
  | ({ type: 'user_message' } & UserMessageEventPayload)
  | ({ type: 'thought' } & ThoughtEventPayload)
  | ({ type: 'tool_call'; toolCall: ToolCall } & ToolCallEventPayload)
  | ({ type: 'tool_call_update'; toolCallUpdate: ToolCall } & ToolCallUpdateEventPayload)
  | ({ type: 'plan' } & PlanEventPayload)
  | ({ type: 'usage' } & Omit<UsageEventPayload, 'used' | 'usage'> & {
      used?: number | null
      usage?: {
        totalTokens?: number
        total_tokens?: number
        inputTokens?: number
        outputTokens?: number
        [key: string]: unknown
      }
    })
  | ({ type: 'gen_rate' } & GenRateEventPayload)
  | ({ type: 'busy' } & BusyEventPayload)
  | ({ type: 'done' } & DoneEventPayload)
  | ({ type: 'cancelled' } & CancelledEventPayload)
  | ({ type: 'turn_completed' } & TurnCompletedEventPayload)
  | ({ type: 'error' } & ErrorEventPayload)
  | ({ type: 'status' } & StatusEventPayload)
  /** Local-only signal. A fresh hello restores the catalog on reconnect. */
  | { type: 'local_sse_disconnected' }
  /** hub WS 连接状态（仅 hub 模式，localTransport 本地发出）。 */
  | { type: 'hub_conn'; online: boolean }
  | ({ type: 'log' } & LogEventPayload)
  | (PendingReq & { type: 'client_request'; msgSeq?: number; hostId?: string; gapReplay?: boolean })
  | ({ type: 'client_request_resolved' } & ClientRequestResolvedEventPayload)
  | ({ type: 'session_load_started' } & SessionLoadStartedEventPayload)
  | ({ type: 'session_load_finished' } & SessionLoadFinishedEventPayload)
  | ({ type: 'modes_update' } & ModesUpdateEventPayload)
  | ({ type: 'config_options_update' } & ConfigOptionsUpdateEventPayload)
  | {
      type: 'commands_update'
      hostId?: string
      runtimeId?: string
      cwd?: string
      commands: Command[]
      sessionId?: string
    }
  | {
      type: 'inbox_changed'
      sessionId?: string
      items?: InboxItem[]
    }
  | ({ type: 'session_info' } & SessionInfoEventPayload)
  | ({ type: 'model' } & ModelEventPayload)
  | ({ type: 'session_notification' } & SessionNotificationEventPayload)
  | ({ type: 'task_backgrounded' } & UpdateEventPayload)
  | ({ type: 'task_completed' } & UpdateEventPayload)
  | ({ type: 'background_tasks' } & BackgroundTasksEventPayload)
  | ({ type: 'hook_run_started' } & UpdateEventPayload)
  | ({ type: 'session_status' } & UpdateEventPayload)
  | ({ type: 'monitor_event' } & UpdateEventPayload)
  | {
      type: 'git_head_changed'
      sessionId?: string
      params?: Omit<GitHeadChangedParams, 'branch' | 'mainRepo'> & {
        branch?: string | null
        mainRepo?: string | null
      }
    }
  | ({ type: 'yolo_mode_changed' } & YoloModeChangedEventPayload)
  | ({ type: 'mcp_server_status' } & McpServerStatusEventPayload)
  | ({ type: 'mcp_tools_changed' } & ParamsEventPayload)
  | ({ type: 'mcp_servers_updated' } & ParamsEventPayload)
  | ({ type: 'mcp_init_progress' } & McpInitProgressEventPayload)
  | ({ type: 'mcp_elicit_complete' } & McpElicitCompleteEventPayload)
  | ({ type: 'sessions_changed' } & ParamsEventPayload)
  | ({ type: 'session_rewound' } & SessionRewoundEventPayload)
  | ({ type: 'permissions_reset' } & RuntimeParamsEventPayload)
  | ({ type: 'hosts_changed' } & ParamsEventPayload)
  | ({ type: 'subscribers_changed' } & SubscribersChangedEventPayload)
  | { type: 'prefs_changed'; params?: { prefs?: HubPrefsDoc } }
  | ({ type: 'resync' } & ResyncEventPayload)
  | ({ type: 'live_gap' } & LiveGapEventPayload)
  | ({ type: 'models_update' } & ParamsEventPayload)
  | ({ type: 'announcements_update' } & RuntimeParamsEventPayload)
  | ({ type: 'scheduled_task_created' } & ScheduledTaskCreatedEventPayload)
  | ({ type: 'scheduled_task_deleted' } & ScheduledTaskDeletedEventPayload)
  | {
      type: 'follow_ups'
      sessionId?: string
      params?: {
        response_id?: string
        responseId?: string
        suggestions?: Array<string | { label?: string; [k: string]: unknown }>
        follow_ups?: Array<string | { label?: string; [k: string]: unknown }>
        [k: string]: unknown
      }
    }
  | ({ type: 'queue_changed' } & ParamsEventPayload)
  | ({ type: 'session_interjection' } & ParamsEventPayload)
  | ({ type: 'ext_notification' } & ExtNotificationEventPayload)
  | ({ type: 'trimmed' } & TrimmedEventPayload)

// Status reads can arrive before the runtime handshake or through the guest projection.
export type HostStatus = SnapshotFields<Status> &
  Partial<Pick<GuestStatus, 'sessionState' | 'runtimeId' | 'awaitingInput' | 'pendingInput'>>

export type { PendingReq } from './session.payloads.generated'
