import { usePane } from '../../hooks/usePane'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { canReferenceFiles, workspaceCwd, workspaceScope } from '../../store/chat/workspace'
import type { FileSearchState } from '../../store/chat/typesPublic'
import { atTokenAt } from '../../lib/atToken'
import { pruneChips, type PasteChip } from './pasteChips'

type AtPickerOpts = {
  /** 当前草稿文本与 setter（token 替换要重写 buffer）。 */
  text: string
  setText: (updater: string | ((t: string) => string)) => void
  setChips: (updater: (cs: PasteChip[]) => PasteChip[]) => void
  /** 程序性文本编辑后的光标恢复回调。 */
  setPendingCaret: (pos: number) => void
  taRef: RefObject<HTMLTextAreaElement | null>
  /** Composer chrome 外点关闭判定用。 */
  composerChromeRef: RefObject<HTMLDivElement | null>
  /** 与 slash 菜单互斥（token 探测只在菜单关闭时运行）。 */
  shellMode: boolean
  slashOpen: boolean
}

/**
 * TUI @ file picker (fuzzy file search) — hook 形态。Typing `@` (word
 * start) opens the file popover; the token after `@` is the fuzzy query.
 * Local workspace searches return one snapshot per query.
 * Enter/Tab insert `@path ` at the token, Esc/whitespace close.
 * Mutually exclusive with the slash menu (token detection runs only when
 * it's closed) and shell mode.
 */
export function useAtPicker(opts: AtPickerOpts) {
  const { transport, useChatStore } = usePane()
  const { text, setText, setChips, setPendingCaret, taRef, composerChromeRef, shellMode, slashOpen } = opts
  const enabled = useChatStore(canReferenceFiles)
  const scope = useChatStore(workspaceScope)
  const sessionId = useChatStore((s) => s.sessionId)
  const cwd = useChatStore(workspaceCwd)
  const [snapshot, setSnapshot] = useState<FileSearchState | null>(null)
  const request = useRef<AbortController | null>(null)
  const [picked, setPicked] = useState<string[]>([])
  const [atOpen, setAtOpen] = useState(false)
  const [atQuery, setAtQuery] = useState('')
  const [atSel, setAtSel] = useState(0)
  const atTokenStartRef = useRef(-1)
  const atTimerRef = useRef<number | null>(null)

  const atSearch = (query: string) => {
    if (atTimerRef.current != null) window.clearTimeout(atTimerRef.current)
    request.current?.abort()
    setSnapshot(query ? { done: false, matches: [] } : null)
    if (!query || !cwd) return
    atTimerRef.current = window.setTimeout(() => {
      atTimerRef.current = null
      if (workspaceScope(useChatStore.getState()) !== scope || !canReferenceFiles(useChatStore.getState())) return
      const controller = new AbortController()
      request.current = controller
      const current = () => !controller.signal.aborted && workspaceScope(useChatStore.getState()) === scope
      void transport.workspaceSearch({ cwd, sessionId, query, limit: 20 }, controller.signal)
        .then(({ matches, total, truncated }) => {
          if (current()) setSnapshot({ matches, total: truncated ? undefined : total, done: true })
        })
        .catch(() => {
          if (current()) setSnapshot({ matches: [], done: true })
        })
    }, 120)
  }

  const closeAtPicker = () => {
    if (atTimerRef.current != null) window.clearTimeout(atTimerRef.current)
    atTimerRef.current = null
    request.current?.abort()
    request.current = null
    setSnapshot(null)
    atTokenStartRef.current = -1
    setAtOpen(false)
    setAtQuery('')
    setAtSel(0)
  }

  /**
   * Re-detect the @ token under the caret (text edits AND caret moves —
   * moving out of the token closes the picker, moving within re-queries).
   */
  const detectAtToken = (value: string, caret: number) => {
    if (!enabled || !cwd || shellMode || slashOpen) {
      if (atOpen) closeAtPicker()
      return
    }
    const tok = atTokenAt(value, caret)
    if (!tok) {
      if (atOpen) closeAtPicker()
      return
    }
    // Same token (onChange + onSelect both fire per edit) — nothing to do.
    if (atOpen && tok.start === atTokenStartRef.current && tok.query === atQuery) {
      return
    }
    atTokenStartRef.current = tok.start
    setAtOpen(true)
    setAtQuery(tok.query)
    setAtSel(0)
    atSearch(tok.query)
  }

  /** Insert the picked path in place of the `@token`, caret after it. */
  const pickAtMatch = (path: string) => {
    const el = taRef.current
    const start = atTokenStartRef.current
    if (start < 0 || workspaceScope(useChatStore.getState()) !== scope) return
    const caret = el?.selectionStart ?? text.length
    const inserted = `@${path} `
    const next = text.slice(0, start) + inserted + text.slice(caret)
    setPicked(paths => paths.includes(path) ? paths : [...paths, path])
    setText(next)
    setChips((cs) => pruneChips(next, cs))
    setPendingCaret(start + inserted.length)
    closeAtPicker()
  }

  // Keep exact picks while editing, including paths with spaces.
  useEffect(() => {
    setPicked(paths => paths.every(path => text.includes('@' + path))
      ? paths : paths.filter(path => text.includes('@' + path)))
  }, [text])

  // Click outside the composer chrome dismisses the @ picker too.
  useEffect(() => {
    if (!atOpen) return
    const onDown = (e: MouseEvent) => {
      if (
        composerChromeRef.current &&
        !composerChromeRef.current.contains(e.target as Node)
      ) {
        closeAtPicker()
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atOpen])

  // Abort outstanding queries when the workspace changes.
  useEffect(() => {
    if (atOpen) closeAtPicker()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cwd, scope, enabled])
  useEffect(() => closeAtPicker, [])

  return {
    picked,
    setPicked,
    fileSearch: snapshot,
    atOpen,
    atQuery,
    atSel,
    setAtSel,
    detectAtToken,
    pickAtMatch,
    closeAtPicker,
  }
}
