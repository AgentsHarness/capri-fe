import { paneService } from '../store/paneScope'
/** Slash menu, exact invocation and second-level argument completion. */
import { findModel, modelAccess, modelBusy, modelRows, readModels } from '../store/chat/modelCatalog'
import { modelTitle } from '../store/chat/model'
import { canDeleteSessionDirectly } from '../store/chat/runtimes'
import { workspaceCwd, workspaceScope } from '../store/chat/workspace'
import { commandRuntimeFor, reservedTokens } from './runtime'
import { loadBool, saveBool } from '../lib/storage'
import { resolveEffort } from '../lib/modelEffort'
import { chatFor } from '../store/chat/store'
import { uiFor } from '../store/ui'
import { canShowCodexDialog, useThemeStore } from '../store/theme'
import { getTheme, THEMES } from '../theme/palettes'
import type { ContentBlock } from '../api/types'
import type { Extension } from '../store/chat/extensions'
import { sharedFor, parseBudgetTokens } from './shared'
import { grokCommandsFor } from './grok/commands'
import { dshCommandsFor } from './dsh'
import { catalogsFor } from './catalogs'
import { slashRecencyScore } from './recency'
import { fmtBytes } from '../format'
import { renderTranscript, safeExportFilename } from '../lib/exportTranscript'
import { KEY } from '../lib/keys'

export { parseBudgetTokens } from './shared'
export { registerMcpPanelOpener } from './catalogs'

export type SlashCommand = {
  extension?: { key: Extension; when: 'ready' | 'session' | 'idle' | 'prompt' | 'mode' | 'catalog'; manage?: boolean }
  advanced?: boolean
  argumentCatalog?: 'workflows'
  preferTypedArgs?: (args: string) => boolean
  name: string
  id?: string
  disabled?: boolean
  aliases?: string[]
  description: string
  argHint?: string
  /**
   * Local commands omit the origin. The menu groups runtime skills below
   * other advertised commands. Both send the native invocation via prompt.
   */
  source?: 'local' | 'agent' | 'skill'
  /**
   * Second-level argument candidates (TUI `SlashCommand::suggest_args`).
   * `argsQuery` is the raw text after the command token; returning an empty
   * list means this command has nothing to offer for that text. The menu
   * filters the result, so implementations list everything and ignore the
   * query unless the phase depends on it (`/workflow pause …`).
   */
  suggestArgs?: (argsQuery: string) => SlashArgItem[]
  /**
   * TUI `args_required`: with an empty argument string Enter does NOT run
   * the command — it completes the line to `/name ` and opens `suggestArgs`.
   * Only meaningful together with `suggestArgs`.
   */
  argsRequired?: boolean
  run: (args: string, images?: ContentBlock[]) => void | Promise<void>
}

/** One argument row of the slash menu (TUI slash/command.rs `ArgItem`). */
export type SlashArgItem = {
  /** Text shown in the menu. */
  display: string
  /** Text the filter matches against (TUI `match_text`). */
  matchText: string
  /** Text replacing the whole argument string when accepted. A trailing
   *  space means "more input expected" and keeps the menu open (TUI chains). */
  insertText: string
  /** Right-aligned explanation. */
  description: string
}

/** One filtered row for the slash menu (ranked, low score = better). */
export type SlashMatch = { cmd: SlashCommand; score: number }

// ── /multiline input mode (TUI /multiline) ─────────────────────────
// Persisted in localStorage; the composer reads it on every Enter to
// decide Enter/Shift+Enter semantics (off = Enter sends, on = Enter
// inserts a newline). Default off.
const MULTILINE_KEY = KEY.multiline

export function isMultilineEnabled(): boolean {
  return loadBool(MULTILINE_KEY, false)
}

function setMultilineEnabled(on: boolean): void {
  saveBool(MULTILINE_KEY, on)
}

function themeItems(): SlashArgItem[] {
  const { family } = getTheme(useThemeStore.getState().preference)
  return THEMES.map(({ id, name }) => ({
    display: name,
    description: id === family.id ? '当前主题' : '',
    matchText: name,
    insertText: id,
  }))
}

/** on/off pair for the two-state commands. */
function onOffItems(onDesc: string, offDesc: string): SlashArgItem[] {
  return [
    { display: 'on', matchText: 'on', insertText: 'on', description: onDesc },
    { display: 'off', matchText: 'off', insertText: 'off', description: offDesc },
  ]
}

