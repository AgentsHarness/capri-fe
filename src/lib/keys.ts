/**
 * localStorage key 注册表——浏览器持久化命名的唯一来源。
 *
 * 约定：一律 `capri-fe.<camelCase>`。历史上并存过四种写法
 * （`acpfe.<x>`、`capri-fe-<x>`、`acp-fe-<x>`、`acp-fe.<x>`），
 * 现已全部收敛，旧名进 LEGACY_KEYS / DEAD_KEYS 由启动时的一次性迁移处理。
 *
 * 改名规则：新增 key 只认本表；要改已有 key 的名字，必须同时往
 * LEGACY_KEYS 加一条「旧 → 新」，否则用户本地数据当场蒸发
 * （主题被重置、host 选择丢失、被踢回令牌门）。
 */

/** storage.ts 用到的最小存储句柄形状（与 lib/storage 的 KVStore 一致）。 */
type KVHandle = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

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

  // ── 界面偏好 ─────────────────────────────────────────────────
  theme: 'capri-fe.theme',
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

/**
 * 旧键 → 新键。启动首次访问存储时搬运一次（见 lib/storage 的 getStore）。
 * 语义：新键已有值则以新键为准，旧键直接丢弃；新键为空才搬值。
 */
export const LEGACY_KEYS: Record<string, string> = {
  // 更名提交 f39174a 只改了 token/host/theme 三个键，其余 acpfe.* 一直沿用
  'acpfe.modeFlags': KEY.modeFlags,
  'acpfe.planModes': KEY.planModes,
  'acpfe.lastAgentStartedAt': KEY.lastAgentStartedAt,
  'acpfe.permissionReseededFor': KEY.permissionReseededFor,
  'acpfe.historyPins': KEY.historyPins,
  'acpfe.historyPins.dirty': KEY.historyPinsDirty,
  'acpfe.historyView': KEY.historyView,
  'acpfe.multiline': KEY.multiline,
  'acpfe.slashRecency': KEY.slashRecency,
  'acpfe.promptHistory': KEY.promptHistory,
  'acpfe.confirmBeforeRewind': KEY.confirmBeforeRewind,
  'acpfe.cancelSubagentsOnTurnCancel': KEY.cancelSubagentsOnTurnCancel,
  'acpfe.defaultSelectedPermission': KEY.defaultSelectedPermission,

  // 分隔符收口：这两处当年用了短横，统一成点
  'capri-fe-token': KEY.hubToken,
  'capri-fe-workspace-mode': KEY.workspaceMode,

  // 初始提交（0df25fa）的前缀，8/14 之后代码不再读写
  'acp-fe.theme': KEY.theme,
  'acp-fe.host': KEY.host,
}

/**
 * 无新键对应的历史残留，直接清除。
 *
 * `acp-fe-token` 不参与搬运：那是权限模式尚未拆分 hub/host 两槽时代的唯一
 * 令牌键，值既可能是 hub 门禁密钥也可能是某台 host 的 FE_TOKEN，猜错会把
 * 人踢到令牌门外，所以只删不搬。`acpfe.lastViewedAt` 的读写代码已删。
 *
 * `historyPins.synced / ver / ops` 是旧「整份快照」同步协议的三件副产物
 * （已同步指纹、hub 版本号、待重放操作队列），条目模型不需要它们；两个
 * 前缀都清，因为历史上它们曾被从 acpfe.* 搬到 capri-fe.*。
 */
export const DEAD_KEYS: string[] = [
  'capri-fe.agentDefaults',
  'acp-fe-token',
  'acpfe.lastViewedAt',
  'acpfe.historyPins.synced',
  'acpfe.historyPins.ver',
  'acpfe.historyPins.ops',
  'capri-fe.historyPins.synced',
  'capri-fe.historyPins.ver',
  'capri-fe.historyPins.ops',
]

/**
 * 一次性把 LEGACY_KEYS 搬到新名、清掉 DEAD_KEYS。
 *
 * 幂等：搬完旧键即消失，二次调用是空操作。整体 try/catch——存储不可用
 * （无痕/配额）时静默跳过，读写路径照常工作。
 */
export function migrateStorageKeys(store: KVHandle): void {
  try {
    for (const [legacy, current] of Object.entries(LEGACY_KEYS)) {
      if (legacy === current) continue
      const raw = store.getItem(legacy)
      if (raw === null) continue
      if (store.getItem(current) === null) store.setItem(current, raw)
      store.removeItem(legacy)
    }
    for (const dead of DEAD_KEYS) store.removeItem(dead)
  } catch {
    /* 静默降级 */
  }
}
