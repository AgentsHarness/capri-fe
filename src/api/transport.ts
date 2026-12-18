import type { AcpEvent } from './types'
import type { ExtensionHook, ExtensionPlugin, ExtensionSkill } from './types'


export type TransportHandler = (ev: AcpEvent) => void


/**
 * Turn-level failure from POST /api/prompt — the host answered (any HTTP
 * status) with an error envelope ({ok:false, error} or non-2xx). The host
 * is a relay: such failures are the AGENT's (e.g. the model API's 400
 * "Internal Error: …"), not a host outage — the store renders them as a
 * scrollback error row instead of flipping the connection to 'error'.
 * Network-level failures (fetch rejection — host unreachable) stay plain
 * Errors and keep the host-error treatment.
 */
export type AgentTurnKind = 'rejected' | 'unreachable'


export class AgentTurnError extends Error {
  /**
   * 'rejected' — agent 回复了 JSON-RPC 错误（进程活着，只是拒绝了回合）；
   * 'unreachable' — agent 不可达（host 返回 502：超时/写失败/boot 失败，
   * host 正在重启 agent）。
   */
  kind: AgentTurnKind
  /** HTTP 状态码（有则带上）——409 = mid-turn 竞态（渲染错误行）。 */
  status?: number
  code?: string
  constructor(kind: AgentTurnKind, message: string, status?: number, code?: string) {
    super(message)
    this.name = 'AgentTurnError'
    this.kind = kind
    if (status != null) this.status = status
    if (code) this.code = code
  }

  get delivery(): 'not_delivered' | 'unknown' | undefined {
    if (this.code === 'not_delivered' || this.code === 'idempotency_store_unavailable') {
      return 'not_delivered'
    }
    if (this.code === 'unknown' || this.code === 'idempotency_outcome_unknown' ||
        this.code === 'idempotency_in_progress' || this.code === 'idempotency_result_unavailable' ||
        this.status === 408 || (this.status != null && this.status >= 500)) {
      return 'unknown'
    }
  }
}


/** Thrown when the hub rejects the browser token (or none was sent). */
export class AccessTokenError extends Error {
  constructor(message = '需要有效的访问 token') {
    super(message)
    this.name = 'AccessTokenError'
  }
}

/** 连接模式：local = 同源 capri-host（SSE /events，无 ?host=，锁定本机）；hub = 跨源直连 hub（WS /ws/fe + ?host= + token）。 */
export type TransportMode = 'local' | 'hub'


export type McpResourceInfo = {
  name: string
  description?: string
  uri?: string
  uriTemplate?: string
}

/** One configured server or a registration visible on this session. */
export type McpListServer = {
  name: string
  authStatus?: string
  resources?: McpResourceInfo[]
  resourceTemplates?: McpResourceInfo[]
  resourceError?: string
  toolsError?: string
  /** Agent `displayName` — human label; `name` stays the stable id. */
  displayName?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  enabled?: boolean
  source?: string
  /** Agent `sourceLabel` — display overlay for `source` (e.g. "plugin: foo"). */
  sourceLabel?: string
  url?: string
  /** Agent-side HTTP transport type marker ("http" | "sse") for `[mcp_servers.*]` `type`. */
  type?: string
  headers?: Record<string, string>
  status?: string
  /** Session flags explaining WHY a server has no tools (agent wire
   *  `session.authRequired` / `session.setupRequired`; the agent omits
   *  them when false, so they are optional here). */
  authRequired?: boolean
  setupRequired?: boolean
  /** Agent-side tool count; present even when `tools` is not. */
  toolCount?: number
  /**
   * Tools of the server's live session (agent wire `session.tools`,
   * camelCase). Undefined = the wire carried no tool info (config-only
   * entry / older agent) — the panel degrades to 无工具信息.
   */
  tools?: McpToolInfo[]
}


/** One MCP tool row (mcps_modal.rs McpToolDetail — camelCase wire). */
export type McpToolInfo = {
  name: string
  inputSchema?: Record<string, unknown>
  displayName?: string
  description?: string
  enabled?: boolean
}


/** GET /api/extensions/grok/plugins — full payload (arrays always present, maybe empty). */
export type ExtensionsPayload = {
  hooks: ExtensionHook[]
  plugins: ExtensionPlugin[]
  skills: ExtensionSkill[]
}


