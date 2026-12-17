import { useCodexTheme } from '../../store/theme'
import { FileReferences } from '../ui/FileReferences'
import { ArrowUpLeft, RotateCw } from 'lucide-react'
import type { ScrollEntry } from '../../api/types'
import {
  USER_COLLAPSED_MAX_LINES,
  collapseUserText,
} from '../../scrollback/userText'
import { Glyphs } from '../../theme/glyphs'
import { ICON_COL_INSET_PX } from '../../theme/layout'
import { Bullet } from './EntryShell'
import { UserSteerTime } from './PromptTime'

export function StickyPrompt({
  pinnedUser,
  wsBarH,
  bandRef,
  onJump,
}: {
  pinnedUser: ScrollEntry | null
  wsBarH: number
  bandRef: (el: HTMLDivElement | null) => void
  onJump: (id: string) => void
}) {
  const codex = useCodexTheme()
  const text = pinnedUser?.kind === 'user' ? collapseUserText(pinnedUser.text, USER_COLLAPSED_MAX_LINES).text : ''
  return (
    <div
      className="pointer-events-none sticky z-10 h-0 overflow-visible"
      style={{ top: wsBarH }}
      aria-hidden={pinnedUser?.kind !== 'user'}
    >
      {pinnedUser?.kind === 'user' && (
        <div
          ref={bandRef}
          data-sticky-prompt=""
          className="pointer-events-auto absolute inset-x-0 top-0 font-ui text-[13.5px] leading-[1.35] text-gn-fg select-none"
          style={{
            backgroundColor: codex ? undefined : 'var(--color-gn-bg-highlight)',
          }}
        >
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation()
              onJump(pinnedUser.id)
            }}
            className="group relative flex w-full min-w-0 cursor-pointer items-start gap-1.5 py-[11px] pr-2.5 text-left transition-colors hover:brightness-110"
            /* 左内边距对齐行内用户消息的图标列（EntryShell 的 accent 条 +
               间距，共 15px），让 ❯ 与文字落在同一条竖线上。 */
            style={{ paddingLeft: codex ? undefined : ICON_COL_INSET_PX }}
            title="点击跳转到此消息开头"
          >
            {codex && !pinnedUser.isShell && !pinnedUser.isCron && (
              <ArrowUpLeft size={15} className="shrink-0 text-gn-muted" aria-hidden />
            )}
            <Bullet
              className={pinnedUser.isShell || pinnedUser.isCron ? 'mt-[1.5px]' : 'mt-[1.5px] gn-prompt-arrow'}
              glyph={pinnedUser.isShell ? '$' : Glyphs.promptArrow}
              icon={pinnedUser.isCron ? <RotateCw size={13} strokeWidth={2} /> : undefined}
              color={
                pinnedUser.isShell
                  ? 'var(--color-gn-cyan)'
                  : pinnedUser.isInterjection
                    ? 'var(--color-gn-warning)'
                    : 'var(--color-gn-accent-user)'
              }
            />
            <div className="gn-sticky-text min-w-0 flex-1 whitespace-pre-wrap break-words">
              {codex && pinnedUser.imageOnly
                ? pinnedUser.images?.map((img, i) => img.name || '图片 ' + (i + 1)).join('、')
                : codex && !pinnedUser.isShell && text.includes('@')
                  ? <FileReferences text={text} paths={pinnedUser.filePaths} />
                  : text}
            </div>
            <UserSteerTime
              ts={pinnedUser.ts}
              steer={pinnedUser.isInterjection}
              className="top-[14.5px]"
            />
          </button>
        </div>
      )}
    </div>
  )
}
