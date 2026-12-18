import { SESSION_PATH } from '../../types/session.generated'
import { check, field, operation, optional, select, type ActionSection, type StreamControls } from './forms'
import { grokCodeActions } from './grokCode'
import { grokServices } from './grokServices'

const sessions = { key: 'grok.sessions' } as const
const editSession = { key: 'grok.sessions.manage', write: true } as const
const skills = { key: 'grok.skills.manage', write: true } as const
const git = { key: 'grok.git' } as const
const gitWrite = { key: 'grok.git.manage', write: true, workspace: 'gitWrite' } as const
const fsWrite = { key: 'grok.fs.manage', write: true, workspace: 'mkdir' } as const
const inspect = { key: 'grok.plugins.inspect', path: SESSION_PATH.GrokPluginsInspect } as const
const manage = { key: 'grok.plugins.manage', path: SESSION_PATH.GrokPluginsManage, write: true, workspace: 'mkdir' } as const
const system = { key: 'grok.system', path: SESSION_PATH.GrokSystemInspect } as const
const admin = { key: 'grok.system.manage', path: SESSION_PATH.GrokSystemManage, write: true, workspace: 'mkdir' } as const
const path = field('path', '文件路径')
const plugin = field('name', '插件名')
const marketPlugin = [field('source', '市场源地址或路径'), field('path', '插件在市场中的相对路径')]
const source = field('name', 'Git 地址、GitHub 仓库或本地路径')
const terminal = operation('grok.terminal', SESSION_PATH.GrokTerminal)
const control = operation('grok.terminal.manage', SESSION_PATH.GrokTerminalManage,
  { write: true, live: true, transient: true, workspace: 'mkdir' })
const streamId = field('streamId', '终端 ID')
const env = optional('env', '环境变量（名称与字符串值）', 'object')
const dimensions = [field('rows', '行数', 'integer', { initial: '24', min: 1, max: 65535 }),
  field('cols', '列数', 'integer', { initial: '80', min: 1, max: 65535 })]
const read = terminal('list', '查看终端和输出', [optional('streamId', '终端 ID（留空列出当前会话的终端）')])
const input = control('input', '发送输入', [streamId, optional('text', '输入', 'multiline'), check('newline', '追加回车', true)])
const stop = control('stop', '终止进程', [streamId], { confirm: '终止选定的进程。交互式终端会一同关闭。' })
export const grokTerminalControls: Record<string, StreamControls> = { grokPty: { read, input, stop }, grokProcess: { read, stop } }
const worktree = field('idOrPath', '工作树 ID 或路径')
const stash = check('stashIfDirty', '暂存未提交改动', true)
const preview = check('dryRun', '仅预览', true)
const force = check('force', '强制执行')
const pid = optional('pid', '进程 PID', 'integer', { min: 1 })
const newSession = field('newSessionId', '新会话 ID', 'text', { initial: '$uuid', hint: 'UUID' })
const fromWorktree = [field('sourceWorktreePath', '源工作树'), newSession,
  optional('label', '标签'), optional('gitRef', '分支或提交'),
  optional('copyMode', '复制模式', 'text', { choices: ['clean', 'dirty'], choiceLabels: { clean: '仅已提交内容', dirty: '包含未提交改动' } }),
  optional('worktreeType', '工作树类型', 'text', { choices: ['linked', 'standalone', 'git'] })]
const grove = '需要在 Host 上启用 Grove。'

