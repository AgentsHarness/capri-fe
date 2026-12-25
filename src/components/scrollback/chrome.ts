import type { ScrollEntry } from '../../api/types'
import type { BulletPaint } from '../../theme/accents'

/** 迷你 scrollback（子代理弹窗）注入的局部动作。缺省取主 store 动作——
 *  主 scrollback 行为不变；mini 条目不在主 entries 里，折叠/选中/查看器
 *  用组件内局部状态（任务 1：弹窗复用主渲染体系、不接主 store 选择器）。 */
export type EntryViewActions = {
  /** 工具行折叠切换（默认主 store toggleTool）。 */
  toggleTool?: (id: string) => void
  /** 思考行折叠切换（默认主 store toggleThought）。 */
  toggleThought?: (id: string) => void
  /** 用户行折叠切换（默认主 store toggleUser）。 */
  toggleUser?: (id: string) => void
  /** btw 区块折叠切换（默认主 store toggleBtw）。 */
  toggleBtw?: (id: string) => void
  /** recap 段落折叠（默认主 store toggleSessionEvent）。 */
  toggleSessionEvent?: (id: string) => void
  /** 全文弹窗查看器（mini 点「查看」打开组件内局部 BlockBodyDialog——条目
   *  不在主 entries，主 viewer 查找不到；缺省主 store openViewer）。 */
  openViewer?: (id: string) => void
  /** 行选中（mini 局部选中；默认主 store selectEntry）。 */
  selectEntry?: (id: string) => void
  /** lite 裁掉的工具正文按需补全（默认主 store entries；mini 补本子代理视图）。 */
  fillToolBodies?: (id: string) => void
}

export type EntryViewProps = {
  e: ScrollEntry
  selected: boolean
  showActionsByDefault?: boolean
  pendingFreeze: boolean
  now: number
  dense?: boolean
  denseNext?: boolean
  densePrev?: boolean
  inGroup?: boolean
  /** 迷你 scrollback 局部动作（见 EntryViewActions）。 */
  actions?: EntryViewActions
  /**
   * 迷你 scrollback（子代理弹窗）：隐藏会话级动作（fork）。主 scrollback
   * 现在也会传局部折叠覆盖 actions，必须显式给 false 才不丢 fork。
   * 缺省回退到「有 actions 即迷你」的旧判断。
   */
  mini?: boolean
  /**
   * 折叠覆盖（渲染前合并进条目，不写回 store）：
   *  - 迷你 scrollback 用局部展开/选中状态；
   *  - 主 scrollback 用它给新块预览窗口内的工具套默认展开（见
   *    scrollback/groupPreview.ts）。
   */
  patch?: Partial<ScrollEntry>
  /**
   * 相邻独立 image 行的组级 gallery 点击回调（主 scrollback 聚合容器
   * 传入；稳定引用由调用方保证）。缺省 → ImageEntry 自己打开单图 lightbox。
   */
  onOpenImage?: (entryId: string) => void
  /** 关闭本行的 hover/选中框（图片画廊组：框由组容器统一绘制）。 */
  noFrame?: boolean
  /** 新出现的块播放半透明淡入（主 scrollback 的实时 append；mini 不传）。 */
  enter?: boolean
  /**
   * 流式正文首帧是否淡入（缺省 true）。收口退出快照传 false：它接住
   * 收口前的正文，整块重新淡入会先暗一帧再消失。
   */
  revealStreamInitial?: boolean
  /** 流式正文完全落定的时刻（streamClockNow 时钟）；退出快照据此延后收起。 */
  onStreamSettledAt?: (at: number) => void
  /**
   * 本行是主 scrollback 画廊组的一员：缩略图按条目盒宽度铺满并裁切
   * （cover），而不是按内容比例缩小留白。缺省（迷你 scrollback 等）
   * 保持原比例缩略图。
   */
  galleryItem?: boolean
  /**
   * 主 scrollback 的合并流式滚动固定：流式思考期间挂到思考 body 元素上，
   * 由父组件统一固定（每帧一次布局读写）；迷你 scrollback 不传 → 条目
   * 自己固定。恒为稳定引用（useRef 对象），memo 比较只做引用相等。
   */
  streamBodyRef?: { current: HTMLDivElement | null }
  /**
   * 访客只读壳：隐藏行内写操作入口（subagent cancel、bg_task kill、
   * assistant fork、error 重启）。折叠 / 查看器 / 图片预览照旧。
   * 迷你 scrollback 由父组件透传（弹窗里的写入口同样要藏）。
   */
  readonly?: boolean
  /** 父层传入时跳过行内 liveStream 订阅（仅当前流式行订阅文本增量）。 */
  isLive?: boolean
  /** 父层传入时跳过行内 cwd 订阅。 */
  cwd?: string
}

