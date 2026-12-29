import { usePane } from '../../hooks/usePane'
import { canUseImages, modelBusy, readModels } from '../../store/chat/modelCatalog'
import { buildComposerBlocks } from '../../lib/composerBlocks'
import type { PasteChip } from './pasteChips'
import { workspaceScope } from '../../store/chat/workspace'
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { catalog, catalogKey, invalidateCatalogs, readCatalog } from '../../store/chat/commandCatalog'
import { branchAccess, commandAccess } from '../../store/chat/commandAccess'
import { commandsFor, isSlashLiteral, slashCommandInsertText, type SlashCommand } from '../../commands/registry'
import { hasPendingEnterAction } from '../../commands/shared'
import { bumpSlashRecency } from '../../commands/recency'

function useCatalogReader() {
  const { useChatStore } = usePane()
  return useCallback((kind: 'commands' | 'workflows', refresh = false) =>
    readCatalog(useChatStore.getState, useChatStore.setState, kind, refresh), [useChatStore])
}

function useCatalogOnOpen(kind: 'commands' | 'workflows', target: string | undefined, missing: boolean) {
  const read = useCatalogReader()
  const opened = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (target && (missing || opened.current !== target)) void read(kind)
    opened.current = target
  }, [read, kind, target, missing])
}

type SlashMenuOpts = {
  /** 当前草稿文本（菜单是否打开、命令过滤的输入源）。 */
  text: string
  setText: (updater: string | ((t: string) => string)) => void
  taRef: RefObject<HTMLTextAreaElement | null>
  /** Composer chrome 外点关闭判定用。 */
  composerChromeRef: RefObject<HTMLDivElement | null>
  /** shell 模式与斜杠菜单互斥。 */
  shellMode: boolean
  chips?: PasteChip[]
  /** 执行命令后是否清空 chips（@/chip 域的缓冲联动）。 */
  clearChips: () => void
  /** 程序性改写文本后的光标落点（接受补全用）。 */
  setPendingCaret: (pos: number) => void
}

/** 下拉当前处于哪一层：命令词本身，还是它的参数。 */
export type SlashPhase = 'command' | 'args'

/**
 * TUI slash commands (`/` prefix) — hook 形态。两层下拉对齐 TUI slash 模块：
 * 命令阶段（输入还没敲到分隔符）过滤命令；分隔符之后若该命令声明了
 * `suggestArgs`，下拉换成参数阶段（TUI `SlashCommand::suggest_args`）。命令行
 * 的插入文本对 takes-args 的命令带尾空格，所以接受它是补全而不是执行 ——
 * `/effort` + Enter 因此先展开成 `/effort ` 并列出强度档，不再回一条「用法」
 * 错误（TUI `is_command_complete` / `is_typed_slash_selected` 同一套判定）。
 *
 * 菜单 JSX（SlashMenu）由 Composer 渲染；键盘路由消费本 hook 的 `slashEnter`
 * （Enter）与 `acceptSelected`（Tab / 鼠标）。例外不变：`\/…` 与「行首空格 +
 * /…」是原文写法（TUI 没有的 FE 逃生口），菜单不开、Enter 直接当普通 prompt
 * 发送；首词不匹配任何命令的 `/…` 行同样放行（TUI 在这里追加错误行）。
 */