export const grokActions: ActionSection[] = [
  ...grokCodeActions,
  { name: '终端', actions: [
    read,
    control('open', '打开交互式终端', [optional('name', '终端名称'), optional('shell', 'Shell 路径'), ...dimensions, env],
      { confirm: '在当前工作区以 Host 用户身份打开终端。' }),
    control('run', '运行独立命令', [field('command', '可执行程序'), optional('args', '参数（字符串数组）', 'array'), env],
      { confirm: '在当前工作区以 Host 用户身份执行命令。' }),
    input, control('resize', '调整交互式终端大小', [streamId, ...dimensions]),
    terminal('wait', '等待命令结束并读取输出', [streamId], { transient: true }), stop,
    control('release', '释放终端', [streamId], { confirm: '关闭终端，终止其中的进程并释放输出记录。' }),
  ] },
  { name: '会话', actions: [
    { ...sessions, title: '会话状态', path: SESSION_PATH.GrokSessionState, filename: 'grok-state.json' },
    { ...sessions, title: '输入历史', path: SESSION_PATH.GrokPromptHistory },
    { ...sessions, title: '原生会话列表', path: SESSION_PATH.GrokSessionsList },
    { ...sessions, title: '工作区会话摘要', path: SESSION_PATH.GrokSessionSummariesSessionList, directoryKey: 'workspaceDirectory' },
    { ...sessions, title: '工作区列表', path: SESSION_PATH.GrokWorkspacesList, fields: [optional('query', '关键词'),
      optional('kind', '类别'), optional('pageSize', '每页条数', 'integer', { min: 1 }), optional('pageToken', '下一页标记')] },
    { ...system, title: '导出完整记录', action: 'export', filename: 'grok-session.md' },
    { ...editSession, title: '导入会话', path: SESSION_PATH.GrokSessionImport,
      fields: [newSession, field('state', '会话状态', 'object', { hint: '粘贴「会话状态」导出的 JSON，需包含 summary' }),
        optional('updates', '更新记录', 'array', { hint: '按时间排列的原生会话更新数组' })],
      confirm: '在当前工作目录下将所填记录导入新的 Grok 会话。' },
    { ...editSession, title: '修复会话', path: SESSION_PATH.GrokSessionRepair, fields: [preview], confirm: '按所选模式检查或修复会话。' },
    { ...editSession, title: '附加本地工作区', path: SESSION_PATH.GrokSessionAddLocalWorkspace, description: '仅适用于 Grok 的 chat 类型会话。',
      fields: [optional('meta', '工作区元数据', 'object')] },
    { ...sessions, title: '定位工作树原目录', path: SESSION_PATH.GrokSessionResolveWorktreeResume },
    { ...editSession, title: '重新加载会话', path: SESSION_PATH.GrokSessionRehydrate, directoryKey: 'sourceCwd',
      fields: [field('repoRoot', '仓库根目录', 'text', { initial: '$cwd' }), optional('worktreePath', '工作树路径')], confirm: '用指定仓库与工作树重新加载 Grok 会话。' },
    { ...editSession, title: '生成 Grok 分享链接', path: SESSION_PATH.GrokSessionShare, confirm: '将当前会话内容提交给 Grok 创建原生分享链接。' },
    { key: 'grok.subagent', title: '查看子代理状态和输出', path: SESSION_PATH.GrokSubagent,
      fields: [field('subagentId', '子代理 ID'), optional('waitSeconds', '等待完成的秒数', 'integer', { min: 0, max: 45 })] },
    { ...admin, action: 'armCompact', title: '下一回合自动压缩上下文', confirm: '让 Grok 在下一回合开始时执行自动压缩。' },
  ] },
  { name: '技能', actions: [
    { key: 'grok.skills', title: '读取技能配置', path: SESSION_PATH.GrokSkillsConfig },
    { ...skills, title: '添加技能', path: SESSION_PATH.GrokSkillsAdd, fields: [field('path', '技能路径或名称')] },
    { ...skills, title: '移除技能', path: SESSION_PATH.GrokSkillsRemove, fields: [field('name', '技能名称或路径')], confirm: '从当前技能库移除该技能。' },
    { ...skills, title: '刷新技能基线', path: SESSION_PATH.GrokSkillsRefreshBaseline },
    { ...skills, title: '重置技能', path: SESSION_PATH.GrokSkillsReset, confirm: '将当前目录的技能设置还原到基线。' },
  ] },
  { name: 'MCP', actions: [
    { key: 'grok.mcp', title: '查看服务认证状态', path: SESSION_PATH.GrokMCPAuthStatus },
    { key: 'grok.mcp.manage', title: '设置 MCP 服务', path: SESSION_PATH.GrokMCPSetup, write: true,
      fields: [field('serverName', '服务名称'), field('values', '设置项', 'object', { hint: '{"key":"value"}' })] },
    { key: 'grok.mcp.manage', title: '更新会话 MCP 服务', path: SESSION_PATH.GrokSessionUpdateMCPServers, write: true,
      fields: [field('mcpServers', 'ACP 服务列表', 'array')], confirm: '替换当前会话的 MCP 服务列表。' },
  ] },
  { name: '插件', actions: [
    { ...inspect, title: '会话已加载的插件', action: 'loaded' },
    { ...manage, title: '重新加载插件', action: 'reload' },
    { ...manage, title: '添加本地插件路径', action: 'addPath', fields: [path], confirm: '信任并从该路径加载插件。插件可以在 Host 上运行代码。' },
    { ...manage, title: '移除本地插件路径', action: 'removePath', fields: [path] },
    { ...inspect, title: '可用插件', action: 'available' },
    { ...inspect, title: '插件详情', action: 'details', fields: [plugin] },
    { ...inspect, title: '校验清单', action: 'validate', fields: [field('name', '插件目录', 'text', { initial: '$cwd' })] },
    { ...manage, title: '安装插件', action: 'install', fields: [source], confirm: '信任此来源并安装插件。插件可以在 Host 上运行代码。' },
    { ...manage, title: '启用插件', action: 'enable', fields: [plugin] },
    { ...manage, title: '停用插件', action: 'disable', fields: [plugin] },
    { ...manage, title: '更新插件', action: 'update', fields: [optional('name', '插件名（留空更新全部）')], confirm: '从原来源更新所选插件。' },
    { ...manage, title: '卸载插件', action: 'uninstall', fields: [plugin, check('keepData', '保留插件数据', true)], confirm: '卸载插件及同一仓库内的关联组件。' },
    { ...manage, title: '创建本地发布标签', action: 'tag', fields: [field('name', '插件目录'), preview, force],
      confirm: '按清单版本预览或创建本地 Git 标签。' },
    { ...manage, title: '创建并推送发布标签', action: 'publish', workspace: 'gitSync', fields: [field('name', '插件目录'), preview, force],
      confirm: '关闭预览后，按清单版本创建 Git 标签并推送到远程仓库。' },
    { ...inspect, title: '市场源与插件', action: 'sources' },
    { ...inspect, title: '浏览各市场的组件目录', action: 'market' },
    { ...manage, title: '按市场路径安装插件', action: 'marketInstall', fields: marketPlugin, workspace: 'gitSync',
      confirm: '从指定的市场安装该插件。插件可以在 Host 上运行代码。' },
    { ...manage, title: '按市场路径更新插件', action: 'marketUpdate', fields: marketPlugin, workspace: 'gitSync', confirm: '同步指定来源并更新该插件。' },
    { ...manage, title: '按市场路径卸载插件', action: 'marketUninstall', fields: marketPlugin, confirm: '卸载所选市场内的这个插件。' },
    { ...inspect, title: '内置 Agent 与技能包', action: 'bundle' },
    { ...manage, title: '同步内置资源包', action: 'syncBundle', fields: [force], workspace: 'gitSync', confirm: '从 Grok 更新本机的 Agent、角色和技能缓存。' },
    { ...manage, title: '添加市场源', action: 'addSource', fields: [source, optional('ref', '分支、标签或提交'), force] },
    { ...manage, title: '刷新市场源', action: 'refreshSource', fields: [optional('name', '来源（留空刷新全部）')] },
    { ...manage, title: '移除市场源', action: 'removeSource', fields: [field('name', '市场源')], confirm: '移除来源并卸载来自该源的插件。' },
  ] },
  { name: '文件', actions: [
    { key: 'grok.fs', title: '列出目录', path: SESSION_PATH.GrokFSList, fields: [
      field('path', '目录', 'text', { initial: '$cwd' }), optional('depth', '深度', 'integer', { min: 1 }),
      optional('offset', '跳过条数', 'integer', { min: 0 }), optional('limit', '每页条数', 'integer', { min: 1 }),
      // Grok passes excludeGlobs verbatim to ignore's OverrideBuilder. Its
      // includeGlobs field prepends !, which reverses a positive filter.
      optional('excludeGlobs', '路径筛选（每行一个 glob，以 ! 开头表示排除）', 'lines', { hint: '*.ts\n!*.test.ts' }),
      check('includeHidden', '包含隐藏文件', true), check('followSymlinks', '跟随符号链接', true), check('respectGitIgnore', '应用 Git 忽略规则', true),
    ] },
    { key: 'grok.fs', title: '检查路径', path: SESSION_PATH.GrokFSExists, fields: [path] },
    { key: 'grok.fs', title: '读取文件', path: SESSION_PATH.GrokFSReadFile, fields: [
      path, select('encoding', '传输编码', ['utf8', 'base64']),
      optional('offset', '起始字节', 'integer', { min: 0 }), optional('length', '读取字节数', 'integer', { min: 1 }),
      optional('maxBytes', '分段读取字节上限', 'integer', { min: 1 }), optional('maxLines', '完整文本行数上限', 'integer', { min: 1 }),
    ] },
    { ...fsWrite, title: '写入文件', path: SESSION_PATH.GrokFSWriteFile, fields: [path, optional('content', '文件内容', 'multiline'), check('createDirs', '自动创建目录', true)], confirm: '覆盖该文件。内容留空会清空文件。' },
    { ...fsWrite, title: '删除文件', path: SESSION_PATH.GrokFSDeleteFile, fields: [path], confirm: '从 Host 永久删除该文件。' },
  ] },
  { name: 'Git', actions: [
    { ...git, title: '当前提交', path: SESSION_PATH.GrokGitCurrentCommit },
    { ...git, title: '查询 PR 状态', path: SESSION_PATH.GrokPRStatus, fields: [field('branch', '分支')] },
    { ...gitWrite, title: '检出指定提交', path: SESSION_PATH.GrokGitCheckoutCommit, fields: [field('commit', '提交'), stash], confirm: '切换当前仓库的检出位置。' },
    { ...gitWrite, title: '检出会话 HEAD', path: SESSION_PATH.GrokGitCheckoutSessionHead, fields: [stash], confirm: '切换到当前会话记录的 HEAD。' },
    { ...admin, title: 'Grove 惰性克隆', action: 'clone', workspace: 'gitSync', description: grove,
      fields: [field('name', '仓库地址'), optional('directory', '目标目录'), optional('ref', '分支')] },
  ] },
  { name: '工作树', actions: [
    { ...git, title: '列出工作树', path: SESSION_PATH.GrokGitWorktreeList, fields: [optional('repo', '仓库'), optional('type', '类型', 'lines'), check('includeAll', '包含全部状态')] },
    { ...git, title: '查看工作树', path: SESSION_PATH.GrokGitWorktreeShow, fields: [worktree] },
    { ...gitWrite, title: '从工作树复制', path: SESSION_PATH.GrokGitWorktreeCreateFromWorktree, fields: fromWorktree },
    { ...gitWrite, title: '同步复制工作树', path: SESSION_PATH.GrokGitWorktreeCreateFromWorktreeSync, fields: fromWorktree },
    { ...gitWrite, title: '应用工作树', path: SESSION_PATH.GrokGitWorktreeApply,
      fields: [field('worktreePath', '工作树路径'), optional('mode', '模式（默认覆盖）', 'text', {
        choices: ['overwrite', 'merge'], choiceLabels: { overwrite: '覆盖', merge: '合并' },
      })], confirm: '应用工作树内容，可能覆盖本地改动。' },
    { ...gitWrite, title: '抢救工作树文件', path: SESSION_PATH.GrokGitWorktreeSalvage, description: grove, fields: [worktree, field('out', '输出目录')] },
    { ...gitWrite, title: '分离工作树', path: SESSION_PATH.GrokGitWorktreeDetach, description: grove,
      fields: [worktree, check('allowCopy', '允许复制')], confirm: '将所选工作树从仓库分离。' },
    { ...gitWrite, title: '移除工作树', path: SESSION_PATH.GrokGitWorktreeRemove, fields: [worktree, preview, force], confirm: '按所选模式预览或移除工作树。' },
    { ...gitWrite, title: '清理残留文件', path: SESSION_PATH.GrokGitWorktreeCleanArtifacts, description: grove, fields: [worktree], confirm: '清除当前工作树的残留文件。' },
    { ...gitWrite, title: '回收旧工作树', path: SESSION_PATH.GrokGitWorktreeGC, fields: [optional('maxAge', '保留时长', 'text', { hint: '7d / 24h / 30m' }), preview, force], confirm: '按所选保留时长和模式预览或回收工作树。' },
    { ...git, title: '数据库位置', path: SESSION_PATH.GrokGitWorktreeDBPath },
    { ...git, title: '数据库统计', path: SESSION_PATH.GrokGitWorktreeDBStats },
    { ...gitWrite, title: '重建工作树数据库', path: SESSION_PATH.GrokGitWorktreeDBRebuild, confirm: '扫描工作树并重建 Grok 工作树数据库。' },
  ] },
  { name: '批处理', actions: [
    { key: 'grok.batch', title: '单次运行', path: SESSION_PATH.GrokBatch, write: true, workspace: 'mkdir', timeoutMs: 610000,
      description: '在当前目录启动独立的 Grok 会话，运行结束后返回完整输出。',
      fields: [{ ...select('inputType', '输入来源', ['文本', '文件', '内容块']), local: true },
        field('prompt', '请求', 'multiline', { when: { key: 'inputType', values: ['文本'] } }),
        field('promptFile', 'Host 上的提示文件', 'text', { when: { key: 'inputType', values: ['文件'] } }),
        field('blocks', '多模态内容块', 'array', { hint: '[{"type":"text","text":"…"}]', when: { key: 'inputType', values: ['内容块'] } }),
        optional('model', '模型'), optional('effort', '推理强度'),
        optional('turns', '最大轮数', 'integer', { min: 1 }), select('format', '输出格式', ['json', 'plain', 'stream-json', 'streaming-json', 'streaming-messages-json']),
        { ...check('deltas', '包含增量消息'), when: { key: 'format', values: ['stream-json', 'streaming-messages-json'] } },
        check('verbatim', '原样发送请求'), optional('schema', 'JSON Schema', 'object'),
        { ...check('useSystemFile', '从文件读取系统提示'), local: true },
        optional('system', '系统提示覆盖', 'multiline', { when: { key: 'useSystemFile', values: [false] } }),
        field('systemFile', '系统提示文件', 'text', { when: { key: 'useSystemFile', values: [true] } }),
        optional('rules', '附加规则', 'multiline'), optional('agent', '代理名称或定义路径'), optional('agents', '子代理定义', 'object'),
        optional('permission', '权限模式', 'text', { choices: ['default', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions', 'plan'] }),
        optional('sandbox', '沙箱配置'), optional('directories', '附加目录', 'lines'),
        optional('tools', '允许的内置工具', 'lines'), optional('excluded', '移除的内置工具', 'lines'),
        optional('allow', '权限允许规则', 'lines'), optional('deny', '权限拒绝规则', 'lines'),
        check('worktree', '新建 Git 工作树'),
        optional('treeName', '工作树名称', 'text', { when: { key: 'worktree', values: [true] } }),
        optional('treeRef', '起始分支、标签或提交', 'text', { when: { key: 'worktree', values: [true] } }),
        check('noWeb', '关闭网页搜索'), check('noPlan', '关闭计划模式'), check('noSubagents', '关闭子代理'), check('noMemory', '关闭记忆')],
      confirm: '使用以上权限和工具配置在当前目录运行 Grok。' },
  ] },
  { name: '运行环境', actions: [
    { ...system, title: '查看运行中的服务和会话数量', action: 'registries' },
    { ...system, title: '运行版本', action: 'version' },
    { ...system, title: '终端诊断', action: 'doctor' },
    { ...system, title: '项目配置来源', action: 'inspect' },
    { ...system, title: '磁盘用量', action: 'du' },
    { ...admin, title: '清理孤立数据', action: 'cleanOrphans', confirm: '移除 Grok 目录中的孤立数据。' },
    { ...admin, title: '导出本地追踪', action: 'trace', description: '保存到本机 Grok 的 trace-exports 目录。' },
    { ...system, title: '检查更新', action: 'updates' },
    { ...admin, title: '安装 CLI 更新', action: 'update', fields: [optional('name', '版本（默认最新）')], confirm: '更新当前 Host 上的 Grok CLI。' },
    { ...admin, title: '初始化托管配置', action: 'setup', confirm: '从 Grok 获取托管配置并安装到当前 Host。' },
    { ...system, title: 'Leader 列表', action: 'leaders' },
    { ...system, title: 'Leader 详情', action: 'leaderInfo', fields: [pid] },
    { ...admin, title: '启动 Leader', action: 'startLeader', description: '服务跟随本机 Host 运行，可在 Leader 列表查看状态。' },
    { ...system, title: 'Worker 状态', action: 'workerStatus', fields: [pid] },
    { ...admin, title: '启动 Worker', action: 'startWorker', workspace: 'gitSync',
      fields: [optional('name', 'Worker 名称'), optional('maxAgents', '并发 Agent 上限', 'integer', { min: 1 })],
      description: '使用本机已有的 Cursor 配置。启动后可用返回的 PID 查询 Worker 注册状态。',
      confirm: '向 Cursor Cloud Agents 注册这台机器并开放当前仓库，允许它领取和执行云端任务。' },
    { ...admin, title: '停止 Worker', action: 'stopWorker', fields: [pid], confirm: '注销该 Worker 并释放它领取的任务。' },
    { ...admin, title: '停止所有 Leader', action: 'stopLeaders', confirm: '将停止本机全部 Grok Leader，其他客户端的会话也可能被中断。' },
  ] },
  ...grokServices,
]
