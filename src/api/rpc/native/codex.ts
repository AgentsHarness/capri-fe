import { SESSION_PATH } from '../../types/session.generated'
import { check, field, operation, optional, select, type ActionSection } from './forms'
import { codexSettings } from './codexSettings'
import { codexStreams } from './codexStreams'

const memory = operation('codex.memory', SESSION_PATH.CodexMemory)
const editMemory = operation('codex.memory.manage', SESSION_PATH.CodexMemoryManage, { write: true })
const projects = operation('codex.projects', SESSION_PATH.CodexProjects)
const editProjects = operation('codex.projects.manage', SESSION_PATH.CodexProjectsManage, { write: true })
const context = operation('codex.context', SESSION_PATH.CodexContext)
const editContext = operation('codex.context.manage', SESSION_PATH.CodexContextManage, { write: true })
const submissions = operation('codex.submissions.manage', SESSION_PATH.CodexSubmissionsManage, { write: true, live: true })
const turns = operation('codex.turns', SESSION_PATH.CodexTurns)
const editTurn = operation('codex.turns.manage', SESSION_PATH.CodexTurnsManage, { write: true, live: true })
const market = operation('codex.marketplace', SESSION_PATH.CodexMarketplace)
const editMarket = operation('codex.marketplace.manage', SESSION_PATH.CodexMarketplaceManage, { write: true, workspace: 'mkdir' })
const plugin = operation('codex.plugins.manage', SESSION_PATH.CodexPluginsManage, { write: true, workspace: 'mkdir' })
const roots = operation('codex.skills.manage', SESSION_PATH.CodexSkillsRoots, { write: true })
const apps = operation('codex.apps', SESSION_PATH.CodexApps)
const page = [optional('limit', '每页条数', 'integer', { min: 1 }), optional('cursor', '下一页游标')]
const ordering = select('sortDirection', '顺序', ['desc', 'asc'])
const project = field('projectId', '项目 ID')
const section = field('sectionId', '分区 ID')
const name = field('name', '名称')
const projectInfo = [optional('roots', '根目录（绝对路径）', 'lines'), optional('metadata', '元数据', 'object')]
const appearance = [optional('icon', '图标'), optional('color', '颜色')]
const attachment = [field('attachmentType', '附件类型'), field('identityKey', '唯一标识')]
const queued = field('queuedSubmissionId', '队列项 ID')
const text = field('text', '消息内容', 'multiline')
const turnId = field('turnId', '回合 ID')
const deferImages = check('deferImages', '按需加载图片', true)
const outputOptions = {
  '{"commandExecution":true}': '命令输出',
  '{"mcpToolCall":true}': 'MCP 调用结果',
  '{"commandExecution":true,"mcpToolCall":true}': '命令和 MCP 调用结果',
}
const deferOutput = optional('deferOutput', '暂不读取', 'object', { choices: Object.keys(outputOptions), choiceLabels: outputOptions })
export const codexImage = turns('image', '查看回合图片', [
  turnId, field('itemId', '条目 ID'), field('index', '内容位置（从 0 开始）', 'integer', { initial: '0', min: 0, max: 4294967295 }),
  optional('sourceKey', '图片来源标识'),
], { description: '也可以在回合和条目列表里直接选择图片。生成的图片位置为 0。' })
const turnSettings = [optional('serviceTier', '服务等级'), optional('summary', '推理摘要（auto / concise / detailed / none）'),
  optional('approvalsReviewer', '审批方（user / auto_review）')]
const remote = field('remotePluginId', '远程插件 ID')
const share = [select('discoverability', '可见性', ['PRIVATE', 'UNLISTED', 'LISTED']),
  field('shareTargets', '共享范围', 'array', { initial: '[]', hint: '[{"principalId":"ID","principalType":"user","role":"reader"}]' })]
const pluginSource = [field('pluginName', '插件名'), optional('marketplacePath', '本地市场绝对路径'), optional('remoteMarketplaceName', '远程市场名')]

