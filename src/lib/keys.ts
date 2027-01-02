/**
 * localStorage key 注册表——浏览器持久化命名的唯一来源。
 * 统一使用 `capri-fe.<camelCase>` 前缀。
 */

export const KEY = {
  // ── 连接与凭据 ────────────────────────────────────────────────
  /** 公网 hub 的门禁密钥（管理员）。 */
  hubToken: 'capri-fe.token',
  /** 访客令牌（只读分享）。与管理员密钥分开存，切换身份互不覆盖。 */
  guestToken: 'capri-fe.guestToken',
  /** hostId → 该机 FE_TOKEN（仅浏览器直连本机端口时出示）。 */
  hostTokens: 'capri-fe.hostTokens',
  /** hostId → 'direct' | 'relay' 通路覆盖。 */
  routeChoice: 'capri-fe.routeChoice',
  /** 最近一次连过的 hub 地址。 */
  hubUrl: 'capri-fe.hubUrl',
  /** 上次选中的 host。 */
  host: 'capri-fe.host',
  draft: 'capri-fe.draft.',
  delivery: 'capri-fe.delivery.',

  /** 界面偏好 */
  theme: 'capri-fe.theme',
  /** 浏览器与 ntfy 共享的通知偏好缓存。 */
  notifications: 'capri-fe.notifications',
  /** 会话列表展示模式：'recent' | 'full'。 */
  workspaceMode: 'capri-fe.workspaceMode',
  /** 历史侧边栏视图模式。 */
  historyView: 'capri-fe.historyView',
  /** 会话列表的粘性排序锚（sessionId → epoch ms），见 store/historyOrder.ts。 */
  historyOrder: 'capri-fe.historyOrder',
  /** 用户手动折叠/展开过的会话列表分组（组 key → 是否收起）。 */
  historyGroupCollapse: 'capri-fe.historyGroupCollapse',
  /** /multiline 输入模式。 */
  multiline: 'capri-fe.multiline',
  /** 取消一轮时是否连带停掉子代理。 */
  cancelSubagentsOnTurnCancel: 'capri-fe.cancelSubagentsOnTurnCancel',
  /** rewind 前是否需要确认。 */
  confirmBeforeRewind: 'capri-fe.confirmBeforeRewind',
  /** 审批弹窗默认选中的权限项。 */
  defaultSelectedPermission: 'capri-fe.defaultSelectedPermission',
  /** Git 面板历史 tab 的列宽（px，{author,date,hash}）。 */
  gitLogColWidths: 'capri-fe.gitLogColWidths',
  /** 桌面会话侧边栏宽度（px，拖拽右缘调整）。 */
  sidebarWidth: 'capri-fe.sidebarWidth',
  mobilePanePosition: 'capri-fe.mobilePanePosition',

  // ── 会话/权限状态 ────────────────────────────────────────────
  /** 全局权限模式（permissionMode / confirmedAsk；旧记录含 yolo/auto）。 */
  modeFlags: 'capri-fe.modeFlags',
  /** sessionId → plan 模式副本。 */
  planModes: 'capri-fe.planModes',
  /** 上次见到的 agent 启动时间戳，用于识别 host 重启。 */
  lastAgentStartedAt: 'capri-fe.lastAgentStartedAt',
  /** 已针对其重播种过权限模式的 agent 实例标识。 */
  permissionReseededFor: 'capri-fe.permissionReseededFor',
  /** 工作目录/会话置顶与待办：条目化后的离线缓存（{v:3, entries}）。 */
  historyPins: 'capri-fe.historyPins',
  /** 有尚未被 hub 确认接受的本地改动（现仅用于安排重试）。 */
  historyPinsDirty: 'capri-fe.historyPins.dirty',
  /** 本浏览器源标识（条目同分时的定序裁决），见 store/prefsEntries.ts。 */
  historyPinsSite: 'capri-fe.historyPins.site',

  // ── 输入历史 ─────────────────────────────────────────────────
  /** composer 上行历史。 */
  promptHistory: 'capri-fe.promptHistory',
  /** 斜杠命令最近使用度。 */
  slashRecency: 'capri-fe.slashRecency',
} as const
