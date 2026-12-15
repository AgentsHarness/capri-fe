import type { ActivityProcess, Info, Usage } from './session.payloads.generated'

export type HostInfo = {
  upgradeRequired?: boolean
  hostId: string
  hostName: string
  online: boolean
  ready?: boolean
  /** Hub registry realtime flag: any session has a turn in flight. */
  busy?: boolean
  /** Hub registry realtime flag: agent process has not finished booting. */
  booting?: boolean
  /** Hub registry realtime count: pending client requests (permits / questions). */
  pendingCount?: number
  local?: boolean
  /**
   * How long ago the hub last received a frame from this host, measured on
   * the hub clock. Use this for heartbeat freshness; comparing any host
   * timestamp with the browser clock misreads clock skew as a dead host.
   */
  lastSeenAgeMs?: number
  /**
   * Host's local HTTP listen port (hub registry). Remote FE probes
   * `http://127.0.0.1:<port>` for a same-machine shortcut.
   */
  port?: number
}

/** Per-session todo status (hub-persisted UI prefs; absence = no record). */


export type SessionInfo = {
  runtimeId?: string
  sessionId: string
  cwd?: string
  title?: string
  /**
   * 最后一轮动作摘要（与 `WorkspaceSummary.lastTurnSummary` 同义）：
   * roster 行在会话摘要刷新后带上，live 更新走 `last_turn_summary`
   * 事件写进本行（见 store/chat/sessionIdentity.ts）。缺失时侧边栏
   * 副行不显示。
   */
  lastTurnSummary?: string
  updatedAt?: string
  meta?: unknown
  /**
   * Host-side live state (multi-session dashboard): derived by capri-host
   * from in-flight turns (active) + pending client requests (awaiting).
   */
  status?: {
    state: 'active' | 'awaiting' | 'idle'
    busy?: boolean
    awaitingInput?: boolean
    lastActiveAt?: number
  }
  /**
   * [bg] badge census — host scan of the session's persisted updates:
   * hasTasks (any task/scheduled event), bgCount (task_backgrounded
   * events), bgRunning (backgrounded without a completion in the file
   * AND whose output log was written recently — liveness-probed).
   */
  hasTasks?: boolean
  bgCount?: number
  bgRunning?: number
  /**
   * Persisted reasoning effort when the roster row carries it (agent
   * `session/list` rows usually don't — the workspace summary does; the
   * sidebar projection fills it from there).
   */
  reasoningEffort?: string
}

/**
 * One session summary row from POST /api/session-summaries/workspace-list
 * (x.ai/session_summaries/workspace_list). The wire is snake_case
 * (info.id / info.cwd / session_summary / last_active_at / updated_at /
 * num_messages / current_model_id) — normalized to camelCase by LocalTransport.
 */
export type WorkspaceSummary = {
  sessionId: string
  runtimeId?: string
  cwd: string
  /** Display title (agent-backfilled session_summary; absent for untitled
   *  sessions — the list UI shows "New Chat" + a 12-char id prefix). */
  title?: string
  /**
   * 最后一轮动作摘要（agent 生成，wire `last_turn_summary`）——副行
   * 显示用：比整场会话标题（title）具体，是"上次干了什么"的即时代
   * 摘要。agent 未生成时缺失（副行不显示，不降级为时间）。
   */
  lastTurnSummary?: string
  /**
   * ISO activity time for display/sort (TUI: last_active_at ?? updated_at).
   * Not raw summary.updated_at — load/model metadata writes must not look
   * like new conversation activity.
   */
  updatedAt?: string
  currentModelId?: string
  /**
   * Persisted reasoning effort (agent summary `reasoning_effort`). The
   * load response models usually omit it (agent remaps the model id on
   * session/load), so this is the fallback that restores the user's
   * actual effort choice (e.g. max) instead of the mapped model's
   * default (e.g. low).
   */
  reasoningEffort?: string
  numMessages?: number
}

/** One workspace bucket: full cwd path → its session summaries. */
export type WorkspaceGroup = {
  cwd: string
  /** Display label (full cwd from the wire; short name via repoNameFromCwd). */
  label: string
  sessions: WorkspaceSummary[]
}

/** A task in the current runtime's live registry, shown in the top strip. */
export type TopTask = {
  taskId: string
  title: string
  command?: string
  isMonitor?: boolean
  /** Absolute path to the on-disk log. */
  outputFile?: string
}

/**
 * A process in /api/session/activity's detached list belongs to a previous
 * runtime process or another client. The UI can only show its status.
 */
export type DetachedTask = ActivityProcess & { outputFile?: string }

/**
 * One scheduled task (/loop) — TUI tasks pane "调度任务" section. Fed by
 * scheduled_task_created / fired / deleted (both the session_notification
 * tag carrier and the standalone SSE event path).
 */
export type ScheduledTask = {
  taskId: string
  prompt: string
  /** Loop cadence as displayed (e.g. "1h", "30m", "5s"). */
  interval: string
  /** Next fire time (ISO string or epoch seconds/ms — normalized at render). */
  nextFireAt?: string
}

export type {
  RewindPoint, RewindConflict, RewindResult as RewindExecuteResult, RewindMode, Stats as SessionStats,
} from './session.payloads.generated'

export type SessionInfoDetail = Omit<Info, 'state'> & { state?: SessionState['state'] }

/** One itemized context-usage row (skills listing, MCP server listing). */
export type ContextUsageCategory = {
  label: string
  tokens: number
  detail?: string
}

