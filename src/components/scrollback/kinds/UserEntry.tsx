import { usePane } from '../../../hooks/usePane'
import { Pencil, RotateCw } from 'lucide-react'
import { useState } from 'react'
import type { ScrollEntry } from '../../../api/types'
import { escapeSlash } from '../../../commands/registry'
import {
  USER_COLLAPSED_MAX_LINES,
  collapseUserText,
  userIsFoldable,
  userMessageDraft,
} from '../../../scrollback/userText'
import { entryExpanded } from '../../../scrollback/entryState'
import { Glyphs } from '../../../theme/glyphs'
import { Bullet, EntryShell } from '../EntryShell'
import { MessageFiles } from '../MessageFiles'
import { InlineImages } from '../InlineImages'
import { MessageCopyButton, MessageFooter } from '../MessageFooter'
import { UserSteerTime } from '../PromptTime'
import { ViewButton } from '../ViewButton'
import { AnimatedCollapse } from '../../ui/AnimatedCollapse'
import { InlineAction } from '../../ui/InlineAction'
import { useCodexTheme } from '../../../store/theme'
import { FileReferences } from '../../ui/FileReferences'
import { hostDisconnected } from '../../../store/chat/runtimes'
import { workspaceScope } from '../../../store/chat/workspace'
import type { EntryChrome } from '../chrome'
import { checkDeliveries, deliveryLabel } from '../../../store/chat/checkDeliveries'