export const codexActions: ActionSection[] = [
  { name: '会话', actions: [
    context('overview', '会话信息'),
    context('occurrences', '在当前会话内查找', [field('searchTerm', '关键词'), ...page]),
    context('timeline', '时间线', page),
    context('metadata', '回合元数据', [optional('turnId', '回合 ID'), ...page]),
    context('loaded', '当前进程已加载的线程', page),
    editContext('read', '标为已读'), editContext('unread', '标为未读'),
    editContext('git', '更新 Git 信息', [optional('branch', '分支'), optional('sha', '提交 SHA'), optional('originUrl', '远程仓库地址')]),
    editContext('settings', '更新会话设置', [optional('personality', '人格（none / friendly / pragmatic）'),
      optional('multiAgentMode', '委派方式（explicitRequestOnly / proactive）'), ...turnSettings, optional('disabledPluginIds', '禁用的插件 ID', 'lines')]),
    editContext('plan', '准备已批准的计划', [field('markdown', '计划 Markdown', 'multiline'), optional('attachmentPath', '附件路径')]),
    editContext('inject', '导入原生条目', [field('items', 'Responses API 条目', 'array')], { confirm: '将这些条目加入当前 Codex 会话上下文。' }),
  ] },
  { name: '记忆', actions: [
    memory('read', '查看会话记忆'),
    memory('status', '长期记忆状态', [optional('minConsolidatedThreads', '已合并线程数下限', 'integer', { min: 0 })]),
    editMemory('mode', '设置会话记忆', [select('mode', '记忆模式', ['enabled', 'disabled'])]),
    editMemory('compress', '压缩原生历史文件', [], { confirm: '在本机执行 Codex 历史文件压缩。' }),
    editMemory('reset', '重置全部长期记忆', [], { confirm: '将清除这台 Host 上 Codex 保存的全部长期记忆，影响其他会话。' }),
  ] },
  { name: '项目', actions: [
    projects('list', '项目列表', [select('sortKey', '排序依据', ['position', 'recencyAt']), ordering, ...page]),
    projects('read', '项目详情', [project]),
    editProjects('create', '创建项目', [name, ...projectInfo], { description: '根目录留空时使用当前工作区。' }),
    editProjects('import', '将当前会话导入新项目', [name, ...projectInfo]),
    editProjects('assign', '将当前会话移入项目', [project]),
    editProjects('update', '更新项目', [project, optional('name', '新名称'), ...projectInfo]),
    editProjects('move', '移动项目', [project, optional('beforeProjectId', '移到此项目之前（留空移到末尾）')]),
    editProjects('delete', '删除项目', [project], { confirm: '删除指定的 Codex 项目。' }),
    projects('sections', '会话分区列表', page),
    editProjects('createSection', '创建分区', [name, ...appearance]),
    editProjects('updateSection', '更新分区', [section, optional('name', '新名称'), ...appearance]),
    editProjects('moveSection', '将会话移入分区', [section, optional('beforeThreadId', '移到此线程之前')]),
    editProjects('deleteSection', '删除分区', [section], { confirm: '从 Codex 移除该分区。' }),
  ] },
  { name: '附件', actions: [
    context('attachments', '会话附件', page),
    context('owners', '查找附件归属', [...attachment, check('archived', '查询归档会话'), ...page]),
    editContext('addAttachment', '附加原生数据', [...attachment, field('payload', '附件数据', 'json')]),
    editContext('removeAttachment', '移除附件', attachment, { confirm: '从当前会话移除指定附件。' }),
  ] },
  { name: '原生队列', actions: [
    { title: '读取 Codex 队列', key: 'codex.submissions', path: SESSION_PATH.CodexSubmissions, fields: page },
    submissions('add', '发送到 Codex 队列', [text], { description: 'Codex 会在空闲时自动开始下一轮。' }),
    submissions('update', '编辑队列项', [queued, text]),
    submissions('reorder', '重新排序', [field('queuedSubmissionIds', '按新顺序填写全部队列项 ID', 'lines')]),
    submissions('delete', '移除队列项', [queued], { confirm: '从原生队列移除该消息。' }),
    { title: '立即开始队列项', key: 'codex.submissions.manage', path: SESSION_PATH.CodexSubmissionStart, write: true,
      fields: [optional('queuedSubmissionId', '队列项 ID（留空选第一条）')] },
  ] },
  { name: '回合', actions: [
    turns('list', '回合列表', [select('itemsView', '内容范围', ['summary', 'full', 'notLoaded']), ordering, ...page, deferImages]),
    turns('items', '回合条目列表', [optional('turnId', '回合 ID'), ordering, ...page,
      optional('anchorItemId', '起始条目 ID（需指定回合，与游标二选一）'), deferOutput, deferImages]),
    turns('read', '读取指定条目', [turnId, field('itemIds', '条目 ID', 'lines'), deferOutput, deferImages]),
    codexImage,
    turns('collaboration', '协作模式'),
    editTurn('settings', '调整正在执行的回合', [optional('model', '模型'), optional('effort', '推理强度'), ...turnSettings],
      { description: '需要正在执行的回合，并在 Codex 中启用 step_model_switching。' }),
    editTurn('attach', '为当前回合附加执行环境', [field('environmentId', '环境 ID')]),
    editTurn('prediction', '请求后续预测', [field('sourceTurnId', '来源回合 ID')],
      { description: '需要支持 thread/prediction/request 的 Codex 版本。' }),
    editTurn('guardianReview', '请求 Guardian 审查', [field('toolCall', '工具调用', 'object'), optional('rootEvidence', '上下文证据', 'object')]),
    editTurn('guardianApprove', '复核并批准被拒绝的操作', [field('event', 'Guardian 评估事件', 'object')], { confirm: '批准上述 Guardian 曾拒绝的操作，允许 Codex 继续执行。' }),
    turns('terminals', '后台终端', page),
    editTurn('clean', '清理全部后台终端', [], { confirm: '停止当前会话的全部后台终端。' }),
  ] },
  { name: '技能', actions: [
    roots('set', '设置额外技能目录', [field('extraRoots', '绝对路径', 'lines')]),
    roots('clear', '清空额外技能目录', [], { confirm: '移除 Codex 的全部额外技能搜索路径。' }),
    market('skill', '读取远程技能', [field('remoteMarketplaceName', '远程市场名'), remote, field('skillName', '技能名')]),
  ] },
  { name: '插件', actions: [
    market('list', '浏览插件市场', [check('forceRefetch', '强制更新目录'), optional('marketplaceKinds', '市场类型', 'lines')]),
    market('search', '搜索插件', [field('searchTerm', '关键词'), select('scope', '范围', ['global', 'workspace', 'personal']), ...page]),
    market('details', '插件详情', pluginSource),
    plugin('install', '安装插件', pluginSource, { confirm: '从选定市场安装插件，插件可以在 Host 上执行代码。' }),
    plugin('toggle', '切换插件状态', [field('pluginId', '插件 ID（名称@市场）'), check('enabled', '启用', true)]),
    plugin('uninstall', '卸载插件', [field('pluginId', '插件 ID')], { confirm: '卸载该 Codex 插件。' }),
    plugin('reconcile', '同步已安装插件', [optional('reason', '原因')]),
    editMarket('add', '添加插件市场', [field('source', '来源'), optional('refName', '分支或标签'), optional('sparsePaths', '稀疏检出路径', 'lines')]),
    editMarket('upgrade', '升级插件市场', [optional('marketplaceName', '市场名（留空更新全部）')]),
    editMarket('remove', '移除插件市场', [field('marketplaceName', '市场名')], { confirm: '从 Codex 移除该市场。' }),
    market('shares', '共享插件列表'),
    plugin('share', '共享本地插件', [field('pluginPath', '插件绝对路径'), optional('remotePluginId', '远程插件 ID'), ...share], { confirm: '将插件内容上传到 Codex 并按指定范围共享。' }),
    plugin('targets', '修改共享范围', [remote, ...share], { confirm: '更新此插件的可见性和访问名单。' }),
    plugin('checkout', '获取共享插件', [remote]),
    plugin('unshare', '删除远程共享', [remote], { confirm: '删除该插件的远程共享。' }),
  ] },
  { name: '应用', actions: [
    apps('list', '应用目录', [check('forceRefetch', '强制刷新'), ...page]),
    apps('installed', '已连接应用', [check('forceRefresh', '强制刷新')]),
    apps('details', '应用详情', [field('appIds', '应用 ID', 'lines'), check('includeTools', '包含工具', true)]),
  ] },
  ...codexStreams,
  ...codexSettings,
]