export function useSlashMenu(opts: SlashMenuOpts) {
  const { paneScope, pushToast, useChatStore, useUiStore } = usePane()
  const { filterSlashArgs, filterSlashCommands, isReservedSlash, isSlashInvocationComplete, matchSlash, parseSlashLine } = commandsFor(paneScope)
  const read = useCatalogReader()
  const {
    text,
    setText,
    taRef,
    composerChromeRef,
    shellMode,
    chips,
    clearChips,
    setPendingCaret,
  } = opts
  const [slashSel, setSlashSel] = useState(0)
  /** Menu dismissed (Esc / click outside); re-arms when input clears. */
  const [slashDismissed, setSlashDismissed] = useState(false)

  /**
   * 「这行是原文」的显式写法（`\/…` 或行首空白 + `/…`）：菜单不开、
   * Enter 不查命令，发送前把前缀还原掉。
   */
  const slashLiteral = isSlashLiteral(text)

  /** 这一行本身是不是斜杠命令草稿（与菜单是否被关掉无关）。 */
  const slashLine = !shellMode && !slashLiteral && text.startsWith('/')
  const eligible = slashLine && !slashDismissed

  const workspace = useChatStore(workspaceScope)
  const commandKey = useChatStore((s) => catalogKey(s, 'commands'))
  const entry = useChatStore((s) => catalog(s, 'commands'))
  const workflows = useChatStore((s) => catalog(s, 'workflows'))
  const loadingHistory = useChatStore((s) => s.historyLoading)
  // Recompute the synchronous registry when its inputs change, even if the
  // user hasn't typed another character since the last notification.
  useChatStore(useShallow((s) => {
    if (!eligible) return {}
    const branch = branchAccess(s)
    return {
      ...commandAccess(s),
      branchClone: branch.clone, branchFork: branch.fork, branchTree: branch.tree, branchRewind: branch.rewind,
      cwd: s.cwd, models: s.models, pendingModel: s.pendingModel, runtimes: s.runtimes,
      workspace: s.workspace, workflowRuns: s.workflowRuns, model: s.currentModelId,
      effort: s.reasoningEffort, modelCatalogScope: s.modelCatalogScope, modelBusy: modelBusy(s), modelWriting: s.modelWriting,
    }
  }))
  const modelArgs = eligible && /^\/(model|effort)(?:\s|$)/i.test(text) && !!matchSlash(text)
  useEffect(() => {
    if (modelArgs) void readModels(useChatStore.getState, useChatStore.setState).catch(() => undefined)
  }, [useChatStore, modelArgs, workspace])
  useCatalogOnOpen('commands', eligible && !loadingHistory ? commandKey : undefined, !entry)

  const hasSeparator = /\s/.test(text)
  const parts = eligible && hasSeparator ? parseSlashLine(text) : null
  const inArgsPhase = !!parts?.cmd.suggestArgs && !parts.inCommand
  const slashMatches = eligible && !hasSeparator ? filterSlashCommands(text) : []
  const slashArgMatches = inArgsPhase ? filterSlashArgs(text) : []
  const phase: SlashPhase = inArgsPhase ? 'args' : 'command'
  const rowCount = inArgsPhase ? slashArgMatches.length : slashMatches.length
  const slashOpen = eligible && (inArgsPhase ? slashArgMatches.length > 0 : !hasSeparator)
  const slashSelClamped = Math.min(slashSel, Math.max(0, rowCount - 1))
  const workflowArgs = inArgsPhase && parts.cmd.argumentCatalog === 'workflows'
  useCatalogOnOpen('workflows', workflowArgs ? workspace : undefined, !workflows)

  const refresh = () => {
    if (workspaceScope(useChatStore.getState()) !== workspace) return
    if (workflowArgs) void read('workflows', true)
    else {
      invalidateCatalogs(useChatStore.setState, 'skills', 'workflows')
      void read('commands', true)
    }
  }
  const currentScope = () => workspaceScope(useChatStore.getState()) === workspace
  const unavailable = () => {
    pushToast('当前会话无法执行此命令')
    return true
  }

  /** Execute a slash command (menu pick or typed line) — clears the buffer. */
  const runSlashCommand = async (cmd: SlashCommand, args: string) => {
    // TUI slash MRU: every execution refreshes the recency score that
    // orders the bare `/` menu (slash/mru.rs).
    if (cmd.source === 'skill') {
      const pending = catalog(useChatStore.getState(), 'commands')?.pending
      if (pending) {
        await pending
        if (!currentScope() || taRef.current?.value !== text) return
      }
      if (catalog(useChatStore.getState(), 'commands')?.error) {
        pushToast('技能状态加载失败，请刷新后重试')
        return
      }
    }
    const current = matchSlash(`/${cmd.name}`)?.cmd
    if (!currentScope() || !current || current.id !== cmd.id || current.source !== cmd.source) {
      unavailable()
      return
    }
    if (current.disabled) {
      pushToast(`/${current.name} 已停用`)
      return
    }
    if (chips?.length && !current.source) {
      pushToast('请单独执行本地命令，或在斜杠前加空格发送原文')
      return
    }
    const { expandedText, blocks } = buildComposerBlocks(args, chips ?? [])
    const images = blocks.filter((block) => block.type === 'image')
    if (images.length && !canUseImages(useChatStore.getState())) {
      pushToast('当前模型不支持图片输入')
      return
    }
    bumpSlashRecency(current.id ?? current.name)
    setSlashDismissed(true)
    setText('')
    clearChips()
    try {
      await current.run(expandedText, images)
    } catch (e) {
      if (!currentScope()) return
      useChatStore.getState().appendLocalEntry({
        kind: 'error',
        text: `/${cmd.name} 执行失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
    if (!useUiStore.getState().overlay && !hasPendingEnterAction()) taRef.current?.focus()
  }

  /** 把 [start, end) 换成 `insert` 并回传新整行（TUI accept_slash_completion）。 */
  const spliceLine = (start: number, end: number, insert: string): string => {
    const next = text.slice(0, start) + insert + text.slice(end)
    setText(next)
    setSlashSel(0)
    setPendingCaret(next.length)
    return next
  }

  /** 接受当前高亮行：只改写文本、不执行（Tab / 鼠标点击走这条）。 */
  const acceptSelected = (index = slashSelClamped): string | null => {
    if (!slashOpen || !currentScope()) return null
    if (inArgsPhase) {
      const row = slashArgMatches[index]
      if (!row || !parts) return null
      return spliceLine(parts.argsStart, text.length, row.arg.insertText)
    }
    const cmd = slashMatches[index]?.cmd
    if (!cmd || cmd.disabled || !matchSlash(`/${cmd.name}`)) return null
    return spliceLine(0, text.length, slashCommandInsertText(cmd))
  }

  /** 整行执行：能解析成命令且参数完备才消费，否则交回 caller 发原文。 */
  const executeLine = (line: string): boolean => {
    const hit = matchSlash(line)
    if (!hit || !isSlashInvocationComplete(line)) return false
    void runSlashCommand(hit.cmd, hit.args)
    return true
  }

  /**
   * Enter on a `/…` line — TUI `agent_view/prompt.rs` 的斜杠下拉分支：
   * - 命令阶段、输入词与高亮命令完全一致且参数完备 → 直接执行；
   * - 其余一律先接受高亮行：插入文本带尾空格 = 进下一层并保持展开
   *   （`/effort ` → 强度档），不带 = 接受完就地执行（`/clea` → `/clear`）；
   * - 菜单被 Esc 关过后 Enter 撞上「参数还没给」的行 → 重新展开菜单，
   *   既不报错也不把命令当原文发给 agent。
   * 返回 false = 本 hook 没消费，caller 按普通 prompt 发送。
   */
  const slashEnter = (picked?: number): boolean => {
    if (!slashLine) return false
    if (!currentScope() || useChatStore.getState().guestIdentity) return true
    const typed = matchSlash(text)
    if (!typed && picked == null && isReservedSlash(text)) return unavailable()
    if (typed?.cmd.disabled) {
      pushToast(`/${typed.cmd.name} 已停用`)
      return true
    }
    const index = picked ?? slashSelClamped
    // Validate typed model IDs and levels verbatim. The first fuzzy match
    // may belong to another provider or be a different effort (high / xhigh).
    if (inArgsPhase && parts.args.trim() && picked == null && index === 0 &&
        (modelArgs || parts.cmd.preferTypedArgs?.(parts.args))) {
      return executeLine(text)
    }
    if (slashOpen && rowCount > 0) {
      const before = text
      if (inArgsPhase) {
        const row = slashArgMatches[index]
        const next = acceptSelected(index)
        if (next == null || !row) return false
        // 参数行的尾空格 = 还要接着输入（`/workflow pause `、`/loop 5m `）。
        if (row.arg.insertText.endsWith(' ')) return true
        return executeLine(next)
      }
      const cmd = slashMatches[index]?.cmd
      if (!cmd) return false
      if (cmd.disabled) {
        pushToast(`/${cmd.name} 已停用`)
        return true
      }
      const current = matchSlash(`/${cmd.name}`)?.cmd
      if (!current || current.id !== cmd.id || current.source !== cmd.source) return unavailable()
      if (isExactTypedCommand(before, cmd) && isSlashInvocationComplete(before)) {
        void runSlashCommand(cmd, '')
        return true
      }
      const chains = !!cmd.argHint
      const next = acceptSelected(index)
      if (next == null) return false
      if (chains) return true
      return executeLine(next)
    }
    // 命令阶段零匹配：若同步读取已命中完整命令（例如状态刚切回 idle），直接执行；否则交回 caller 发送原文。
    if (slashOpen) {
      if (typed && isSlashInvocationComplete(text)) {
        void runSlashCommand(typed.cmd, typed.args)
        return true
      }
      return false
    }
    // 菜单关着（Esc 过 / 外点掉）：参数还没给 → 补全并重新展开，既不报错
    // 也不把命令当原文发给 agent。命令层的行先补出分隔符再展开。
    const hit = matchSlash(text)
    if (hit && hit.cmd.suggestArgs && !isSlashInvocationComplete(text)) {
      if (parseSlashLine(text)?.inCommand) {
        spliceLine(0, text.length, slashCommandInsertText(hit.cmd))
        setSlashDismissed(false)
        return true
      }
      if (filterSlashArgs(text).length > 0) {
        setSlashDismissed(false)
        return true
      }
    }
    if (hit) {
      void runSlashCommand(hit.cmd, hit.args)
      return true
    }
    return false
  }

  // Enter can race the first read. Re-resolve the typed token against the
  // winning list before allowing unknown text through the composer.
  const waiting = useRef<Promise<void> | undefined>(undefined)
  useEffect(() => () => { waiting.current = undefined }, [text, workspace, chips])
  const submitSlash = (fallback: () => Promise<void>) => {
    if (!slashLine) return false
    const state = useChatStore.getState()
    const active = catalog(state, 'commands')
    const hit = matchSlash(text)
    if (hit && hit.cmd.name !== 'help' && hit.cmd.source !== 'skill') return slashEnter()
    const pending = active?.error && (!hit || hit.cmd.source === 'skill') ? read('commands') : active?.pending
    if (!pending) return slashEnter()
    if (waiting.current === pending) return true
    waiting.current = pending
    void pending.then(() => {
      if (waiting.current !== pending) return
      waiting.current = undefined
      if (!currentScope() || taRef.current?.value !== text) return
      const latest = catalog(useChatStore.getState(), 'commands')
      if (!latest || latest.pending) return
      const resolved = matchSlash(text)
      if (resolved) void runSlashCommand(resolved.cmd, resolved.args)
      else if (latest.error) pushToast('命令列表加载失败，请刷新后重试')
      else if (!slashEnter()) void fallback()
    })
    return true
  }

  // Re-arm the menu when the input no longer starts with "/" (fresh
  // slash reopens; Esc/click dismissals survive continued typing).
  useEffect(() => {
    if (!text.startsWith('/')) setSlashDismissed(false)
  }, [text])

  // Click outside the composer chrome dismisses the slash menu.
  useEffect(() => {
    if (!slashOpen) return
    const onDown = (e: MouseEvent) => {
      if (
        composerChromeRef.current &&
        !composerChromeRef.current.contains(e.target as Node)
      ) {
        setSlashDismissed(true)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [slashOpen, composerChromeRef])

  return {
    slashOpen,
    slashLiteral,
    slashPhase: phase,
    slashSel,
    setSlashSel,
    slashSelClamped,
    slashRowCount: rowCount,
    slashMatches,
    slashArgMatches,
    /** 参数阶段属于哪条命令（表头显示它的名字）。 */
    slashArgCommand: inArgsPhase ? parts?.cmd : undefined,
    runSlashCommand,
    acceptSelected,
    slashEnter,
    submitSlash,
    refresh: commandKey ? refresh : undefined,
    catalogError: workflowArgs ? workflows?.error : entry?.error,
    catalogPending: !!(workflowArgs ? workflows : entry)?.pending,
    setSlashDismissed,
  }
}

/** 输入的首词是否正好就是这条命令（名字或别名，大小写不敏感）。 */
function isExactTypedCommand(line: string, cmd: SlashCommand): boolean {
  const token = line.slice(1).split(/\s/)[0].toLowerCase()
  return (
    cmd.name.toLowerCase() === token ||
    (cmd.aliases ?? []).some((a) => a.toLowerCase() === token)
  )
}
