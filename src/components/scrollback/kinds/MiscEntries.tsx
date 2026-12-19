import { usePane } from '../../../hooks/usePane'
import { SideAction } from '../SideQuestions'
import { feature } from '../../../store/chat/extensions'
import { useState } from 'react'
import {
  BookOpen, ChevronDown, ChevronRight, CircleAlert, CornerDownLeft, FileText, Info,
  ListChecks, LoaderCircle, MessageCircleQuestion, SquareTerminal, TriangleAlert,
} from 'lucide-react'
import type { ScrollEntry } from '../../../api/types'
import { planTodos } from '../../../store/chat'
import { hostDisconnected } from '../../../store/chat/runtimes'
import { useFePrefs } from '../../../store/historyPins'
import { entryExpanded } from '../../../scrollback/entryState'
import { splitHookAnnotation } from '../../../scrollback/hookRuns'
import { Accents } from '../../../theme/accents'
import { Glyphs } from '../../../theme/glyphs'
import { AnimatedCollapse } from '../../ui/AnimatedCollapse'
import { Ansi } from '../../ui/Ansi'
import { ImageAttachment } from '../../ui/ImageAttachment'
import { useCodexTheme } from '../../../store/theme'
import { ZoomableImage } from '../../ui/ImageLightbox'
import { InlineAction } from '../../ui/InlineAction'
import { Markdown } from '../../ui/Markdown'
import { TodoMark } from '../todoMark'
import { Bullet, EntryShell, RowIcon } from '../EntryShell'
import { ViewButton } from '../ViewButton'
import type { EntryChrome } from '../chrome'

export function ImageEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'image' }>
  chrome: EntryChrome
}) {
  const { shell, onOpenImage, galleryItem } = chrome
  const codex = useCodexTheme()
  const onOpen = onOpenImage ? () => onOpenImage(e.id) : undefined
  // Standalone image entry (no open assistant / user row to attach to):
  // uniform thumbnail (h-24) — consecutive image rows are wrapped by
  // Scrollback in one bottom-aligned gallery. Hover/selected frame is the
  // entry's SelectionBox (scrollback-column width, constant) — no
  // thumbnail-level outline. Click opens the group lightbox via
  // onOpenImage (‹ › navigation); without a group (mini scrollback) the
  // shared lightbox previews this image alone.
  //
  // 画廊行（galleryItem）：缩略图固定 96×96、cover 裁切——同组每张同宽同高，
  // 不随原图比例变化。百分比上限在这里不可用——条目本身是 shrink-to-fit
  // 的 flex item，max-w-[45%] 会按条目自己的内容宽度解析，把缩略图压到
  // 不足半宽、上下留白、行间还拉出大小不等的空洞。其它位置（迷你
  // scrollback）父级宽度确定，保持按比例的缩略图。
  return (
    <EntryShell {...shell}>
      {codex ? <ImageAttachment image={e} onOpen={onOpen} /> : <ZoomableImage
        src={e.data}
        mimeType={e.mimeType}
        onOpen={onOpen}
        className={`h-24 rounded border border-gn-prompt-border ${
          galleryItem ? 'w-24 object-cover' : 'max-w-[45%] object-contain'
        }`}
      />}
    </EntryShell>
  )
}

export function ErrorEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'error' }>
  chrome: EntryChrome
}) {
  const { useChatStore } = usePane()
  const { shell, openViewer, readonly = false } = chrome
  const showView = shell.selected
  const restartAllowed = useChatStore(s => !!feature(s, 'restart'))
  const restartAgent = useChatStore((s) => s.restartAgent)
  const resend = useChatStore((s) => s.resendUndeliveredPrompt)
  const disconnected = useChatStore(hostDisconnected)
  const [restarting, setRestarting] = useState(false)
  /** 重发在飞：行内 `[重发]` 自己转圈（沿用原 promptId，不会重复执行）。 */
  const [resending, setResending] = useState(false)
  const onRestart = async () => {
    if (restarting) return
    setRestarting(true)
    try {
      await restartAgent()
    } finally {
      setRestarting(false)
    }
  }
  const onResend = async () => {
    if (resending) return
    setResending(true)
    try {
      await resend(e.retryUserId)
    } finally {
      setResending(false)
    }
  }
  return (
    <EntryShell {...shell}>
      <div className="flex items-start gap-1.5 py-0.5 text-[13px] leading-[1.35]">
        <Bullet color={Accents.error} glyph={Glyphs.ballotX} codexIcon={CircleAlert} />
        <div className="min-w-0 flex-1 whitespace-pre-wrap break-words" style={{ color: Accents.error }}>
          {e.text}
        </div>
        <ViewButton visible={showView} onOpen={() => openViewer(e.id)} />
        {restartAllowed && e.action === 'restart-agent' && !readonly && (
          // 传输级失败：agent 不可达，唯一恢复动作是重启——行内直接可点。
          <InlineAction
            label="重启"
            busyLabel="重启"
            busy={restarting}
            title="杀掉当前 agent 进程并重新启动（恢复上次会话）"
            disabled={restarting}
            onRun={() => void onRestart()}
          />
        )}
        {e.action === 'resend' && !readonly && (
          // 上行链路断开、消息停在 hub 中继表里：原样重发，沿用同一
          // promptId（host 侧去重，已受理也不会跑第二遍）。
          <InlineAction
            label="重发"
            busyLabel="重发"
            busy={resending}
            disabled={disconnected}
            title="使用原消息 ID 重试"
            onRun={() => void onResend()}
          />
        )}
      </div>
    </EntryShell>
  )
}