/** Shared chrome handed to per-kind entry renderers. */
export type EntryChrome = {
  shell: {
    e: ScrollEntry
    selected: boolean
    hovered: boolean
    onHover: (h: boolean) => void
    onSelect: () => void
    pendingFreeze: boolean
    now: number
    dense: boolean
    denseNext: boolean
    densePrev: boolean
    inGroup: boolean
    /** 关闭本行的 hover/选中框（图片画廊组：框由组容器统一绘制）。 */
    noFrame?: boolean
    /** 新出现的块播放半透明淡入（主 scrollback 的实时 append）。 */
    enter?: boolean
    /** 整块单击折叠；缺省则单击只选中。 */
    onFold?: () => void
  }
  bullet: BulletPaint
  caret: string | null
  bulletGlyph: string | undefined
  rowBtn: string
  openViewer: (id: string) => void
  toggleTool: (id: string) => void
  /**
   * lite 裁掉的工具正文按需补全（缺省 = 未接线：占位行只读不重试）。
   * mini 时间线传子代理视图版——条目不在主 entries 里。
   */
  fillToolBodies?: (id: string) => void
  toggleThought: (id: string) => void
  toggleUser: (id: string) => void
  toggleBtw: (id: string) => void
  /** 返回 Promise：行内 `[cancel]` / `[kill]` 的转圈覆盖到请求有结果。 */
  cancelSubagent: (id: string) => Promise<void> | void
  killTask: (id: string, opts?: { notifyAgent?: boolean }) => Promise<void> | void
  liveText: string | undefined
  thoughtText: string | undefined
  /** 流式正文首帧是否淡入；收口退出快照传 false，接住当前正文不再重新淡入。 */
  revealStreamInitial?: boolean
  /** 流式正文完全落定的时刻（streamClockNow 时钟）；退出快照据此延后收起。 */
  onStreamSettledAt?: (at: number) => void
  bodyRef: { current: HTMLDivElement | null }
  /**
   * 相邻图片画廊：主 scrollback 聚合连续的独立 image 行后传入——点击
   * 某张图打开组级 lightbox（按 entry id 定位组内索引）。缺省（迷你
   * scrollback）由 ImageEntry 打开单图 lightbox。
   */
  onOpenImage?: (entryId: string) => void
  /** 本行参与主 scrollback 的连续图片画廊：ImageEntry 铺满条目盒并裁切
   *  （见 EntryViewProps.galleryItem）。 */
  galleryItem?: boolean
  /** 迷你 scrollback（子代理弹窗）：消息操作行隐藏会话级动作（fork）。 */
  inMini: boolean
  /**
   * 访客只读壳：隐藏所有写操作入口（cancel / kill / fork / 重启），
   * 保留折叠、查看器与只读补全。迷你 scrollback 继承主视图的取值。
   */
  readonly?: boolean
  /** 会话工作目录（historyCwd ?? cwd）——工具行路径按 surface 打印时用作
   *  相对基准（TUI path_for_tool_surface 的 cwd）。 */
  cwd?: string
}
