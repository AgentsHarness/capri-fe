import { paneService } from '../../store/paneScope'
import { chatFor } from '../../store/chat/store'
import type { ExtensionsTab } from '../../store/chat/types'
import { catalog } from '../../store/chat/commandCatalog'
import { uiFor } from '../../store/ui'
import type { SlashCommand, SlashArgItem } from '../registry'
import { sharedFor } from '../shared'
import { catalogsFor } from '../catalogs'
import {
  imagineInstruction,
  imagineUsageMessage,
  imagineVideoInstruction,
  imagineVideoUsageMessage,
} from './imagine'

// ── /workflow（TUI slash/commands/workflow.rs + shell resolve 对齐）────
// 单复数是两个命令：/workflow（复数带 s 是目录浏览）是操作命令——
// `runs` 打开运行面板；pause/resume/stop/save 复用 store 的
// workflowControl / saveWorkflowScript；其余形式（launch、裸调用）原文
// 透传给 shell（TUI PassThrough），busy 时由 sendPrompt 进队列。
// Shell 接受的 manage op（xai-grok-shell slash_commands.rs resolve）：
// `/workflow pause|resume|stop|save [run]` 与倒序 `/workflow <run> pause`
// （op 大小写不敏感）；`runs` 仅在无附加参数时是 op，带参数时仍是
// 名为 runs 的 workflow 的 launch。
const WORKFLOW_MANAGE_OPS = new Set(['pause', 'resume', 'stop', 'save'])
type WorkflowManageOp = 'pause' | 'resume' | 'stop' | 'save'

// ── /loop（TUI slash/commands/loop_cmd.rs 语义移植）─────────────────
// 只把形如 `^\d+[smhd]$` 且数字非 0 的首 token 当 interval（仅用于即时
// 回执预览）；不匹配时整串都是 prompt，留给 agent 推导真实调度。
// `/loop` 不再自造中文指令：原文 `/loop <args>` 透传给 host，由 shell
// 的 PROMPT_COMMANDS 通道（gate: Scheduler）拦截并展开。
const LOOP_INTERVAL_RE = /^([1-9]\d*)([smhd])$/

function isLoopIntervalToken(token: string): boolean {
  const m = LOOP_INTERVAL_RE.exec(token)
  if (!m) return false
  // TUI rejects tokens that overflow u64; mirror with safe-integer check.
  return Number.isSafeInteger(Number(m[1]))
}

function parseLoopArgs(args: string): { interval?: string; promptText: string } {
  const trimmed = args.trim()
  const sp = trimmed.search(/\s/)
  const first = sp === -1 ? trimmed : trimmed.slice(0, sp)
  const rest = sp === -1 ? '' : trimmed.slice(sp + 1).trim()
  if (rest && isLoopIntervalToken(first)) return { interval: first, promptText: rest }
  return { promptText: trimmed }
}

/** "5m" → "5 分钟"（回执文案用，中文无单复数区分）。 */
function loopIntervalToHuman(token: string): string {
  const m = LOOP_INTERVAL_RE.exec(token)
  if (!m) return token
  const unit = { s: '秒', m: '分钟', h: '小时', d: '天' }[m[2] as 's' | 'm' | 'h' | 'd']
  return `${Number(m[1])} ${unit}`
}

/** `/workflow` verbs (TUI WORKFLOW_OPS; `runs` is a complete invocation). */
const WORKFLOW_OPS: { op: string; desc: string; chains: boolean }[] = [
  { op: 'runs', desc: '查看运行列表', chains: false },
  { op: 'pause', desc: '暂停一个运行', chains: true },
  { op: 'resume', desc: '恢复一个运行', chains: true },
  { op: 'stop', desc: '停止一个运行', chains: true },
  { op: 'save', desc: '把运行的脚本存成 workflow', chains: true },
]

/** Can `op` act on this run? (TUI WorkflowRunChoice::can_pause/_resume/_stop/_save) */
function runOperable(op: string, run: { status: string; script?: string }): boolean {
  switch (op) {
    case 'pause':
      return run.status === 'active'
    case 'resume':
      return run.status === 'user_paused' || run.status === 'cancelled'
    case 'stop':
      return !['interrupted', 'complete', 'completed', 'failed', 'cancelled'].includes(
        run.status,
      )
    case 'save':
      return !!run.script
    default:
      return true
  }
}

