export type ContentBlock =
  | {
      type: 'text'
      text: string
      /**
       * Block-level `_meta` on the wire (TUI 同款键名，host 原样透传）。
       * `bash_command` = 直连 shell 命令（host 绕开模型直接执行），回放
       * 时 user chunk 靠它认回 `$` 行；`displayText` / `displayAsCron`
       * 是 cron / skill 的可见文案覆盖。
       */
      _meta?: Record<string, unknown>
    }
  | { type: 'image'; data: string; mimeType: string }
  | { type: string; [k: string]: unknown }



/** Per-session todo status (hub-persisted UI prefs; absence = no record). */
export type TodoStatus = 'todo' | 'completed'

/**
 * 单条偏好的 last-write-wins 记录（合并规则见 store/prefsEntries.ts）：
 * key 形如 `ws:<cwd>` / `se:<sessionId>` / `todo:<sessionId>` /
 * `fe:<field>`，`v` 是值（引脚 "1"、待办 "todo"|"completed"、
 * fe 偏好 "true"|"false"），`at` 是写入时刻（epoch ms），`site` 是写入端
 * 标识（同时钟下按它定序），`d` = 墓碑（该条目已被删除）。
 *
 * hub 与浏览器都以此为准，`HubPrefsDoc` 里那四个集合字段是它的投影，
 * 供渲染与排障读取。
 */
export type PrefsEntry = {
  v: string
  at: number
  site: string
  d?: boolean
}

export type PrefsEntries = Record<string, PrefsEntry>

/**
 * The FE's durable UI preferences for host conversations: pinned
 * workspaces (cwd paths), pinned sessions, per-session todo status, and
 * FE-side appearance prefs (fePrefs). Persisted by the hub
 * (GET/PUT /api/prefs, one shared doc in prefs.json); localStorage
 * mirrors it as the offline cache. Keys are sessionId/cwd only — session
 * ids are host-assigned UUIDs, so a doc is effectively per host
 * conversation without an explicit hostId scope.
 */
export type HubPrefsDoc = {
  /** 以下四项是 entries 的投影。 */
  pinnedWorkspaces?: string[]
  pinnedSessions?: string[]
  todos?: Record<string, TodoStatus>
  /** FE 前端偏好（无 host 对应项，如 scrollback 分组折叠）。 */
  fePrefs?: FePrefsDoc
  /** 真相源：按条目的 LWW 集合（含删除墓碑）。 */
  entries?: PrefsEntries
}

/**
 * FE 前端偏好，随 prefs 文档跨端同步（与置顶/待办同一条 hub 通道）。
 * 缺省字段 = 默认值，字段可扩展。
 */
export type FePrefsDoc = {
  /** 精简回放（历史只裁工具正文）。缺省 = 未显式选过 = 按部署模式取默认。 */
  liteReplay?: boolean
  /** 发起新对话自动设置为待办（默认 false）。 */
  autoTodoNewSession?: boolean
  /** 侧栏目录分组名显示完整 cwd；缺省 false = 最后两段短名。 */
  workspaceFullPath?: boolean
  /** 滚动区新 entry 块淡入；缺省 true = 半透明平滑出现。 */
  entryFadeIn?: boolean
  /** 流式思考和回答正文的新增文本半透明淡入；缺省 true。 */
  streamTextSmooth?: boolean
  /** 条目正文展开/收起、弹窗入场过渡；缺省 true。 */
  uiMotion?: boolean
  /** 思考活动区可见行数（1–20）；缺省 4。 */
  thoughtLines?: number
  toolDensityRank?: number
  pageFlipOnSend?: boolean
  steerFollowUps?: boolean
  questionTimeoutEnabled?: boolean
  questionTimeoutSecs?: number
}



/** Toast 提示类型 */
export type ToastType = 'info' | 'success' | 'warning' | 'error'

/** One completion toast (ToastStack) — session finished while away. */
export type Toast = {
  id: string
  text: string
  type?: ToastType
  /** Auto-dismiss window in ms. Absent → ToastStack default (3s). */
  durationMs?: number
}