/**
 * 会话中工具调用的显示密度，从详细到紧凑（读取 / 搜索 /
 * 列目录这类探查工具在每一档都折成 `Explored …` 组）：
 *  - detailed：显示编辑差异和命令输出；编辑段、命令段逐条显示；
 *  - compact-shells（diff focus）：显示编辑差异，命令收成一行；
 *  - compact-ungrouped（balanced）：编辑与命令都收成一行，探查类成组；
 *  - compact-grouped（grouped）：编辑段、命令段各自成组，不互相并组；
 *  - compact-all-grouped（compact，默认）：所有连续工具调用合成一组。
 */
export type ToolCallDensity =
  | 'detailed'
  | 'compact-shells'
  | 'compact-ungrouped'
  | 'compact-grouped'
  | 'compact-all-grouped'

export const TOOL_CALL_DENSITY_DEFAULT: ToolCallDensity = 'compact-all-grouped'

/** 档位序号存入前端偏好，顺序从详细到紧凑。 */
export const TOOL_CALL_DENSITY_CHOICES: {
  id: ToolCallDensity
  label: string
  desc: string
}[] = [
  {
    id: 'detailed',
    label: '详细',
    desc: '显示编辑差异和命令输出',
  },
  {
    id: 'compact-shells',
    label: '突出差异',
    desc: '显示编辑差异，命令收成一行',
  },
  {
    id: 'compact-ungrouped',
    label: '均衡',
    desc: '每次编辑和命令各占一行',
  },
  {
    id: 'compact-grouped',
    label: '分类合并',
    desc: '连续的编辑和命令按类型分组',
  },
  {
    id: 'compact-all-grouped',
    label: '紧凑（默认）',
    desc: '所有连续工具调用合并成一组',
  },
]

/**
 * GET / POST /api/extensions/grok/settings — every scalar config.toml table, keyed by its
 * TOML path (e.g. `subagents.toggle`). The host filters custom-model
 * definitions (`[model]` / `[model.<id>]`) out of the payload. `toolset`
 * carries [toolset.ask_user_question].timeout_enabled / timeout_secs (the
 * native question timeout) plus any raw toolset scalars.
 */
export type SettingsPayload = {
  /** Any other config.toml table, keyed by its TOML path. */
  [section: string]: unknown
  ui?: Record<string, unknown>
  session?: Record<string, unknown>
  models?: Record<string, unknown>
  cli?: Record<string, unknown>
  toolset?: {
    ask_user_question?: {
      /** 问答卡片超时是否武装；缺省 = true（agent 默认武装）。 */
      timeout_enabled?: boolean
      /** 超时秒数（正整数，host 校验 1–86400）；缺省 = 1800。 */
      timeout_secs?: number
      [key: string]: unknown
    }
    [key: string]: unknown
  }
}

export type SettingsPatch = {
  hunk_tracker_mode?: 'agent_only' | 'all_dirty' | 'off'
  remember_tool_approvals?: boolean
  permission_mode?: 'ask' | 'auto' | 'always-approve'
  /** TUI [ui].follow_up_behavior — 'steer' lets the agent promote queued
   *  follow-ups into mid-turn interjections at safe gaps. */
  follow_up_behavior?: 'queue' | 'steer'
  toolset?: {
    ask_user_question?: {
      timeout_enabled?: boolean
      timeout_secs?: number
    }
  }
}

/** RPC 模块可见的传输核心能力（LocalTransport 实现）。 */
export interface TransportCore {
  url(path: string): string
  /** 指向指定 host 的 URL（hub 中继）；非 hub 模式返回 null。 */
  urlForHost(hostId: string, path: string): string | null
  apiBase(): string
  /**
   * 置顶/待办文档的 origin。hub 模式返回远端 hub 地址（跨源直连 /
   * host 报的 HUB_URL），部署版与 hub 同源时回退到页面自身 origin；
   * local 模式返回空（置顶/待办仅存 localStorage）。
   */
  prefsOrigin(): string
  mode: TransportMode
  fetch(
    path: string,
    init?: RequestInit,
    opts?: {
      timeoutMs?: number
      signal?: AbortSignal
      hubLevel?: boolean
      forceRelay?: boolean
      /** 写操作幂等键（v3 relay）；只读请求不传。 */
      idempotencyKey?: string
    },
  ): Promise<Response>
}
