import type { ContentBlock } from '../api/types'
import type { AskQuestion } from '../api/types/events'

export const MAX_NOTIFY_BODY_LEN = 180
export const MAX_NOTIFY_CONTEXT_LEN = 48

export function truncateNotifyText(text: string | undefined, maxLen = MAX_NOTIFY_BODY_LEN): string {
  if (!text) return ''
  const collapsed = text.trim().replace(/\s+/g, ' ')
  if (!collapsed) return ''
  const chars = Array.from(collapsed)
  if (maxLen <= 0 || chars.length <= maxLen) return collapsed
  return chars.slice(0, maxLen - 1).join('') + '…'
}

export function repoBaseName(cwd: string | undefined): string {
  const cleaned = (cwd ?? '').trim().replace(/[/\\]+$/, '')
  if (!cleaned) return ''
  const idx = Math.max(cleaned.lastIndexOf('/'), cleaned.lastIndexOf('\\'))
  return (idx >= 0 ? cleaned.slice(idx + 1) : cleaned).trim()
}

export function formatNotifyContext(opts: {
  hostName?: string
  cwd?: string
  fallback?: string
}): string {
  const host = (opts.hostName ?? '').trim()
  const dir = repoBaseName(opts.cwd)
  if (host && dir) return `${host} · ${dir}`
  if (host) return host
  if (dir) return dir
  return (opts.fallback ?? '').trim() || 'Capri'
}

function isRedundantContext(primary: string, ctx: string): boolean {
  const p = primary.endsWith('…') ? primary.slice(0, -1) : primary
  const c = ctx.endsWith('…') ? ctx.slice(0, -1) : ctx
  if (!p || !c) return true
  return p === c || p.startsWith(c) || c.startsWith(p)
}

/**
 * 第一行始终呈现当前最需要用户看清的核心信息（如本轮 Prompt、待审批命令、错误原因、后台任务），
 * 第二行仅在能补充非重复上下文时附带简短来源（如「会话：…」或「当前：…」）。
 */
export function formatNotifyBody(
  primary: string | undefined,
  contextPrefix: string,
  contextText?: string,
): string {
  const main = truncateNotifyText(primary, MAX_NOTIFY_BODY_LEN)
  const ctx = truncateNotifyText(contextText, MAX_NOTIFY_CONTEXT_LEN)
  if (main && ctx) {
    if (isRedundantContext(main, ctx)) return main
    return contextPrefix ? `${main}\n${contextPrefix}${ctx}` : `${main}\n${ctx}`
  }
  return main || ctx
}

export function secondaryPromptOrSession(
  turnPrompt?: string,
  sessionTitle?: string,
): { prefix: string; text: string } {
  const prompt = (turnPrompt ?? '').trim()
  if (prompt) return { prefix: '当前：', text: prompt }
  const title = (sessionTitle ?? '').trim()
  if (title) return { prefix: '会话：', text: title }
  return { prefix: '', text: '' }
}

export function clientRequestTitleSuffix(kind?: string): string {
  switch (kind) {
    case 'plan':
      return '方案待确认'
    case 'diff_review':
      return '改动待审查'
    case 'ask_user_question':
    case 'question':
    case 'questions':
    case 'select':
    case 'input':
    case 'editor':
      return '需要回复'
    default:
      return '需要审批'
  }
}

function describeToolCall(tc: Record<string, unknown>): string {
  const title = typeof tc.title === 'string' ? tc.title.trim() : ''
  const rawInput = tc.rawInput && typeof tc.rawInput === 'object'
    ? (tc.rawInput as Record<string, unknown>)
    : undefined
  let hint = ''
  if (rawInput) {
    for (const key of ['command', 'cmd', 'path', 'file_path', 'filePath', 'url']) {
      const value = rawInput[key]
      if (typeof value === 'string' && value.trim()) {
        hint = value.trim()
        break
      }
    }
  }
  if (title && hint) {
    return truncateNotifyText(title.includes(hint) ? title : `${title}: ${hint}`)
  }
  return truncateNotifyText(title || hint)
}

export function describeClientRequest(
  kind?: string,
  params?: Record<string, unknown>,
): string {
  if (params) {
    if (params.toolCall && typeof params.toolCall === 'object') {
      const desc = describeToolCall(params.toolCall as Record<string, unknown>)
      if (desc) return desc
    }
    const questions = params.questions as AskQuestion[] | undefined
    if (Array.isArray(questions) && questions.length > 0) {
      const q = typeof questions[0]?.question === 'string' ? questions[0].question.trim() : ''
      if (q) return truncateNotifyText(q)
    }
    for (const key of ['title', 'message', 'prompt']) {
      const value = params[key]
      if (typeof value === 'string' && value.trim()) return truncateNotifyText(value)
    }
    const opts = (params.options ?? questions?.[0]?.options) as
      | { name?: string; label?: string }[]
      | undefined
    if (Array.isArray(opts) && opts.length > 0) {
      const names = opts
        .map((o) => (o?.name || o?.label || '').trim())
        .filter(Boolean)
        .slice(0, 2)
      if (names.length > 0) return truncateNotifyText(names.join(' / '))
    }
  }
  switch (kind) {
    case 'plan':
      return '请查看待确认的执行方案'
    case 'diff_review':
      return '请审查待确认的代码改动'
    case 'ask_user_question':
    case 'question':
    case 'questions':
    case 'select':
    case 'input':
    case 'editor':
      return '请查看待回复的问题'
    default:
      return '请查看待审批请求'
  }
}