export const grokCommandsFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)
  const { useUiStore } = uiFor(pane)
  const { currentModel, effortItems, err, note, sendPrompt } = sharedFor(pane)
  const { openAgentsModal, openMcpCatalog } = catalogsFor(pane)

  /** /hooks /plugins /skills /workflows — extensions modal on its tab. */
  function openExtensionsCmd(tab: ExtensionsTab) {
    useChatStore.getState().openExtensions(tab)
  }

  /** run handle 按 runId 或名称匹配（TUI 建议填充的是 run.name）。 */
  function findWorkflowRun(handle: string) {
    const q = handle.toLowerCase()
    return Object.values(useChatStore.getState().workflowRuns).find(
      (r) => r.runId.toLowerCase() === q || r.name.toLowerCase() === q,
    )
  }

  /** 缺少/未知 run handle 时给中文提示，不猜一个 run（TUI manage_run_items
   *  只把本会话已知的 run 列入建议）。 */
  function workflowRunMissingHint(handle: string | undefined) {
    const runs = Object.values(useChatStore.getState().workflowRuns)
    if (handle) {
      err(
        runs.length > 0
          ? `未找到工作流运行「${handle}」。当前运行: ${runs.map((r) => r.name).join('、')}`
          : `未找到工作流运行「${handle}」（当前会话没有运行记录）`,
      )
      return
    }
    err(
      runs.length > 0
        ? `用法: /workflow pause|resume|stop|save <运行 ID 或名称>。当前运行: ${runs
            .map((r) => r.name)
            .join('、')}`
        : '用法: /workflow pause|resume|stop|save <运行 ID 或名称> — 当前会话没有运行记录，先用 /workflow <名称> 启动一个 workflow',
    )
  }

  function runWorkflowControl(op: WorkflowManageOp, handle: string) {
    const st = useChatStore.getState()
    if (!handle) {
      workflowRunMissingHint(undefined)
      return
    }
    const run = findWorkflowRun(handle)
    if (!run) {
      workflowRunMissingHint(handle)
      return
    }
    if (op === 'save') {
      void st.saveWorkflowScript(run.runId)
      return
    }
    st.workflowControl(run.runId, op)
  }

  /**
   * `/workflow` candidates. Three phases (TUI workflow.rs suggest_args):
   * verbs + installed names → the verb's runnable set → a launch name's flags.
   * `matchText` always carries the already-typed head, because the args filter
   * matches the WHOLE args string and an accept replaces it wholesale.
   */
  function workflowItems(argsQuery: string): SlashArgItem[] {
    const head = argsQuery.replace(/^\s*/, '')
    const sp = head.search(/\s/)
    const first = sp === -1 ? head : head.slice(0, sp)
    const lower = first.toLowerCase()
    // An exact verb lists this session's runs; a verb still being typed stays
    // on the first phase so names keep ranking.
    if (WORKFLOW_MANAGE_OPS.has(lower)) {
      return Object.values(useChatStore.getState().workflowRuns)
        .filter((r) => runOperable(lower, r))
        .map((r) => ({
          display: r.name,
          matchText: `${lower} ${r.name}`,
          insertText: `${lower} ${r.name}`,
          description: r.status.replace(/_/g, ' '),
        }))
    }
    if (sp === -1) {
      const items: SlashArgItem[] = (catalog(useChatStore.getState(), 'workflows')?.data ?? []).map((w) => ({
        display: w.name,
        matchText: w.name,
        insertText: `${w.name} `,
        description: w.description,
      }))
      for (const o of WORKFLOW_OPS) {
        items.push({
          display: o.op,
          matchText: o.op,
          insertText: o.chains ? `${o.op} ` : o.op,
          description: o.desc,
        })
      }
      return items
    }
    const saved = (catalog(useChatStore.getState(), 'workflows')?.data ?? []).find((w) => w.name.toLowerCase() === lower)
    if (!saved) return []
    const tail = head.slice(first.length + 1).replace(/^\s*/, '')
    const nameHead = head.slice(0, head.length - tail.length)
    const effortValue = tail.match(/^--effort\s+(.*)$/)
    if (effortValue) {
      const valueHead = head.slice(0, head.length - effortValue[1].length)
      return effortItems(currentModel()).map((e) => ({
        display: e.display,
        matchText: `${valueHead}${e.matchText}`,
        insertText: `${valueHead}${e.insertText}`,
        description: e.description,
      }))
    }
    if (/\s/.test(tail)) return []
    const flags: SlashArgItem[] = []
    for (const [flag, desc] of [
      ['--agent-budget', '限制子代理调用总数'],
      ['--effort', '本次运行的强度档'],
    ] as const) {
      if (flag.startsWith(tail)) {
        flags.push({
          display: flag,
          matchText: `${nameHead}${flag}`,
          insertText: `${nameHead}${flag} `,
          description: desc,
        })
      }
    }
    return flags
  }

  const grokCommands: SlashCommand[] = [
    {
      name: 'recap',
      extension: { key: 'grok.recap', when: 'session' },
      description: '生成「我在哪」摘要',
      run: () => void useChatStore.getState().requestRecap(),
    },
    {
      name: 'btw',
      extension: { key: 'grok.btw', when: 'session' },
      description: '旁路提问：不打断当前回合，答案以独立区块展示',
      argHint: '<question>',
      run: (args) => {
        const q = args.trim()
        if (!q) {
          err('用法: /btw <问题>，例如 /btw 这个改动会影响哪些文件')
          return
        }
        // 与 /loop 不同：busy 中也必须立即发出（旁路问题不占 prompt 队列、
        // 不排队）——走 store 的 askBtw 直发 x.ai/btw。
        void useChatStore.getState().askBtw(q)
      },
    },
    {
      name: 'loop',
      extension: { key: 'grok.loop', when: 'prompt' },
      preferTypedArgs: args => !/^\d+$/.test(args.trim()),
      description: '创建定时任务',
      argHint: '[interval] <prompt>',
      argsRequired: true,
      // 间隔只是首 token，提示词正文还得自己打：候选带尾空格，接受后菜单让位。
      suggestArgs: (q) => {
        if (/\s/.test(q.trim())) return []
        return ['1m', '5m', '15m', '30m', '1h', '2h', '6h', '12h', '1d'].map(
          (token) => ({
            display: token,
            matchText: token,
            insertText: `${token} `,
            description: loopIntervalToHuman(token),
          }),
        )
      },
      run: (args) => {
        const trimmed = args.trim()
        const { interval, promptText } = parseLoopArgs(trimmed)
        if (!promptText) {
          err('用法: /loop [间隔] [提示词...]，例如 /loop 5m 检查测试状态；不写间隔时 agent 会询问运行频率')
          return
        }
        // 原文透传（TUI PROMPT_COMMANDS 通道）：shell 收到以 /loop 开头的
        // prompt 会拦截并展开成 loop_schedule_instruction（scheduler gate
        // 通过时），fire mode 由 host 决定。与 agent 广播命令的 pass-through
        // run 一致——busy 时由 sendPrompt 走 prompt 队列。
        note(
          interval
            ? `已请求定时任务：每 ${loopIntervalToHuman(interval)} · ${promptText}（实际调度以 agent 创建的 scheduler_create 为准）`
            : `已请求定时任务：调度中… · ${promptText}（agent 会确认运行频率并创建 scheduler_create）`,
        )
        sendPrompt(`/loop ${trimmed}`)
      },
    },
    // ── /imagine（TUI slash/commands/imagine.rs 语义移植）─────────────
    // shell 把 imagine / imagine-video 烧成 PAGER_COMMAND_KEYS 保留名
    // （xai-grok-shell slash_commands.rs:487-597），agent 不广播、同名
    // skill 也占用不了——只能本地实现。指令文本复刻自 xai-grok-tools-api
    // 的 imagine_instruction / imagine_video_instruction（见 imagine.ts，
    // agent 侧改名需同步）。TUI 效果：显示文本是用户敲的
    // `/imagine <描述>`，发给模型的是指令块——send 的 text/blocks 分离
    // 与 InjectSkill 的 display_text/prompt_blocks 同构。工具可用性由
    // agent 侧决定（无 image_gen 或档位受限时 agent 会直接说明）。
    {
      name: 'imagine',
      extension: { key: 'grok.media', when: 'prompt' },
      description: '根据文字描述生成图片',
      argHint: '<description>',
      run: (args) => {
        const prompt = args.trim()
        if (!prompt) {
          note(imagineUsageMessage())
          return
        }
        sendPrompt(`/imagine ${prompt}`, [
          { type: 'text', text: imagineInstruction(prompt) },
        ])
      },
    },
    {
      name: 'imagine-video',
      extension: { key: 'grok.media', when: 'prompt' },
      description: '根据文字描述生成视频（从一张源图开始）',
      argHint: '<description>',
      run: (args) => {
        const prompt = args.trim()
        if (!prompt) {
          note(imagineVideoUsageMessage())
          return
        }
        sendPrompt(`/imagine-video ${prompt}`, [
          { type: 'text', text: imagineVideoInstruction(prompt) },
        ])
      },
    },
    {
      name: 'plan',
      extension: { key: 'grok.mode', when: 'mode' },
      description: '切换计划模式（开启或关闭）',
      run: () => {
        void useChatStore.getState().togglePlanMode()
      },
    },
    {
      name: 'view-plan',
      extension: { key: 'grok.plan', when: 'session' },
      aliases: ['show-plan', 'plan-view'],
      description: '查看当前会话的 plan 正文（弹窗）',
      run: () => {
        const st = useChatStore.getState()
        if (!st.sessionId) {
          err('查看失败: 无活动会话')
          return
        }
        // 弹窗自己按优先级取正文（host plan.md → 待应答审批请求 → 滚动区
        // exit_plan_mode 工具输出），都没有才显示空态/任务清单兜底；这里不
        // 预设「有没有 plan」的判断——TUI 也是先打开预览再报 no plan。
        useUiStore.getState().openOverlay({ kind: 'plan-viewer' })
      },
    },
    // ── 模式 / 权限（Shift+Tab 循环的斜杠入口）────────────────────────
    {
      name: 'always',
      extension: { key: 'grok.mode', when: 'mode' },
      aliases: ['always-approve'],
      description: '切换始终允许模式（再执行关闭；plan 下叠加为 plan·always）',
      run: () => void useChatStore.getState().setAlwaysApproveMode(),
    },
    {
      name: 'auto',
      extension: { key: 'grok.mode', when: 'mode' },
      description: '切换自动模式（再执行关闭；plan 下叠加为 plan·auto）',
      run: () => void useChatStore.getState().setAutoMode(),
    },
    {
      name: 'permissions-reset',
      extension: { key: 'grok.mode', when: 'mode' },
      description: '重置已记忆的权限规则',
      run: () => void useChatStore.getState().resetPermissions(),
    },
    // ── workflow（TUI /workflow 单数 + /workflows 复数语义）──────────────
    {
      name: 'workflow',
      extension: { key: 'grok.workflows', when: 'prompt', manage: true },
      argumentCatalog: 'workflows',
      preferTypedArgs: () => true,
      description: '启动已保存的 workflow、查看运行列表、管理运行（pause/resume/stop/save）',
      argHint: '<名称> [--agent-budget N] [--effort LEVEL] [args] | runs | pause|resume|stop|save [名称]',
      suggestArgs: workflowItems,
      run: (args) => {
        const trimmed = args.trim()
        // `/workflow runs`：精确 op（大小写不敏感，TUI workflow.rs run）→
        // 打开运行面板。带附加参数时不拦截（shell 当作名为 runs 的 launch）。
        if (trimmed.toLowerCase() === 'runs') {
          useUiStore.getState().openOverlay({ kind: 'workflow-panel' })
          return
        }
        const tokens = trimmed.split(/\s+/).filter(Boolean)
        const [first, second] = tokens
        const firstOp = first && WORKFLOW_MANAGE_OPS.has(first.toLowerCase())
          ? (first.toLowerCase() as WorkflowManageOp)
          : undefined
        if (firstOp) {
          // op 前置：run handle 取整段剩余文本（shell 的 run_id 允许空格）。
          runWorkflowControl(firstOp, tokens.slice(1).join(' '))
          return
        }
        // 倒序形式 `/workflow <run> pause`（shell second_is_final_op，必须
        // 恰好两个 token，否则仍是 launch）。
        if (tokens.length === 2 && second && WORKFLOW_MANAGE_OPS.has(second.toLowerCase())) {
          runWorkflowControl(second.toLowerCase() as WorkflowManageOp, first)
          return
        }
        // launch 与裸调用（文本概览由 shell 给）：原样透传，与 TUI
        // PassThrough("/workflow [args]") 一致；busy 时 sendPrompt 进队列。
        sendPrompt(trimmed ? `/workflow ${trimmed}` : '/workflow')
      },
    },
    {
      name: 'workflows',
      extension: { key: 'grok.workflows', when: 'session' },
      description: '浏览已安装的 workflow 目录',
      run: () => openExtensionsCmd('workflows'),
    },
    // ── memory system (TUI /memory /flush /dream /remember) ────────────
    {
      name: 'memory',
      extension: { key: 'grok.memory', when: 'session' },
      advanced: true,
      aliases: ['mem'],
      description: '浏览/管理记忆（弹窗内可开关记忆、删除笔记）',
      // TUI 1.0.35: /memory takes no arguments — toggling moved into the modal
      // (`t`), and the shell's own `memory` builtin now only opens the browser.
      run: (args) => {
        if (args.trim()) {
          err(
            '/memory 不带参数：打开后用 t 开关记忆、/ 搜索、x 删除。',
          )
          return
        }
        useChatStore.getState().openMemory()
      },
    },
    {
      name: 'flush',
      extension: { key: 'grok.memory', when: 'idle', manage: true },
      advanced: true,
      description: '立即保存当前会话知识到记忆',
      run: () => void useChatStore.getState().memoryFlush(),
    },
    {
      name: 'dream',
      extension: { key: 'grok.memory', when: 'idle', manage: true },
      advanced: true,
      description: '执行记忆整合（consolidation）',
      run: () => void useChatStore.getState().memoryDream(),
    },
    {
      name: 'remember',
      extension: { key: 'grok.memory', when: 'idle', manage: true },
      advanced: true,
      description: '记一条笔记到记忆',
      argHint: '[note]',
      run: (args) => {
        const note = args.trim()
        if (!note) {
          err('用法: /remember <笔记内容>，例如 /remember 暂存部署使用 eu-west 集群')
          return
        }
        // POST /api/memory-rewrite → _x.ai/memory/rewrite：LLM 改写不落盘
        // （host 无保存端点，TUI 的落盘是本地文件写入），结果作为滚动区
        // 反馈呈现。
        void useChatStore.getState().rememberNote(note)
      },
    },
    {
      name: 'mcps',
      extension: { key: 'grok.mcp', when: 'ready' },
      description: '查看 MCP 服务器状态和工具列表',
      run: openMcpCatalog,
    },
    // ── 扩展模态（TUI /hooks /plugins /skills）─────────────
    {
      name: 'hooks',
      extension: { key: 'grok.hooks', when: 'session' },
      description: '打开扩展面板 — Hooks',
      run: () => openExtensionsCmd('hooks'),
    },
    {
      name: 'plugins',
      extension: { key: 'grok.plugins', when: 'ready' },
      description: '打开扩展面板 — Plugins',
      run: () => openExtensionsCmd('plugins'),
    },
    {
      name: 'skills',
      extension: { key: 'grok.skills', when: 'session' },
      description: '打开扩展面板 — Skills',
      run: () => openExtensionsCmd('skills'),
    },
    {
      name: 'agents',
      extension: { key: 'grok.agents', when: 'ready' },
      advanced: true,
      aliases: ['config-agents'],
      description: '查看 agent 定义，设置默认、启停（对新会话生效）',
      run: () => openAgentsModal('agents'),
    },
    {
      name: 'personas',
      extension: { key: 'grok.personas', when: 'ready' },
      advanced: true,
      description: '创建、查看、删除人格',
      run: () => openAgentsModal('personas'),
    },
  ]

  return { grokCommands }
})

export const { grokCommands } = grokCommandsFor()