export function UserEntry({
  e,
  chrome,
}: {
  e: Extract<ScrollEntry, { kind: 'user' }>
  chrome: EntryChrome
}) {
  const { useChatStore } = usePane()
  const codex = useCodexTheme()
  const { shell, toggleUser, openViewer, inMini, readonly = false } = chrome
  const editMessage = () => {
    const state = useChatStore.getState()
    const draft = userMessageDraft(e, state.entries)
    if (!draft.isShell) draft.text = escapeSlash(draft.text)
    useChatStore.setState({
      branchDraft: { scope: workspaceScope(state), ...draft },
    })
  }
  // 未送达重试：错误行在时间线末尾，而用户回头找的是自己那条 prompt，
  // 所以按钮也挂在这里。沿用原 promptId，host 侧同号去重，重发不会跑
  // 出第二个回合。
  const resend = useChatStore((s) => s.resendUndeliveredPrompt)
  const disconnected = useChatStore(hostDisconnected)
  const [resending, setResending] = useState(false)
  const onResend = () => {
    if (resending) return
    setResending(true)
    try {
      resend(e.id)
    } finally {
      setResending(false)
    }
  }
  // UserPromptBlock: full-width bg_light band, accent_user ❯ prefix
  // (RotateCw 图标 for is_cron scheduled /loop fires), continuation indent,
  // optional collapse to 3 visual lines + " …".
  const foldable = userIsFoldable(e.text)
  const expanded = entryExpanded(e)
  const showView = foldable && expanded
  const { text: body, truncated } = expanded
    ? { text: e.text, truncated: false }
    : collapseUserText(e.text, USER_COLLAPSED_MAX_LINES)
  // Selected prompts step up slightly (TUI selected → silver / stronger band)
  const band = shell.selected
    ? 'color-mix(in srgb, var(--color-gn-bg-highlight) 70%, var(--color-gn-bg-hover))'
    : 'var(--color-gn-bg-highlight)'
  const lines = body.split('\n')
  // TUI: is_bash → "$ " (command color), is_cron → RotateCw 图标, else prompt_arrow.
  // Shell-mode submissions carry the isShell marker from the store's send().
  const isShell = e.isShell === true
  const isInterjection = e.isInterjection === true
  const prefixGlyph = isShell ? '$' : Glyphs.promptArrow
  const prefixColor = isShell
    ? 'var(--color-gn-cyan)'
    : isInterjection
      ? 'var(--color-gn-warning)'
      : 'var(--color-gn-accent-user)'
  return (
    <EntryShell {...shell} bandBg={band}>
      <div className="gn-user-content relative">
      <button
        hidden={codex && e.imageOnly && !!e.images?.length && !isInterjection}
        type="button"
        onClick={(ev) => {
          ev.stopPropagation()
          shell.onSelect()
          if (foldable) toggleUser(e.id)
        }}
        className="gn-user-message group relative flex w-full min-w-0 select-text items-start gap-1.5 py-[11px] text-left font-ui text-[13.5px] leading-[1.35]"
        title={
          isShell
            ? 'shell command · click fold · 查看 / enter view'
            : e.isCron
              ? 'scheduled task · click fold · 查看 / enter view'
              : isInterjection
                ? '引导 (steer) · click fold · 查看 / enter view'
                : foldable
                  ? 'click fold · 查看 / enter view'
                  : '查看 / enter view'
        }
      >
        {/* Same icon column as tool/thought bullets so ❯ / cron 图标 / ◆ / › line up.
            Icon box is 1.2em@13px = 15.6px; first text line is 13.5px×1.35 ≈ 18.2px.
            mt-[1.5px] centers prefix on the first line (items-start keeps multiline top-aligned). */}
        <Bullet
          color={prefixColor}
          glyph={prefixGlyph}
          icon={e.isCron ? <RotateCw size={13} strokeWidth={2} /> : undefined}
          className={`mt-[1.5px] ${isShell ? 'font-mono' : !e.isCron ? 'gn-prompt-arrow' : ''}`}
        />
        <div className="gn-user-text min-w-0 flex-1 text-gn-fg">
          <AnimatedCollapse open>
            {lines.map((line, i) => (
              <div key={i} className="whitespace-pre-wrap break-words">
                {/* Icon sits in a sibling column (flex gap); continuations already
                    share the first line's text start — no extra indent (TUI uses
                    prefix-width spaces only when prefix is inline on each line). */}
                {codex && !isShell && line.includes('@')
                  ? <FileReferences text={line} paths={e.filePaths} />
                  : line || (i < lines.length - 1 ? '\u00A0' : '')}
              </div>
            ))}
            {truncated && foldable && (
              <span className="sr-only"> (collapsed, expand with →)</span>
            )}
          </AnimatedCollapse>
        </div>
        {(!codex || isInterjection) && (
          <UserSteerTime ts={codex ? undefined : e.ts} steer={isInterjection} className="top-[14.5px]" />
        )}
      </button>
      {/* 重试按钮必须是外层 <button> 的兄弟：嵌在按钮里是非法嵌套，浏览器
          会重排 DOM 把两者拆开。放在行下方左对齐正文列——右上角是时间戳，
          右下角是 ViewButton，两个角落都已占用。 */}
      {e.delivery && !readonly && (
        <div className="flex items-center gap-2 pl-[22px] pb-1 text-[11px] text-gn-muted">
          <span className={e.delivery === 'unknown' || e.delivery === 'not_delivered' ? 'text-gn-orange' : ''}>
            {disconnected && e.delivery === 'running' ? '上次确认 · ' : ''}{deliveryLabel[e.delivery]}
          </span>
          {e.delivery === 'unknown' && <button type="button" disabled={disconnected} className="min-h-7 text-gn-cyan disabled:opacity-50"
            onClick={() => void checkDeliveries(useChatStore.getState, useChatStore.setState, e.promptId)}>核对送达</button>}
        </div>
      )}
      {e.delivery === 'not_delivered' && !readonly && (
        <div className="pb-1.5 pl-[22px]">
          <InlineAction
            label="重试"
            busyLabel="重试"
            busy={resending}
            disabled={disconnected}
            title="消息未送达，使用原消息 ID 重试"
            onRun={onResend}
          />
        </div>
      )}
      <ViewButton
        visible={!codex && showView}
        compact
        onOpen={() => openViewer(e.id)}
        className="gn-user-view absolute right-1 bottom-2 z-[1]"
      />
      </div>
      {/* User-sent images (echoed back / attached): thumbnails under the
          prompt text, aligned with the text column (icon col + gap). */}
      {e.images?.length ? (
        <div className="gn-user-images pb-2 pl-[22px]">
          <InlineImages
            images={e.images}
            size="user"
            onOpen={() => openViewer(e.id)}
          />
        </div>
      ) : null}
      {!inMini && <MessageFiles id={e.id} />}
      {codex && (
        <MessageFooter ts={e.ts}>
          <ViewButton visible={showView} iconOnly onOpen={() => openViewer(e.id)} />
          {!e.imageOnly && e.text && <MessageCopyButton text={e.text} />}
          {!readonly && !inMini && (
            <button type="button" disabled={disconnected} className="gn-message-action" onClick={editMessage}
              aria-label="编辑消息" title="在输入框编辑消息">
              <Pencil size={14} strokeWidth={1.8} aria-hidden />
            </button>
          )}
        </MessageFooter>
      )}
    </EntryShell>
  )
}