/**
 * Context usage breakdown — `x.ai/session/info` `data.context`
 * (ContextInfo, camelCase on the wire). Feeds the `/context` detail view
 * (TUI ContextInfoBlock): category bar, legend rows and the
 * auto-compact estimate.
 */
export type ContextInfoDetail = {
  usagePending?: boolean
  aggregateOnly?: boolean
  used: number
  total: number
  systemPromptTokens: number
  toolDefinitionsCount: number
  toolDefinitionsTokens: number
  compactionCount?: number
  turnCount: number
  toolCallCount: number
  messageCount: number
  /** Bytes/4 estimate of all non-system conversation items. */
  messageTokens: number
  freeTokens: number
  /** Pre-rounded (u8, clamped) usage percent — bar/urgency source. */
  usagePct: number
  /** Resolved auto-compact threshold (6-tier; default 85). */
  autoCompactThresholdPercent: number
  usageCategories: ContextUsageCategory[]
}

/**
 * `x.ai/session/info` response (agent-side SessionInfoResponse, camelCase,
 * `data` flattened) — the FULL session snapshot the TUI /session-info and
 * /context are built from. Distinct from the host's thinner
 * POST /api/session-info (SessionInfoDetail).
 */
export type SessionInfoExt = {
  runtimeId?: string
  reasoningEffort?: string
  sessionId?: string
  cwd?: string
  model?: string
  modelDisplayName?: string
  resolvedModelId?: string
  /** Model checkpoint fingerprint (TUI "Model Hash" row). */
  modelFingerprint?: string
  /** Catalog opt-in — governs both Model Hash display and resolved-id exposure. */
  showModelFingerprint?: boolean
  apiBackend?: string
  /** Gateway chat conversation id（gateway 代理会话才有，TUI "Conversation ID" 行）。 */
  conversationId?: string
  agentName?: string
  turns?: number
  turnIndex?: number
  context?: ContextInfoDetail
}

/** One effort row from model `_meta.reasoningEfforts` (or built-in fallback). */


/**
 * Host-side live state of one session — POST /api/session-state
 * (host's acp.SessionState, camelCase serialization). The host tracks
 * Busy (in-flight turn) + AwaitingInput (permission / x.ai question
 * pending) and derives the dashboard classification; `state` is not
 * serialized by the host — the transport derives it from busy +
 * awaitingInput (kept optional for hosts that do ship it).
 */
export type SessionState = {
  sessionId: string
  cwd?: string
  title?: string
  updatedAt?: string
  busy: boolean
  awaitingInput: boolean
  lastActiveAt?: number
  createdAt?: number
  /** Dashboard classification: active / awaiting / idle. */
  state?: 'active' | 'awaiting' | 'idle'
}

/**
 * 访客只读视图的会话状态（hub 的 /api/status 附加字段）。
 *
 * 访客看不到 pendingRequests / roster——hub 会把它们整段删掉。它只告诉
 * 访客「你正在看的这个会话」在忙还是在等输入，等的是什么类别（不含
 * requestId / method / params）；真正的内容仍只在管理员那边。
 */
export type GuestSessionState = {
  /** 当前会话的分类（由 hub 按 roster 行 + pending 推导）。 */
  sessionState: 'active' | 'awaiting' | 'idle'
  /** 该会话是否有回合在跑（host 全局 busy 不算数）。 */
  busy: boolean
  /** 该会话是否卡在某个客户端请求上。 */
  awaitingInput: boolean
  /** 待处理请求的摘要；无请求时缺省。 */
  pendingInput?: {
    /**
     * 最老的那条请求的类别。访客永远拿不到 method 原文，只拿这个粗分类；
     * other = 前端/Hub 都不认识的类别（照样算「在等」，只是说不出是什么）。
     */
    kind: 'permission' | 'question' | 'questions' | 'input' | 'editor' | 'plan' | 'folder_trust' | 'diff_review' | 'mcp_elicit' | 'other'
    /** 该会话待处理请求条数。 */
    count: number
    /** 最早那条请求的到达时刻（unix ms，倒计时起点）。 */
    receivedAt?: number
  }
}

/** One branch row of x.ai/git/branches (rpc/git.rs GitBranch, camelCase). */


// Per-model native rows may omit counters. The UI normalizes the aggregate
// turn count separately from model totals.
export type SessionUsageModel = Partial<Omit<Usage, 'modelUsage' | 'turns' | 'cacheHitRate' | 'usageIsIncomplete'>>
export type SessionUsageData = SessionUsageModel & Pick<Usage, 'usageIsIncomplete'> & {
  modelUsage?: Record<string, SessionUsageModel>
  numTurns?: number
}

/**
 * One agent skill row from x.ai/skills/list (camelCase; the agent
 * registry carries a live `enabled` state — the host-side
 * GET /api/extensions scan does not). Parsed defensively.
 */
export type AgentSkill = {
  qualifiedName?: string
  argHint?: string
  userInvocable?: boolean
  name: string
  enabled?: boolean
  scope?: string
  description?: string
}

/**
 * One `x.ai/follow_ups` turn-end suggestion. Wire shape (TUI
 * FollowUpSuggestionParam, prost-derived snake_case): `{ label, … }` —
 * only the human-facing `label` is consumed; `properties` /
 * `tool_overrides` are ignored.
 */
export type FollowUp = {
  label: string
}

/** One completion toast (ToastStack) — session finished while away. */