/** ── `\/` literal-slash escape ─────────────────────────────────────── */

/** Prefix that turns a `/…` line back into a plain prompt. */
export const SLASH_ESCAPE = '\\/'

/** True when the line is escaped (`\/help`) — never a command, always text. */
export function isSlashEscaped(input: string): boolean {
  return input.trimStart().startsWith(SLASH_ESCAPE)
}

/** `\/help` → `/help` (no-op for anything else, incl. already-literal text). */
export function unescapeSlash(input: string): string {
  if (!isSlashEscaped(input)) return input
  const lead = input.length - input.trimStart().length
  return input.slice(0, lead) + input.slice(lead + 1)
}

/**
 * Inverse of {@link unescapeSlash} — prompt history stores the escaped
 * form, so recalling a literal `/…` prompt re-arms the escape instead of
 * turning the recall into a command run.
 */
export function escapeSlash(input: string): string {
  const t = input.trimStart()
  if (!t.startsWith('/') || t.startsWith(SLASH_ESCAPE)) return input
  // Only the backslash is added — `t` already carries the leading "/".
  return '\\' + t
}

/**
 * 「这行是原文，不是命令」的总判定，两种写法等价：
 * - `\/…` 显式转义；
 * - 行首空白 + `/…`（Slack 式，空格是全键盘最好按的转义键）。
 * 只在 trimStart 后仍以 `/` 开头时成立，普通草稿的前导空白不受影响。
 * 第三种情况不在此列：首词压根不匹配任何命令的行，由调用方直接放行。
 */
export function isSlashLiteral(input: string): boolean {
  if (isSlashEscaped(input)) return true
  const t = input.trimStart()
  return t.startsWith('/') && t.length !== input.length
}

/** 把「原文发送」的写法还原成真正要发给 agent 的文本。 */
export function literalSlashPayload(input: string, padding = false): string {
  // Pi recognizes extensions/templates again on RPC input at column zero.
  if (padding && isSlashLiteral(input)) return ` ${unescapeSlash(input).trimStart()}`
  const unescaped = unescapeSlash(input)
  return isSlashLiteral(unescaped) ? unescaped.trimStart() : unescaped
}

/** ── 二级参数候选（TUI slash/mod.rs 的 args 阶段）─────────────────── */

/** A `/name args` line split into its command and its args text. */
export type SlashLineParts = {
  cmd: SlashCommand
  /** 输入里的小写命令词（不含 `/`）。 */
  token: string
  /** 分隔符之后的原始参数文本（未 trim）。 */
  args: string
  /** `args` 在整行里的起始下标——参数阶段的替换从这里开始到行尾。 */
  argsStart: number
  /** 命令词后还没有分隔符（参数阶段尚未开始）。 */
  inCommand: boolean
}

/** One filtered argument row (ranked, low score = better). */
export type SlashArgMatch = { arg: SlashArgItem; score: number }

/**
 * Text a command row inserts (TUI `SuggestionRow::from_command`): the
 * trailing space for arg-taking commands is what chains into the args phase.
 */
export function slashCommandInsertText(cmd: SlashCommand): string {
  return cmd.argHint ? `/${cmd.name} ` : `/${cmd.name}`
}

