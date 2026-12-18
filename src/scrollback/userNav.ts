import type { ScrollEntry } from '../api/types'
import type { UserMessageNavItem } from '../components/session/UserMessageNav'
import { userMessagePreview } from '../format'
import { classifyUserPrompt } from '../store/chat/envelopeParse'

/**
 * 用户消息目录条目：全量（已加载 + 未加载）合并。
 *
 * - promptStarts + promptPreviews 齐全且等长（host 本地归一化路径）→ 全量
 *   目录：未加载轮用 host 预览（经 classifyUserPrompt 过滤隐藏 prompt：
 *   system-reminder / monitor events / 空文本，与滚动区渲染用的同一套规
 *   则，序号因此与渲染行一致）；已加载轮用渲染条目的文本。预览级过滤只有
 *   首行，隐藏判定均为首行前缀，结论与全文本一致；legacy 无 displayText
 *   的 cron prompt 首行是 <system-reminder>，会被误滤（极小概率的老日志
 *   形态，代价只是该轮不进目录）。
 * - 缺任一（旧 host / 透传路径）→ 退回只列已加载轮（今天的行为）。
 */
export function buildUserNavItems(
  entries: ScrollEntry[],
  promptStarts: number[] | undefined,
  promptPreviews: string[] | undefined,
): UserMessageNavItem[] {
  const loaded: UserMessageNavItem[] = []
  const bySeq = new Map<number, UserMessageNavItem>()
  let turn: UserMessageNavItem | undefined
  let nextPrompt = 0
  // 一轮可能在工具调用前后多次发言。取最后一条有正文的回答，跳过思考和工具。
  for (const e of entries) {
    // 被隐藏的提问没有 user 行，它的回答也不能算到上一轮。
    if (promptStarts && e.msgSeq != null) {
      while (nextPrompt < promptStarts.length && promptStarts[nextPrompt] <= e.msgSeq) {
        turn = undefined
        nextPrompt++
      }
    }
    if (e.kind === 'user') {
      turn = {
        id: e.id,
        seq: e.msgSeq,
        preview: userMessagePreview(e.text),
        turnIdx: loaded.length,
        loaded: true,
      }
      loaded.push(turn)
      if (e.msgSeq != null && !bySeq.has(e.msgSeq)) bySeq.set(e.msgSeq, turn)
    } else if (turn && e.kind === 'assistant' && (e.streaming || e.text.trim())) {
      turn.reply = e
    }
  }
  if (!promptStarts?.length || promptStarts.length !== promptPreviews?.length) return loaded

  const items: UserMessageNavItem[] = []
  for (const [i, seq] of promptStarts.entries()) {
    const item = bySeq.get(seq)
    if (item) {
      item.turnIdx = items.length
      items.push(item)
      continue
    }
    const preview = promptPreviews[i] ?? ''
    if (!classifyUserPrompt(preview)) continue
    items.push({
      id: `prompt:${seq}`,
      seq,
      preview: userMessagePreview(preview),
      turnIdx: items.length,
      loaded: false,
    })
  }
  // promptStarts 快照之后才出现的 live user 行补在末尾。
  const covered = new Set(items.map((it) => it.id))
  for (const item of loaded) {
    if (covered.has(item.id)) continue
    item.turnIdx = items.length
    items.push(item)
  }
  return items
}