export function blocksPromptSummary(blocks?: ContentBlock[], fallbackText?: string): string {
  const parts: string[] = []
  let hasImage = false
  if (Array.isArray(blocks)) {
    for (const b of blocks) {
      if (!b || typeof b !== 'object') continue
      if (b.type === 'image') {
        hasImage = true
        continue
      }
      if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
        parts.push(b.text)
      }
    }
  }
  if (parts.length > 0) return truncateNotifyText(parts.join(' '))
  if (fallbackText && fallbackText.trim()) return truncateNotifyText(fallbackText)
  return hasImage ? '[图片]' : ''
}

// ── 本端回合 Prompt 缓存（兜底旧 Host 未带 promptText 场景）────────────

type CachedPrompt = { text: string; authoritative: boolean }
type LastPromptEntry = { promptId: string; text: string; chunkOpen: boolean }

const PROMPT_CACHE_CAP = 512
const promptByKey = new Map<string, CachedPrompt>()
const lastPromptBySession = new Map<string, LastPromptEntry>()

function hostSlot(hostId?: string): string {
  return hostId || 'local'
}

function setBounded<K, V>(map: Map<K, V>, key: K, value: V): void {
  if (map.has(key)) map.delete(key)
  else if (map.size >= PROMPT_CACHE_CAP) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) map.delete(oldest)
  }
  map.set(key, value)
}

export function recordLocalTurnPrompt(
  hostId: string | undefined,
  sessionId: string | undefined,
  promptId: string | undefined,
  text: string | undefined,
  authoritative = true,
): void {
  const clean = truncateNotifyText(text)
  if (!sessionId || !clean) return
  const skey = `${hostSlot(hostId)}\0${sessionId}`
  const pid = (promptId ?? '').trim()
  setBounded(lastPromptBySession, skey, { promptId: pid, text: clean, chunkOpen: false })
  if (pid) {
    setBounded(promptByKey, `${skey}\0${pid}`, { text: clean, authoritative })
  }
}

export function appendChunkTurnPrompt(
  hostId: string | undefined,
  sessionId: string | undefined,
  promptId: string | undefined,
  text: string | undefined,
): void {
  let clean = truncateNotifyText(text)
  if (!sessionId || !clean) return
  const skey = `${hostSlot(hostId)}\0${sessionId}`
  const pid = (promptId ?? '').trim()
  if (pid) {
    const pkey = `${skey}\0${pid}`
    const cur = promptByKey.get(pkey)
    if (cur) {
      if (cur.authoritative) return
      clean = truncateNotifyText(`${cur.text} ${clean}`)
    }
    setBounded(promptByKey, pkey, { text: clean, authoritative: false })
    setBounded(lastPromptBySession, skey, { promptId: pid, text: clean, chunkOpen: true })
    return
  }
  const cur = lastPromptBySession.get(skey)
  if (cur && cur.chunkOpen && !cur.promptId) {
    clean = truncateNotifyText(`${cur.text} ${clean}`)
  }
  setBounded(lastPromptBySession, skey, { promptId: '', text: clean, chunkOpen: true })
}

export function closeChunkTurnPrompt(
  hostId: string | undefined,
  sessionId: string | undefined,
): void {
  if (!sessionId) return
  const skey = `${hostSlot(hostId)}\0${sessionId}`
  const cur = lastPromptBySession.get(skey)
  if (cur && cur.chunkOpen) {
    lastPromptBySession.set(skey, { ...cur, chunkOpen: false })
  }
}

export function resolveRecordedTurnPrompt(
  hostId: string | undefined,
  sessionId: string | undefined,
  promptId?: string,
): string {
  if (!sessionId) return ''
  const skey = `${hostSlot(hostId)}\0${sessionId}`
  const pid = (promptId ?? '').trim()
  if (pid) {
    const exact = promptByKey.get(`${skey}\0${pid}`)
    if (exact?.text) return exact.text
  }
  const last = lastPromptBySession.get(skey)
  if (!last?.text) return ''
  // 已有明确且不同的 promptId 时，绝不拿上一轮的 Prompt 顶替本轮。
  if (pid && last.promptId && last.promptId !== pid) return ''
  return last.text
}

export function clearRecordedTurnPromptsForTest(): void {
  promptByKey.clear()
  lastPromptBySession.clear()
}