export function StatusEntry({
  e,
}: {
  e: Extract<ScrollEntry, { kind: 'status' }>
}) {
  // /session-info (and other multiline status payloads): render as a
  // read-only monospace text block — the TUI pushes a plain text block
  // into the scrollback. Single-line status rows keep the centered dim
  // one-liner.
  if (e.text.includes('\n')) {
    return (
      <div
        data-entry-id={e.id}
        data-entry-kind="status"
        className="px-4 py-1.5 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap break-words text-gn-muted"
      >
        {e.text}
      </div>
    )
  }
  return (
    <div className="px-4 py-1 text-center text-[11px] text-gn-muted" data-entry-id={e.id} data-entry-kind="status">
      {e.text}
    </div>
  )
}

export function PlanEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'plan' }>
  chrome: EntryChrome
}) {
  const { shell, openViewer } = chrome
  const showView = shell.selected
  // TUI todo pane: plan updates render as a structured todo list
  // (status mark + content), not the raw wire JSON.
  const items = planTodos(e.entries).items
  const codex = useCodexTheme()
  return (
    <EntryShell {...shell}>
      <div className="gn-plan">
        <div className="mb-1 flex items-center gap-1">
          {codex && <RowIcon Icon={ListChecks} color={Accents.gray} />}
          <div className="gn-event-label text-[12px] font-bold" style={{ color: codex ? Accents.gray : Accents.plan }}>
            Plan
          </div>
          <ViewButton visible={showView} onOpen={() => openViewer(e.id)} />
        </div>
        {items.length === 0 ? (
          <div className="text-[11px] text-gn-muted">（空计划）</div>
        ) : (
          <div className="space-y-[2px]">
            {items.map((t, i) => (
              <div key={t.id ?? i} className="flex items-start gap-2 text-[12.5px] leading-snug">
                <span className="mt-[1px] shrink-0 font-mono text-[11px]" aria-hidden>
                  <TodoMark status={t.status} />
                </span>
                <span
                  className={`min-w-0 flex-1 break-words ${
 t.status === 'completed' || t.status === 'cancelled'
                      ? 'text-gn-muted'
                      : 'text-gn-fg'
                  }`}
                >
                  {t.content}
                </span>
                {t.priority && (
                  <span className="shrink-0 text-[10px] text-gn-gutter">{t.priority}</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </EntryShell>
  )
}

/**
 * Session-event prose. The agent's hook annotations lead their sentence with a
 * `⚠` / `↩` character; those become the shared 16px icon column instead of a
 * font-dependent glyph, so the mark sits on the same track as the row bullets
 * and stays centred on the first line while the sentence wraps.
 */
function SessionEventText({
  text,
  warning,
}: {
  text: string
  warning?: boolean
}) {
  const color = warning ? Accents.warning : Accents.gray
  const { lead, text: body } = splitHookAnnotation(text)
  const span = (
    <span
      className="min-w-0 whitespace-pre-wrap break-words text-[12.5px]"
      style={{ color }}
    >
      {body}
    </span>
  )
  if (!lead) return span
  return (
    <span className="flex min-w-0 items-start gap-1.5 text-[12.5px] leading-[1.35]">
      <RowIcon
        Icon={lead === 'blocked' ? CornerDownLeft : TriangleAlert}
        color={color}
      />
      {span}
    </span>
  )
}

export function SessionEventEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'session_event' }>
  chrome: EntryChrome
}) {
  const { shell, bullet } = chrome
  const expanded = entryExpanded(e)
  const codex = useCodexTheme()
  // Recap events are two-part (TUI session_event recap_output): bold
  // "Recap" header + muted summary body, foldable via `open` (←/→).
  // Default expanded: the full summary renders with line breaks
  // (pre-wrap); collapsing is a keyboard-only action. Warning events
  // keep the warning text color AND get the warning accent rail
  // (resolveAccent sessionEvent.warning).
  if (e.recap) {
    return (
      <EntryShell {...shell}>
        <div className="flex items-start gap-1.5 py-[2px] text-[13px] leading-[1.35]">
          <Bullet {...bullet} codexIcon={chrome.caret ? ChevronRight : FileText} />
          <div className="min-w-0">
            <AnimatedCollapse open animate={!e.streaming}>
              {expanded && e.text ? (
                <>
                  <div
                    className="gn-event-label text-[12.5px] font-bold leading-[1.35]"
                    style={{ color: Accents.gray }}
                  >
                    Recap
                  </div>
                  <div className="mt-0.5 text-[12.5px] leading-[1.45] whitespace-pre-wrap break-words text-gn-muted">
                    {e.text}
                  </div>
                </>
              ) : (
                <div className="flex min-w-0 items-baseline gap-0 text-[12.5px] leading-[1.35]">
                  <span className="gn-event-label shrink-0 font-bold" style={{ color: Accents.gray }}>
                    Recap
                  </span>
                  {e.text.trim() ? (
                    <span className="min-w-0 truncate text-gn-muted">
                      {' '}
                      {e.text.split('\n')[0].trim()}
                    </span>
                  ) : null}
                </div>
              )}
            </AnimatedCollapse>
          </div>
        </div>
      </EntryShell>
    )
  }
  // memory-v2 capture debug block (TUI MemoryCaptureBlock): bold title row,
  // collapsed by default, expanded shows each observation's statement, body
  // and file path under the "untrusted model-generated" header. The TUI links
  // the committed path (OSC-8); the web has no file-open route, so the path
  // renders as plain monospace text the user can copy.
  if (e.memoryCapture) {
    const block = e.memoryCapture
    return (
      <EntryShell {...shell}>
        <div className="flex items-start gap-1.5 py-[2px] text-[13px] leading-[1.35]">
          <Bullet {...bullet} codexIcon={chrome.caret ? ChevronRight : BookOpen} />
          <div className="min-w-0">
            <AnimatedCollapse open>
              <div
                className={`gn-event-label text-[12.5px] font-bold leading-[1.35] ${
                  expanded ? 'text-gn-fg' : 'text-gn-muted'
                }`}
              >
                {e.text}
              </div>
              {expanded ? (
                <div className="mt-1 space-y-1.5">
                  {block.observations.map((o, i) => (
                    <div
                      key={`${o.path}-${i}`}
                      className="border-t border-gn-prompt-border/50 pt-1.5"
                    >
                      <div className="gn-event-label text-[11.5px] font-bold text-gn-muted">
                        不可信模型生成观察 {i + 1}
                      </div>
                      <div className="mt-0.5 whitespace-pre-wrap break-words text-[12.5px] leading-[1.45] text-gn-fg">
                        {o.statement}
                      </div>
                      {o.body ? (
                        <div className="mt-0.5 whitespace-pre-wrap break-words text-[12.5px] leading-[1.45] text-gn-muted">
                          {o.body}
                        </div>
                      ) : null}
                      <div className="mt-0.5 break-words font-mono text-[11.5px] text-gn-muted">
                        {o.path}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </AnimatedCollapse>
          </div>
        </div>
      </EntryShell>
    )
  }
  // A hook's verdict or a failed run takes the tool rows' bullet (TUI
  // SessionEvent::HookOutcome has_bullet), so the line reads as part of the
  // tool call above it. Anything older than the 1.0.41 UI still leads with a
  // ⚠/↩ glyph, which SessionEventText turns into the same icon column — never
  // two marks on one row.
  const outcome = e.hookOutcome === true
  const leading = splitHookAnnotation(e.text).lead
  const ansi = (e as { ansi?: boolean }).ansi
  const EventIcon = e.warning ? TriangleAlert : ansi ? SquareTerminal : e.streaming ? LoaderCircle : Info
  return (
    <EntryShell {...shell}>
      <div className="gn-session-event flex w-full min-w-0 flex-wrap items-baseline gap-x-2 py-[2px] text-[13px] leading-[1.35]">
        {codex ? (
          (!leading || ansi) && <RowIcon Icon={EventIcon} color={e.warning ? Accents.warning : Accents.gray} />
        ) : (e.streaming || (outcome && !leading)) && (
          <Bullet {...bullet} />
        )}
        {ansi ? (
          // Raw command output (`!` shell exec) — render ANSI-colored.
          <span className="min-w-0 font-mono text-[12px] whitespace-pre-wrap break-words">
            <Ansi text={e.text} />
          </span>
        ) : (
          <SessionEventText text={e.text} warning={e.warning} />
        )}
      </div>
    </EntryShell>
  )
}

export function BtwEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'btw' }>
  chrome: EntryChrome
}) {
  const { shell, bullet, openViewer } = chrome
  const smoothStream = useFePrefs((s) => s.fePrefs.streamTextSmooth)
  const codex = useCodexTheme()
  const expanded = entryExpanded(e)
  const showView = expanded
  const body = expanded ? (
    <>
      {/* 头部一行 /btw <问题>（TUI btw.rs header，金色粗体）；长问题可环绕，不断行外溢。 */}
      <div className="gn-event-label font-bold leading-[1.35] break-words" style={{ color: codex ? 'var(--color-gn-fg)' : Accents.plan }}>
        /btw {e.question}
        {e.sideId && <SideAction entry={e} />}
      </div>
      {/* 错误态直接可见；答案走 markdown（TUI BtwBlock 同款）。 */}
      {e.error ? (
        <div
          className="mt-0.5 text-[12.5px] leading-[1.45] whitespace-pre-wrap break-words"
          style={{ color: Accents.error }}
        >
          {e.error}
        </div>
      ) : e.answer ? (
        // 不要用答案文本当 key：流式期间每次更新都会重挂载，
        // 整段答案又淡入一次。首块的入场淡入由外层一次性播放，
        // 后续增量交给 Markdown 内的 SmoothStreamText 逐字释放。
        <div className={smoothStream ? 'gn-stream-fade' : undefined}>
          <Markdown
            source={e.answer}
            streaming={!!e.streaming}
            smoothStream={smoothStream}
          />
        </div>
      ) : e.streaming || e.sideId ? (
        <div className="mt-0.5 text-[12px] text-gn-muted">等待回答…</div>
      ) : null}
    </>
  ) : (
    // 折叠态只有一行（TUI Collapsed）：muted 头部；问题过长行内
    // 截断（shrink-0 会顶破块边界），错误时行内截断露出错误摘要，
    // 折叠中也能直接看到失败。
    <div className="gn-event-label flex min-w-0 items-baseline gap-1 font-bold text-gn-muted">
      <span className="min-w-0 truncate">/btw {e.question}</span>
      {e.error ? (
        <span
          className="min-w-0 truncate text-[12px] font-normal"
          style={{ color: Accents.error }}
        >
          {e.error}
        </span>
      ) : null}
    </div>
  )
  return (
    <EntryShell {...shell}>
      <div className="flex w-full items-start gap-0.5">
        <div
          className="flex min-w-0 flex-1 items-start gap-1.5 py-[2px] text-[13px] leading-[1.35]"
          title="click fold · 查看 / enter view"
        >
          <Bullet
            color={codex && !e.error ? Accents.gray : bullet.color}
            animated={bullet.animated}
            codexIcon={chrome.caret ? ChevronRight : MessageCircleQuestion}
          />
          <div className="min-w-0 flex-1">
            {/* 侧问通过轮询整体替换内容，使用自然高度，避免在尺寸回调里再次改变父行高度。 */}
            {e.sideId ? body : <AnimatedCollapse open animate={!e.streaming}>{body}</AnimatedCollapse>}
          </div>
        </div>
        <ViewButton visible={showView} onOpen={() => openViewer(e.id)} />
      </div>
    </EntryShell>
  )
}

export function GroupHeaderEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'group_header' }>
  chrome: EntryChrome
}) {
  const { shell, bullet } = chrome
  const label =
    e.label ||
    (e.collapse
      ? `${e.count} tool calls & thoughts`
      : e.verbRun
        ? `${e.verbRun.verb || 'Ran'} ${e.count}`
        : `${e.count} more`)
  return (
    <EntryShell {...shell}>
      <div className="flex items-center gap-1.5 py-[2px] text-[13px] leading-[1.35]">
        <Bullet
          color={bullet.color}
          animated={bullet.animated}
          glyph={Glyphs.diamondDotted}
          codexIcon={e.collapse ? ChevronDown : ChevronRight}
        />
        <span
          className="gn-event-label font-bold"
          style={{ color: 'var(--color-gn-gray)' }}
        >
          {label}
        </span>
      </div>
    </EntryShell>
  )
}