export const commandsFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)
  const { useUiStore } = uiFor(pane)
  const { currentModel, effortItems, err, note, notify, openSessionAction, sendPrompt } = sharedFor(pane)
  const { catalogClaims, effectiveCommands, forInvocation } = commandRuntimeFor(pane)
  const { grokCommands } = grokCommandsFor(pane)
  const { dshCommands } = dshCommandsFor(pane)
  const { catalogCommands } = catalogsFor(pane)

  /** ── feedback helpers (existing UI patterns only) ──────────────────── */
  function status(text: string) {
    useChatStore.setState({ statusText: text })
  }

  /**
   * Composer registers its model-menu opener here so `/model` with no args
   * can open the exact same menu the model caption button uses.
   */
  let modelMenuOpener: (() => void) | null = null
  function registerModelMenuOpener(fn: (() => void) | null): void {
    modelMenuOpener = fn
  }

  /** ── second-level argument candidates (TUI `suggest_args` builders) ─── */

  function modelItems(query: string): SlashArgItem[] {
    const rows = modelRows(useChatStore.getState())
    const current = currentModel()
    const prefix = rows.flatMap((row) => [row.modelId, row.name || ''])
      .filter((name) => name && query.toLowerCase().startsWith(`${name.toLowerCase()} `))
      .sort((a, b) => b.length - a.length)[0]
    const target = prefix && findModel(rows, prefix)
    if (target && target.reasoningEfforts?.length) return effortItems(target, `${query.slice(0, prefix.length)} `)
    return rows.map((row) => {
      const name = modelTitle(rows, row)
      const insert = row.name && findModel(rows, row.name) === row ? row.name : row.modelId
      return {
        display: `${name}${row.modelId === current?.modelId ? ' (current)' : ''}`,
        matchText: `${name} ${row.modelId}`,
        insertText: insert + (row.reasoningEfforts?.length ? ' ' : ''),
        description: row.description ?? row.modelId,
      }
    })
  }

  async function chooseModel(args: string, effortOnly = false) {
    const get = useChatStore.getState
    const access = modelAccess(get())
    if (!access.read || modelBusy(get())) return err('请在会话空闲时切换模型')
    const query = args.trim()
    if (!query && !effortOnly) return modelMenuOpener?.()
    if (!query) return err('用法: /effort <level>')
    if (!access.write || effortOnly && !access.effort) return err('当前运行时不支持此操作')
    const scope = workspaceScope(get())
    if (get().modelCatalogScope !== scope) {
      await readModels(get, useChatStore.setState)
      if (workspaceScope(get()) !== scope) return
    }
    const rows = modelRows(get())
    let model = effortOnly ? currentModel() : findModel(rows, query)
    let token = effortOnly ? query : ''
    if (!model && !effortOnly) {
      const parts = query.match(/^(.+?)\s+(\S+)$/)
      if (parts) {
        model = findModel(rows, parts[1])
        token = parts[2]
      }
    }
    if (!model) {
      if (effortOnly) return err('无效强度，无法确定当前模型，先用 /model 选择模型')
      return err(`请指定完整模型 ID。${rows.length ? `可用: ${rows.map((m) => m.modelId).join(', ')}` : '暂无可用模型'}`)
    }
    const offered = model.reasoningEfforts ?? []
    const active = model.modelId === currentModel()?.modelId && resolveEffort(offered, get().reasoningEffort)
    const effort = token ? resolveEffort(offered, token)
      : active || offered.find((o) => o.default)
    if (token && !effort) return err(`当前模型不支持强度「${token}」。可选: ${offered.map((o) => o.value).join(' / ') || '无'}`)
    return get().setModel(model.modelId, effort?.value)
  }

  const slashCommands: SlashCommand[] = [
    {
      name: 'new',
      aliases: ['clear'],
      description: '新建会话',
      run: () => {
        const state = useChatStore.getState()
        state.resetToEmpty(workspaceCwd(state))
      },
    },
    {
      name: 'resume',
      description: '打开会话历史，选择要恢复的会话',
      run: () => void useChatStore.getState().openHistory(),
    },
    {
      name: 'model',
      description: '切换模型（无参数打开模型菜单）',
      argHint: '[name [effort]]',
      suggestArgs: modelItems,
      run: (args) => chooseModel(args),
    },
    {
      name: 'effort', description: '设置推理强度', argHint: '[level]', argsRequired: true,
      suggestArgs: () => effortItems(currentModel()),
      run: (args) => chooseModel(args, true),
    },
    {
      name: 'theme',
      description: '切换主题（无参数循环切换）',
      argHint: '[name]',
      suggestArgs: () => themeItems(),
      run: (args) => {
        const { preference, setTheme } = useThemeStore.getState()
        const { family, polarity } = getTheme(preference)
        const query = args.trim().toLowerCase()
        const theme = query
          ? THEMES.find(item => item.id.startsWith(query))
          : THEMES.find(item => item.id !== family.id)
        if (!theme) {
          err(`未找到主题「${args.trim()}」。可用: Grok / Codex`)
          return
        }
        setTheme(theme[polarity])
        status(`主题: ${theme.name}`)
      },
    },
    {
      name: 'compact',
      description: '压缩当前会话上下文',
      argHint: '[说明]',
      run: (args) => useChatStore.getState().compactSession(args.trim() || undefined),
    },
    {
      name: 'rewind',
      description: '在原会话回退，选择范围后确认',
      run: () => useChatStore.getState().openRewind(),
    },
    {
      name: 'delete',
      description: '删除当前会话（需确认）',
      run: () => {
        const st = useChatStore.getState()
        if (!st.sessionId || !st.cwd) {
          err('删除失败: 无活动会话')
          return
        }
        if (!canDeleteSessionDirectly(st)) return
        const title = st.sessionTitle?.trim() || st.sessionId.slice(0, 8)
        if (canShowCodexDialog()) {
          openSessionAction('delete', workspaceScope(st), title, canDeleteSessionDirectly)
          return
        }
        if (!window.confirm(`确定永久删除会话「${title}」及其原生记录？删除后无法恢复。`)) return
        void st.deleteSession(st.sessionId, st.cwd)
      },
    },
    {
      name: 'rename',
      description: '重命名当前会话',
      argHint: '[title]',
      argsRequired: true,
      // TUI rename.rs: only while the args are still empty — a ghost row that
      // survives typed text would steal Enter.
      suggestArgs: (q) => {
        if (q.trim()) return []
        const title = (useChatStore.getState().sessionTitle ?? '').trim()
        if (!title || title === '--auto') return []
        return [
          {
            display: title,
            matchText: title,
            insertText: title,
            description: '当前标题',
          },
        ]
      },
      run: (args) => {
        const st = useChatStore.getState()
        if (!st.sessionId) {
          err('重命名失败: 无活动会话')
          return
        }
        let title = args.trim()
        if (!title) {
          if (canShowCodexDialog()) {
            openSessionAction('rename', workspaceScope(st), st.sessionTitle ?? '', s => !!s.sessionId)
            return
          }
          title = (window.prompt('新的会话标题', st.sessionTitle ?? '') ?? '').trim()
          if (!title) return
        }
        void st.renameSession(title)
      },
    },
    {
      name: 'fork',
      description: '完整复制对话，共用目录。--worktree 创建新工作树并复制未提交改动',
      argHint: '[--worktree|--no-worktree]',
      // 无尾空格：`/fork` 只吃前导旗标，旗标后再跟内容会被 run 判成不支持。
      suggestArgs: () => [
        {
          display: '--worktree',
          matchText: '--worktree',
          insertText: '--worktree',
          description: '在隔离 git worktree 中派生',
        },
        {
          display: '--no-worktree',
          matchText: '--no-worktree',
          insertText: '--no-worktree',
          description: '在当前目录派生',
        },
      ],
      run: (args) => {
        // TUI parse_fork_args parity: leading flags only; an unknown bareword
        // starts the directive — the FE has no first-prompt channel for a
        // fork, so reject it instead of silently ignoring the text.
        let worktree: boolean | undefined
        let rest = args.trimStart()
        for (;;) {
          const m = rest.match(/^(\S+)\s*([\s\S]*)$/)
          if (!m) break
          const [, flag, after] = m
          if (flag === '--worktree') {
            if (worktree === false) {
              err('--worktree 与 --no-worktree 互斥')
              return
            }
            if (worktree === true) {
              err('--worktree 重复指定')
              return
            }
            worktree = true
          } else if (flag === '--no-worktree') {
            if (worktree === true) {
              err('--worktree 与 --no-worktree 互斥')
              return
            }
            if (worktree === false) {
              err('--no-worktree 重复指定')
              return
            }
            worktree = false
          } else {
            break
          }
          rest = after.trimStart()
        }
        if (rest) {
          err('FE 暂不支持 fork 首条提示；请先 fork，再在新会话中发送该内容')
          return
        }
        void useChatStore.getState().forkSession(worktree === undefined ? {} : { worktree })
      },
    },
    {
      name: 'search',
      aliases: ['find', 'grep'],
      description: '搜索工作区文件内容（结果按文件分组，复制 路径:行号）',
      argHint: '[pattern]',
      run: (args) => {
        useChatStore.getState().openContentSearch(args.trim())
      },
    },
    {
      name: 'session-info',
      description: '查看当前会话信息（弹窗：ID/模型/上下文/回合等）',
      run: () => void useUiStore.getState().openOverlay({ kind: 'session-info' }),
    },
    {
      name: 'context',
      description: '查看上下文明细（占比/分类/估算）',
      run: () => void useUiStore.getState().openOverlay({ kind: 'context' }),
    },
    {
      name: 'usage',
      aliases: ['cost'],
      description: '查看本会话 token / 费用用量（弹窗）',
      run: () => void useUiStore.getState().openOverlay({ kind: 'session-usage' }),
    },
    {
      name: 'copy',
      description: '复制最近一条助手回复到剪贴板',
      run: async () => {
        const st = useChatStore.getState()
        const last = [...st.entries]
          .reverse()
          .find((e) => e.kind === 'assistant' && !!e.text.trim())
        if (!last || last.kind !== 'assistant') {
          err('没有可复制的助手回复')
          return
        }
        try {
          await navigator.clipboard.writeText(last.text)
          notify('已复制最近一条回复到剪贴板', 'success')
        } catch (e) {
          notify(`复制失败: ${e instanceof Error ? e.message : String(e)}`, 'error')
        }
      },
    },
    {
      name: 'export',
      description: '导出当前会话为 Markdown（无参数复制到剪贴板，带文件名下载）',
      argHint: '[filename]',
      run: async (args) => {
        const st = useChatStore.getState()
        if (!st.sessionId) {
          err('没有可导出的会话')
          return
        }
        // FE 历史是分页加载的：只导出已加载部分，文件头/末尾如实标注
        // 可能还有未上翻加载的更早历史（TUI 服务端全量 transcript 在
        // Web 端不可得，host 亦无 export 端点——纯前端实现）。
        const md = renderTranscript(
          st.entries,
          {
            sessionId: st.sessionId,
            cwd: st.cwd,
            title: st.sessionTitle,
            modelName: st.modelName,
            historyLoadedStart: st.historyLoadedStart,
            historyHasMore: st.historyHasMore,
          },
          st.liveStream,
        )
        if (!md) {
          err('没有可导出的对话内容')
          return
        }
        const filename = args.trim()
        if (!filename) {
          try {
            await navigator.clipboard.writeText(md)
            notify('已复制会话转录到剪贴板', 'success')
          } catch (e) {
            notify(`复制失败: ${e instanceof Error ? e.message : String(e)}`, 'error')
          }
          return
        }
        try {
          const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' })
          const url = URL.createObjectURL(blob)
          const a = document.createElement('a')
          a.href = url
          a.download = safeExportFilename(filename)
          document.body.appendChild(a)
          a.click()
          a.remove()
          URL.revokeObjectURL(url)
          notify(`已导出为 ${a.download}（${fmtBytes(blob.size)}）`, 'success')
        } catch (e) {
          notify(`导出失败: ${e instanceof Error ? e.message : String(e)}`, 'error')
        }
      },
    },
    {
      name: 'timestamps',
      description: '切换滚动区时间戳显示',
      run: () => useChatStore.getState().toggleTimestamps(),
    },
    {
      name: 'multiline',
      description: '切换多行输入（on: Enter 换行、Shift+Enter 发送）',
      argHint: '[on|off]',
      suggestArgs: () =>
        onOffItems('Enter 换行，Shift+Enter 发送', 'Enter 发送，Shift+Enter 换行'),
      run: (args) => {
        const a = args.trim().toLowerCase()
        const next = a === 'on' ? true : a === 'off' ? false : !isMultilineEnabled()
        setMultilineEnabled(next)
        status(
          next
            ? 'multiline: 开（Enter 换行，Shift+Enter 发送）'
            : 'multiline: 关（Enter 发送，Shift+Enter 换行）',
        )
      },
    },
    {
      name: 'help',
      description: '显示全部命令',
      run: () => {
        const lines = mergedSlashCommands().filter(c => !c.advanced).map((c) => {
          const names = [c.name, ...(c.aliases ?? [])]
            .map((n) => `/${n}`)
            .join(' / ')
          return `${names}${c.argHint ? ` ${c.argHint}` : ''} — ${c.description}`
        })
        note(`可用命令:\n${lines.join('\n')}`)
      },
    },
    {
      name: 'goal',
      extension: { key: 'host.goal', when: 'session' },
      advanced: true,
      description: '设置 / 查看 / 管理自主目标',
      argHint: '[objective | status|pause|resume|clear]',
      // 目标描述是自由文本：候选照给，过滤不中时列表自然收起。
      suggestArgs: () => [
        { display: 'status', matchText: 'status', insertText: 'status', description: '查看当前目标' },
        { display: 'pause', matchText: 'pause', insertText: 'pause', description: '暂停目标' },
        { display: 'resume', matchText: 'resume', insertText: 'resume', description: '恢复目标' },
        { display: 'clear', matchText: 'clear', insertText: 'clear', description: '清除目标' },
      ],
      run: (args) => {
        const st = useChatStore.getState()
        const a = args.trim()
        if (!a) {
          // 无参 = status（与真 TUI 一致：/goal 无参查询当前目标状态）。
          st.goalStatus()
          return
        }
        const lower = a.toLowerCase()
        if (lower === 'status') {
          st.goalStatus()
          return
        }
        if (lower === 'pause') {
          st.goalPause()
          return
        }
        if (lower === 'resume') {
          st.goalResume()
          return
        }
        if (lower === 'clear') {
          st.goalClear()
          return
        }
        // 其余按目标描述处理: `<objective> [--budget <tokens>]`。budget 是
        // token 预算，由 host 的 goal 引擎强制执行（剥离后单独传参，不再
        // 拼进描述文字）。
        const budgetMatch = a.match(/--budget\s+([\d.]+[kKmM]?)/i)
        const objective = budgetMatch ? a.slice(0, budgetMatch.index).trim() : a
        if (!objective) {
          err(
            '用法: /goal <目标描述> [--budget <tokens>] 或 /goal status|pause|resume|clear',
          )
          return
        }
        const budget = budgetMatch ? parseBudgetTokens(budgetMatch[1]) : undefined
        void st.goalSet(objective, budget)
      },
    },
    // ── 设置（TUI F2 / /settings）───────────────────────────────────────
    {
      name: 'settings',
      aliases: ['config', 'preferences', 'prefs'],
      description: '打开设置',
      run: () => useUiStore.getState().openOverlay({ kind: 'settings' }),
    },
    ...grokCommands,
    ...dshCommands,
    ...catalogCommands,
  ]

  function mergedSlashCommands(): SlashCommand[] {
    return effectiveCommands(slashCommands, sendPrompt)
  }

  const reserved = reservedTokens(slashCommands)

  function isReservedSlash(input: string) {
    if (!input.startsWith('/')) return false
    const token = input.slice(1).split(/\s/)[0].toLowerCase()
    return !!token && (reserved.has(token) || !!catalogClaims(token))
  }

  /**
   * Parse "/name args" — exact match on name/aliases (case-insensitive),
   * over the merged local + agent command list.
   * Returns null for "/" alone and for unknown commands; the caller then
   * sends the line to the agent as a plain prompt (FE 放行，TUI 会报错).
   */
  function matchSlash(
    input: string,
  ): { cmd: SlashCommand; args: string } | null {
    const parts = parseSlashLine(input)
    if (!parts) return null
    return { cmd: forInvocation(parts.cmd), args: parts.cmd.source ? parts.args : parts.args.trim() }
  }

  /**
   * Fuzzy filter for the slash menu: substring over name+aliases+description,
   * ranked (name prefix < name contains < alias prefix < alias contains <
   * description). Exact names and aliases always precede partial matches.
   */
  function filterSlashCommands(input: string): SlashMatch[] {
    if (!input.startsWith('/')) return []
    const q = input.slice(1).split(/\s/)[0].trim().toLowerCase()
    const commands = mergedSlashCommands()
    if (!q) {
      // TUI bare-`/` menu key (slash/mod.rs MenuKey): group first (commands
      // < skills), then recency (commands only — "nothing ranks skills"),
      // then name. Stable sort with the list index as the final tiebreak so
      // never-used commands keep their registry order.
      const now = Date.now()
      return commands.filter(cmd => !cmd.advanced)
        .map((cmd, idx) => ({ cmd, idx }))
        .sort((a, b) => {
          const aSkill = a.cmd.source === 'skill' ? 1 : 0
          const bSkill = b.cmd.source === 'skill' ? 1 : 0
          if (aSkill !== bSkill) return aSkill - bSkill
          if (aSkill === 0) {
            const ra = slashRecencyScore(a.cmd.id ?? a.cmd.name, now)
            const rb = slashRecencyScore(b.cmd.id ?? b.cmd.name, now)
            if (ra !== rb) return rb - ra
          } else {
            const na = a.cmd.name.localeCompare(b.cmd.name)
            if (na !== 0) return na
          }
          return a.idx - b.idx
        })
        .map(({ cmd }) => ({ cmd, score: 0 }))
    }
    const out: SlashMatch[] = []
    for (const cmd of commands) {
      const name = cmd.name.toLowerCase()
      const aliases = (cmd.aliases ?? []).map((alias) => alias.toLowerCase())
      if (
        !`${name} ${aliases.join(' ')} ${cmd.description}`
          .toLowerCase()
          .includes(q)
      ) {
        continue
      }
      let score: number
      if (name === q || aliases.includes(q)) score = 0
      else if (name.startsWith(q)) score = 0.5
      else if (name.includes(q)) score = 1
      else if (aliases.some((a) => a.startsWith(q))) score = 2
      else if (aliases.some((a) => a.includes(q))) score = 3
      else score = 4
      out.push({ cmd, score })
    }
    // Ranked matches: score first, then recency (TUI fuzzy sort puts MRU
    // right after the match score), then name.
    const now = Date.now()
    out.sort(
      (a, b) =>
        a.score - b.score ||
        slashRecencyScore(b.cmd.id ?? b.cmd.name, now) - slashRecencyScore(a.cmd.id ?? a.cmd.name, now) ||
        a.cmd.name.localeCompare(b.cmd.name),
    )
    return out
  }

  /**
   * Split a line-start `/name args` for the menu. Only exact name/alias hits
   * resolve (TUI `parse_invocation`), so `/effor high` gives no args phase.
   */
  function parseSlashLine(input: string): SlashLineParts | null {
    if (!input.startsWith('/')) return null
    const body = input.slice(1)
    const sp = body.search(/\s/)
    const token = (sp === -1 ? body : body.slice(0, sp)).toLowerCase()
    if (!token) return null
    const cmd = mergedSlashCommands().find(
      (c) => c.name.toLowerCase() === token || c.aliases?.some((a) => a.toLowerCase() === token),
    )
    if (!cmd) return null
    if (sp === -1) {
      return { cmd, token, args: '', argsStart: input.length, inCommand: true }
    }
    const sep = /^\s*/.exec(body.slice(sp))?.[0].length ?? 1
    const argsStart = 1 + sp + sep
    return { cmd, token, args: input.slice(argsStart), argsStart, inCommand: false }
  }

  /**
   * Filter a command's argument candidates against the typed args, in the
   * same ladder as the command filter (match prefix < match contains <
   * anything else). Chained rows carry their already-typed head in `matchText`
   * (TUI's `manage_run_items` trick), so the whole args string matches at once.
   */
  function filterSlashArgs(input: string): SlashArgMatch[] {
    const parts = parseSlashLine(input)
    if (!parts || parts.inCommand || !parts.cmd.suggestArgs) return []
    const items = parts.cmd.suggestArgs(parts.args)
    const q = parts.args.trim().toLowerCase()
    if (!q) return items.map((arg) => ({ arg, score: 0 }))
    const out: SlashArgMatch[] = []
    for (const arg of items) {
      const match = arg.matchText.toLowerCase()
      if (!`${match} ${arg.description.toLowerCase()}`.includes(q)) continue
      const score = match.startsWith(q) ? 0 : match.includes(q) ? 1 : 2
      out.push({ arg, score })
    }
    // Array#sort is stable, so a rank keeps the builder's own order (effort
    // levels, workflow names before verbs).
    return out.sort((a, b) => a.score - b.score)
  }

  /**
   * TUI `is_command_complete`: an invocation with required-but-missing args is
   * NOT complete, so Enter completes it into the args phase instead of running
   * the command (that is what stops `/effort` + Enter from erroring).
   */
  function isSlashInvocationComplete(input: string): boolean {
    const hit = matchSlash(input)
    if (!hit) return true
    if (!hit.cmd.suggestArgs || !hit.cmd.argsRequired) return true
    return hit.args.trim().length > 0
  }

  return {
    registerModelMenuOpener, slashCommands, mergedSlashCommands, isReservedSlash, matchSlash,
    filterSlashCommands, parseSlashLine, filterSlashArgs, isSlashInvocationComplete,
  }
})

export const {
  registerModelMenuOpener, slashCommands, mergedSlashCommands, isReservedSlash, matchSlash,
  filterSlashCommands, parseSlashLine, filterSlashArgs, isSlashInvocationComplete,
} = commandsFor()
