import type { HistoryDetail, UpdatesResponse } from './session.payloads.generated'

/**
 * 历史分页（POST /api/session-updates）的投影档位与能力回显——三端
 * （agent / capri-host / 本 FE）逐字对齐的共享契约，字段名与取值不得改。
 */

/**
 * 请求侧 `detail`：
 * - `full` / 缺省 / 未知值 → 今天的行为，信封逐字节原样（默认）
 * - `lite` → 只裁工具正文（host 侧 lite 投影）
 * - `meta` → 不回 `updates` 键，只回 totalCount / hasMore / promptStarts（+ projected）
 */
export type SessionHistoryDetail = HistoryDetail

/**
 * 响应侧 `projected` 仅在投影生效时返回。原生透传的完整页可省略。
 */
export type SessionHistoryProjected = Exclude<HistoryDetail, 'full'>

/**
 * host lite 投影打在信封 `params.update._meta.lite` 上的标记：被裁掉的
 * 字节数与被裁字段路径。放在 `_meta` 是有意的——FE 的工具去重键函数
 * （`toolReplayPayload`）会 delete `_meta`，标记因此不参与去重。
 */
export type LiteProjectionMark = {
  omitted: number
  fields?: string[]
  /** 合成掉的最后一条信封 msgSeq（补全窗口右端）。缺省 = 本封 msgSeq。 */
  msgSeqEnd?: number
}

/**
 * POST /api/session-updates 的响应（信封页 + 锚点 + 投影回显）。
 * `updates` 在 meta 档下由 host 直接省略（不是空数组——空数组会被 FE
 * 当成「无历史」）。
 */
export type SessionHistoryPage = Partial<Omit<UpdatesResponse, 'projected'>> & {
  projected?: SessionHistoryProjected
}
