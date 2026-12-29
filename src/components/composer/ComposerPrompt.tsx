import { usePane } from '../../hooks/usePane'
import { imageInputSupport } from '../../store/chat/modelCatalog'
import { currentTargetKey } from '../../store/chat/localPrompts'
import { useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ArrowUp, ImagePlus, Plus, X } from 'lucide-react'
import { useCodexTheme } from '../../store/theme'
import { StopTurnButton } from './StopTurnButton'
import { Glyphs } from '../../theme/glyphs'
import { hostDisconnected } from '../../store/chat/runtimes'
import { isEnterKeySubmitting } from '../../commands/shared'
import { canEnterShellMode } from './localPrompt'
import { useHostDisplay } from '../../hooks/useHostDisplay'
import { COMPOSER_BODY_PAD_LEFT_PX, IMAGE_THUMB_CLASS } from '../../theme/layout'
import { FileBackdrop } from '../ui/FileReferences'
import { ImageAttachment } from '../ui/ImageAttachment'
import { ImageLightbox } from '../ui/ImageLightbox'
import { IconGlyph } from '../ui/IconGlyph'
import { SlashMenu } from './SlashMenu'
import { FilePickerMenu } from './FilePickerMenu'
import { PromptHistoryMenu } from './PromptHistoryMenu'
import { chipOccurrenceAtCaret, pruneChips } from './pasteChips'
import type { HistoryItem } from './promptHistory'
import type { ComposerDraft } from './useComposerDraft'
import type { useSlashMenu } from './useSlashMenu'
import type { useAtPicker } from './useAtPicker'

type SlashState = ReturnType<typeof useSlashMenu>
type AtPickerState = ReturnType<typeof useAtPicker>

type ComposerPromptProps = {
  guest: boolean
  isTouch: boolean
  promptFocused: boolean
  borderColor: string
  captionColor: string
  prefixColor: string
  stashOn: boolean
  composerChromeRef: RefObject<HTMLDivElement | null>
  taRef: RefObject<HTMLTextAreaElement | null>
  imgPickRef: RefObject<HTMLInputElement | null>
  draft: ComposerDraft
  slash: SlashState
  at: AtPickerState
  onSubmit: () => void
  drafting: boolean
  needsDirectory: boolean
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
  onPaste: (e: React.ClipboardEvent<HTMLTextAreaElement>) => void
  detectAtToken: (text: string, caret: number) => void
  histOpen: boolean
  histItems: HistoryItem[]
  histSel: number
  setHistSel: (sel: number) => void
  setHistOpen: (open: boolean) => void
  recallHistory: (item: HistoryItem) => void
  children?: ReactNode
}

/** Composer 输入框 chrome：浮层菜单、图片 chips、textarea 与粘贴预览。 */
export function ComposerPrompt({
  guest,
  isTouch,
  promptFocused,
  borderColor,
  captionColor,
  prefixColor,
  stashOn,
  composerChromeRef,
  taRef,
  imgPickRef,
  draft,
  slash,
  at,
  onSubmit,
  drafting,
  needsDirectory,
  onKeyDown,
  onPaste,
  detectAtToken,
  histOpen,
  histItems,
  histSel,
  setHistSel,
  setHistOpen,
  recallHistory,
  children,
}: ComposerPromptProps) {
  const { compactPane, useChatStore } = usePane()
  const codex = useCodexTheme()
  const [previewImage, setPreviewImage] = useState<number | null>(null)
  const disabled = useChatStore(hostDisconnected) || guest
  const images = useHostDisplay(useChatStore(state => imageInputSupport(state) !== false))
  const creating = useChatStore(s => s.emptyWorktreeBusy || s.newSessionPending)
  const canPickImage = !guest && (images || disabled)
  const localTarget = useChatStore(currentTargetKey)
  const imageDisabled = guest || (disabled && !localTarget)
  const canStop = useChatStore((s) => !s.historyLoading && !s.newSessionPending &&
    (s.conn === 'busy' || (s.conn === 'ready' && !!s.compaction)))
  const {
    text,
    setText,
    chips,
    setChips,
    focused,
    setFocused,
    imageChips,
    insertImageChips,
    expandChipAt,
    partiallyOverlapsChip,
    clampCaret,
    setCaretPos,
    shellMode,
    setShellMode,
    setPendingCaret,
    preview,
    previewLines,
  } = draft
  const draftImages = useMemo(() => imageChips.map(({ image }) => ({
    data: 'data:' + image.mimeType + ';base64,' + image.data,
    name: image.name,
    mimeType: image.mimeType,
  })), [imageChips])
  const hasDraft = !!text.trim() || imageChips.length > 0
  const submitButton = !guest && (
    <button
      type="button"
      className={codex ? 'gn-submit' : 'grid size-6 shrink-0 place-items-center rounded border border-gn-cyan text-gn-cyan enabled:hover:bg-gn-cyan/10 disabled:border-transparent disabled:text-gn-gray'}
      title={needsDirectory ? '请先选择工作目录' : '发送消息'}
      aria-label="发送消息"
      disabled={disabled || !hasDraft || needsDirectory || creating}
      onClick={onSubmit}
    >
      <ArrowUp size={codex ? 18 : 15} strokeWidth={2.3} aria-hidden />
    </button>
  )
  const {
    slashOpen,
    slashSelClamped,
    slashPhase,
    slashMatches,
    slashArgMatches,
    slashArgCommand,
    slashRowCount,
    slashLiteral,
    setSlashSel,
    slashEnter,
  } = slash
  const {
    atOpen,
    atQuery,
    fileSearch,
    atSel,
    setAtSel,
    pickAtMatch,
  } = at
  const { prediction } = draft
  const [composing, setComposing] = useState(false)
  const acceptedWithEnter = useRef(false)
  const suggestion = disabled || composing || text || chips.length || shellMode || histOpen || slashOpen || atOpen
    ? undefined : prediction.text
  function acceptPrediction() {
    if (!suggestion || taRef.current?.value !== '') return
    setText(suggestion)
    setPendingCaret(suggestion.length)
    taRef.current.focus()
  }
  return (
        <div
          ref={composerChromeRef}
          className="gn-composer relative rounded-[6px] border pt-[4px] pb-[4px] font-ui transition-colors"
          style={{ borderColor }}
          data-prompt-focused={promptFocused ? '1' : '0'}
          onMouseDown={(e) => {
            // Clicking chrome focuses the textarea on desktop (don't steal from buttons; skip on touch devices).
            if (guest || isTouch || (e.target as HTMLElement).closest('button, a')) return
            taRef.current?.focus()
          }}
        >
          {/* Prompt history recall panel (TUI ↑ on empty input) — 交互与
              斜杠/文件浮层对齐：行样式、位置计数、选中行随动、Enter/Tab 填入。
              列表顺序与 TUI 一致（最旧在顶、最新在底，histItems 已反转）。 */}
          {!disabled && histOpen && histItems.length > 0 && (
            <PromptHistoryMenu
              history={histItems}
              selected={histSel}
              onHover={setHistSel}
              onPick={recallHistory}
            />
          )}
          {/* TUI slash menu — floats above the composer while the input
              starts with "/" (two phases: 命令 → 参数；↑/↓ + Enter/Tab pick). */}
          {!disabled && slashOpen && (
            <SlashMenu
              input={text}
              selected={slashSelClamped}
              phase={slashPhase}
              matches={slashMatches}
              onRefresh={slash.refresh}
              error={slash.catalogError}
              loading={slash.catalogPending}
              argMatches={slashArgMatches}
              argCommand={slashArgCommand}
              rowCount={slashRowCount}
              onHover={setSlashSel}
              onPick={(i) => {
                setSlashSel(i)
                slashEnter(i)
              }}
              onLiteral={() => {
                // Prepend the escape: `/xyz` → `\/xyz`, caret back at the
                // end, menu closes (the line no longer starts with "/").
                setText(`\\${text}`)
                setPendingCaret(text.length + 1)
                taRef.current?.focus()
              }}
            />
          )}
          {/* TUI @ file picker — floats above the composer while an `@`
              token is being typed (fuzzy file search; Enter/Tab inserts
              `@path ` over the token). Mutually exclusive with the slash
              menu (token detection is skipped while it's open). */}
          {!disabled && atOpen && !slashOpen && (
            <FilePickerMenu
              query={atQuery}
              matches={fileSearch?.matches ?? []}
              done={fileSearch?.done ?? true}
              total={fileSearch?.total}
              selected={Math.min(atSel, Math.max(0, (fileSearch?.matches.length ?? 1) - 1))}
              onHover={setAtSel}
              onPick={pickAtMatch}
            />
          )}
          {/* Image chips — always-expanded thumbnails above the textarea
              (paste/drop lands here directly; X removes the image).
              pt clears the chrome's 4px top padding plus the remove button's
              -top-1.5 overflow so neither rides the border. */}
          {stashOn && (
            // TUI top-border caption: "Stashed" sits in the rule, right-aligned,
            // and the base fill blanks the border on either side of the word.
            <div
              className="pointer-events-none absolute -top-[6px] right-2 max-w-[75%] truncate px-1 text-[11px] leading-none"
              style={{ background: 'var(--codex-surface, var(--color-gn-bg-base))', color: captionColor }}
              data-testid="prompt-stash"
            >
              Stashed
            </div>
          )}
          {codex && draftImages.length > 0 && (
            <div className="gn-draft-images">
              {draftImages.map((image, i) => (
                <ImageAttachment key={imageChips[i].id} image={image} index={i}
                  onOpen={() => setPreviewImage(i)}
                  onRemove={() => setChips(cs => cs.filter(c => c.id !== imageChips[i].id))} />
              ))}
            </div>
          )}
          {!codex && imageChips.length > 0 && (
            <div className="flex flex-wrap items-start gap-2 px-3 pt-2.5 pb-1">
              {imageChips.map((c, i) => (
                <div key={c.id} className="group relative">
                  <button
                    type="button"
                    aria-label={`预览 ${c.image.name || '图片 ' + (i + 1)}`}
                    className="block cursor-zoom-in"
                    onClick={() => setPreviewImage(i)}
                  >
                    <img src={draftImages[i].data} alt={c.image.name} className={IMAGE_THUMB_CLASS} />
                  </button>
                  <button
                    type="button"
                    disabled={guest}
                    onClick={() =>
                      setChips((cs) => cs.filter((x) => x.id !== c.id))
                    }
                    className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full bg-gn-bg-dark text-gn-gray shadow transition-colors hover:text-gn-red"
                    title="移除图片"
                  >
                    <X size={10} strokeWidth={2.5} aria-hidden />
                  </button>
                  <div
                    className="w-20 truncate text-[9.5px] leading-tight text-gn-muted"
                    title={c.image.name}
                  >
                    {c.image.name}
                  </div>
                </div>
              ))}
            </div>
          )}
          {previewImage != null && draftImages[previewImage] && (
            <ImageLightbox images={draftImages} index={previewImage} onClose={() => setPreviewImage(null)} />
          )}
          {/* ── Body: ❯ textarea ──
              The prompt frame has a 1px border, so the body inset must be
              ICON_COL_INSET - 1 for the ❯ box to land exactly on the
              scrollback icon track (matches the turn-status spinner). */}
          <div
            className="gn-input-row flex min-w-0 items-start gap-1.5 py-1 pr-3"
            style={{
              paddingLeft: codex ? undefined : COMPOSER_BODY_PAD_LEFT_PX - 1,
              // Unfocused dim (blend_area 0.66 toward bg) for content only
              opacity: codex || promptFocused ? 1 : 0.72,
            }}
          >
              <span
                className={codex && !shellMode ? 'hidden' : 'mt-[2px] shrink-0'}
                style={{
                  color: shellMode
                    ? 'var(--color-gn-cyan)'
                    : prefixColor,
                }}
              >
                {shellMode ? (
                  // TUI shell prompt: `! ` prefix (cyan) — Enter sends the
                  // command to the agent as a prompt (`$ ` user row).
                  <span className="inline-flex w-[1.25em] items-center justify-center font-bold leading-none">
                    {'! '}
                  </span>
                ) : (
                  <IconGlyph glyph={Glyphs.promptArrow} color={prefixColor} />
                )}
              </span>
            <div className={codex ? 'gn-editor' : 'contents'}>
              {codex && !shellMode && text.includes('@') && (
                <FileBackdrop editor={taRef} text={text} paths={at.picked} />
              )}
              <textarea
                data-composer-input="" id={compactPane ? undefined : 'composer-input'}
                ref={taRef}
                rows={1}
                value={text}
                // 访客只读：禁用输入（disabled 连键盘事件都不派发），下面
                // 的处理器再各留一道守卫，避免以后把 disabled 换回 readOnly
                // 时粘贴/拖拽绕过受控值。断线时文字编辑保持可用，只读态才禁用。
                disabled={guest}
                onChange={(e) => {
                  if (guest) return
                  const v = e.target.value
                  // Drop a trailing line-break event from an Enter submit.
                  if (isEnterKeySubmitting() && text === '' && (v === '\n' || v === '\r' || v === '\r\n')) {
                    return
                  }
                  // TUI shell mode: typing `!` into an empty buffer enters
                  // shell mode — the `!` lives in the prefix, not the buffer.
                  // Blocked while busy unless the runtime declares queueShell.
                  const emptyBefore = /^[\r\n]*$/.test(text)
                  const bangMatch = emptyBefore ? v.match(/^[\r\n]*!(.*)$/s) : null
                  const enteringShell = !shellMode
                    && !chips.some((chip) => chip.image)
                    && canEnterShellMode(useChatStore.getState())
                    && bangMatch !== null
                  if (enteringShell) {
                    setShellMode(true)
                    setText(bangMatch[1])
                    setHistOpen(false)
                    return
                  }
                  setText(v)
                  // Typing closes the recall panel (TUI buffer edit).
                  if (histOpen) setHistOpen(false)
                  // Slash filter changed → selection back to the top row.
                  setSlashSel(0)
                  // Keep chips in sync with the editable label text.
                  setChips((cs) => pruneChips(v, cs))
                  // @ token under the (post-edit) caret arms/closes the
                  // file picker — runs after every buffer edit.
                  detectAtToken(v, e.target.selectionStart ?? v.length)
                }}
                onFocus={() => {
                  if (guest) return
                  setFocused(true)
                  useChatStore.getState().setFocus('prompt')
                }}
                onBlur={() => setFocused(false)}
                onCompositionStart={() => setComposing(true)}
                onCompositionEnd={() => setComposing(false)}
                onKeyDown={e => {
                  // Holding Enter after inserting a draft must never submit it.
                  if (!e.repeat) acceptedWithEnter.current = false
                  if (e.key === 'Enter' && acceptedWithEnter.current) {
                    e.preventDefault()
                    return
                  }
                  if (suggestion && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
                      (e.key === 'Tab' || e.key === 'ArrowRight' || e.key === 'Enter' || e.key === 'Escape')) {
                    if (e.nativeEvent.isComposing || e.keyCode === 229) return
                    e.preventDefault()
                    e.stopPropagation()
                    if (e.repeat) return
                    if (e.key === 'Escape') prediction.dismiss()
                    else {
                      acceptedWithEnter.current = e.key === 'Enter'
                      acceptPrediction()
                    }
                    return
                  }
                  onKeyDown(e)
                }}
                onBeforeInput={(e) => {
                  if (guest) return
                  // Block stray line-break input events that trail a handled Enter submit.
                  const native = e.nativeEvent as InputEvent
                  if (isEnterKeySubmitting() && (native.inputType === 'insertLineBreak' || e.data === '\n' || e.data === '\r')) {
                    e.preventDefault()
                    return
                  }
                  // IME / drag-drop inserts into a chip label are swallowed.
                  const el = taRef.current
                  if (!el) return
                  if (partiallyOverlapsChip(el.selectionStart, el.selectionEnd)) {
                    e.preventDefault()
                  }
                }}
                onPaste={(e) => {
                  if (guest) {
                    e.preventDefault()
                    return
                  }
                  onPaste(e)
                }}
                onDragOver={(e) => {
                  // Allow the drop so the browser doesn't navigate to the
                  // file (image drop → chip below).
                  e.preventDefault()
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  if (guest) return
                  const files = Array.from(e.dataTransfer.files).filter((f) =>
                    f.type.startsWith('image/'),
                  )
                  if (files.length === 0) {
                    // Non-image files: browsers cannot expose local paths
                    // (web limitation) — ignore rather than insert a
                    // broken reference. TUI takes a path here.
                    return
                  }
                  void insertImageChips(files)
                }}
                onSelect={() => {
                  // Mirror the live caret (selectionchange) for the preview.
                  const t = taRef.current
                  if (t) {
                    setCaretPos(t.selectionStart)
                    // Caret moves re-check the @ token (moving out of one
                    // closes the picker; moving within re-queries).
                    detectAtToken(text, t.selectionStart)
                  }
                }}
                onKeyUp={() => {
                  const t = taRef.current
                  if (t) setCaretPos(t.selectionStart)
                }}
                onMouseUp={() => {
                  // Click inside a chip label snaps to its nearest edge.
                  clampCaret('nearest')
                  const t = taRef.current
                  if (t) setCaretPos(t.selectionStart)
                }}
                onDoubleClick={(e) => {
                  if (guest) return
                  // TUI: double-click expands a paste chip (from either position).
                  const t = taRef.current
                  if (!t) return
                  const at = chipOccurrenceAtCaret(text, chips, t.selectionStart)
                  if (at) {
                    e.preventDefault()
                    expandChipAt(at)
                  }
                }}
                title={
                  guest
                    ? '访客模式为只读，无法输入'
                    : chips.length > 0
                      ? 'enter / double-click / paste-again on a chip to expand'
                      : undefined
                }
                placeholder={
                  suggestion ?? (guest
                    ? '访客模式'
                    : shellMode
                      ? '发送命令给 agent（! 前缀）'
                      : drafting ? '随心输入'
                      : codex ? '和 Capri 一起工作'
                      : focused ? '' : 'Build anything')
                }
                spellCheck={false}
                className="gn-no-scrollbar min-h-[20px] flex-1 resize-none bg-transparent font-ui text-[13.5px] leading-[1.55] text-gn-fg outline-none placeholder:text-gn-gray disabled:cursor-not-allowed touch-pan-y"
              />
            </div>
              {suggestion && (
                <button
                  type="button"
                  className="shrink-0 rounded border border-gn-prompt-border px-1.5 py-0.5 text-xs text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                  aria-label="填入预测"
                  title={suggestion}
                  onMouseDown={e => e.preventDefault()}
                  onClick={acceptPrediction}
                >
                  {isTouch ? '填入' : 'Tab'}
                </button>
              )}
              {slashLiteral && (
                // 转义生效的即时回执：这行不会被当命令执行，Enter 原样发出。
                <span className="mt-[3px] shrink-0 self-start rounded border border-gn-prompt-border-active px-1 font-mono text-[10px] leading-[14px] text-gn-muted">
                  原文发送
                </span>
              )}
              {!codex && canPickImage && (
                <button
                  type="button"
                  disabled={imageDisabled}
                  onClick={() => imgPickRef.current?.click()}
                  className="mt-[1px] flex h-6 w-6 shrink-0 items-center justify-center rounded text-gn-gray transition-colors hover:bg-gn-bg-highlight hover:text-gn-cyan"
                  aria-label="选择图片"
                  title="选择图片"
                >
                  <ImagePlus size={16} aria-hidden />
                </button>
              )}
              {!codex && (drafting || (isTouch && hasDraft)) && submitButton}
            </div>

          {/* 选图入口的文件输入：同 QueueEditModal 的读文件路径
              （fileToDataUrl → insertImageChips）。清空 value 让同一张图
              可以被重复选择。 */}
          {canPickImage && (
            <input
              ref={imgPickRef}
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              disabled={imageDisabled}
              tabIndex={-1}
              aria-hidden
              onChange={(e) => {
                // accept 只是选择器的过滤建议（部分系统选择器会放行任意
                // 文件），这里再按 MIME 收一道。
                const files = Array.from(e.target.files ?? []).filter((f) =>
                  f.type.startsWith('image/'),
                )
                e.target.value = ''
                if (!guest && files.length > 0) void insertImageChips(files)
              }}
            />
          )}

          <div className="gn-composer-tools contents">
            {codex && canPickImage && (
              <button
                type="button"
                disabled={imageDisabled}
                onClick={() => imgPickRef.current?.click()}
                className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-gn-bg-highlight"
                aria-label="选择图片"
                title="添加图片"
              >
                <Plus size={19} aria-hidden />
              </button>
            )}
            {children}
            {codex && !guest && canStop && <StopTurnButton />}
            {codex && (!canStop || hasDraft) && submitButton}
          </div>
          {/* Paste preview overlay (TUI render_preview_overlay) — floats
              above the prompt frame while the caret is on/after a text
              chip: first/last 3 lines with a ⋮ separator + expand hint.
              Image chips are always expanded, so no preview is needed. */}
          {preview &&
            previewLines && (
              <div className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1 w-[75%] -translate-x-1/2 gn-popover">
                <div className="gn-no-scrollbar max-h-44 overflow-y-auto py-0.5">
                  {previewLines.map((line, i) => (
                    <div
                      key={i}
                      className={`truncate px-2 font-mono text-[11.5px] leading-[1.5] ${
 line.startsWith('⋮ (')
                          ? 'text-gn-gray-dim'
                          : 'text-gn-fg'
                      }`}
                    >
                      {line || ' '}
                    </div>
                  ))}
                </div>
                <div className="border-t border-gn-prompt-border/60 px-2 py-[3px] text-[10px] text-gn-muted">
                  {preview.onChip ? 'enter' : 'paste again'} or double-click to
                  expand
                </div>
              </div>
            )}

        </div>
  )
}
