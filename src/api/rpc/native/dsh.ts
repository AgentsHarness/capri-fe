import { SESSION_PATH } from '../../types/session.generated'
import { check, field, operation, optional, optionalCheck, select, type ActionSection, type Field } from './forms'
import { dshSettings } from './dshSettings'
import { dshMedia } from './dshMedia'

const edit = { write: true, workspace: 'mkdir' } as const
const control = { ...edit, live: true, transient: true }
const workspace = operation('dsh.workspace', SESSION_PATH.DSHWorkspace)
const shared = operation('dsh.share', SESSION_PATH.DSHShare)
const share = operation('dsh.share.manage', SESSION_PATH.DSHShareManage, { write: true, workspace: 'gitSync' })
const shareId = field('shareId', '分享 ID')
const other = field('destination', '关联会话 ID', 'text', { sessionChoices: 'workspace' })
const tier = { ...select('sessionMode', '可执行的操作', ['view', 'write']), choiceLabels: { view: '只读', write: '可发送消息' } }
const lifetime = '有效期（分钟，0 表示长期有效）'
const manage = operation('dsh.workspace.manage', SESSION_PATH.DSHWorkspaceManage, edit)
const side = operation('dsh.sidechat', SESSION_PATH.DSHSidechat)
const chat = operation('dsh.sidechat.manage', SESSION_PATH.DSHSidechatManage, control)
const schedule = operation('dsh.schedule', SESSION_PATH.DSHSchedule)
const change = operation('dsh.schedule.manage', SESSION_PATH.DSHScheduleManage, { ...edit, live: true })
const terminals = operation('dsh.terminal', SESSION_PATH.DSHTerminal)
const terminal = operation('dsh.terminal.manage', SESSION_PATH.DSHTerminalManage, control)
const hosts = operation('dsh.hosts', SESSION_PATH.DSHHosts)
const connect = operation('dsh.hosts.manage', SESSION_PATH.DSHHostsManage, edit)
const jobs = operation('dsh.workflows', SESSION_PATH.DSHWorkflowsInspect)
const workflow = operation('dsh.workflows.manage', SESSION_PATH.DSHWorkflowsManage, edit)
const offset = optional('offset', '跳过条数', 'integer', { min: 0 })
const limit = optional('limit', '每页条数', 'integer', { min: 1, max: 100 })
const paging = [offset, limit]
export const dshSessions = workspace('sessions', '原生会话 ID 与目录', [
  optional('scope', '会话范围', 'text', { choices: ['other', 'workspace'], choiceLabels: { other: '其他会话', workspace: '同目录的其他会话' } }),
  ...paging,
])
const id = field('id', '工作区 ID')
const sideId = field('id', '旁路对话 ID')
const seq = field('seq', '事件序号', 'integer', { min: 0 })
const text = field('text', '消息', 'multiline')
const destination = field('destination', '目标会话 ID', 'text', { sessionChoices: 'other' })
const scheduleId = field('id', '日程 ID')
const revision = optional('expectedUpdatedAt', '上次更新时间（用于检查冲突）')
const kinds = { after: '延时一次', at: '指定时间', every: '定时重复', daily: '每天', weekly: '每周', cron: 'Cron', rrule: 'RRULE' }
const targets = { current: '当前会话', session: '指定会话', new: '每次新建会话', new_once: '首次新建，后续复用' }
function scheduleFields(update: boolean): Field[] {
  const entry = update ? optional : field
  return [
    entry('title', '日程名称'), entry('prompt', '提示', 'multiline'),
    { ...select('kind', '重复规则', Object.keys(kinds)), choiceLabels: kinds, optional: update, initial: update ? '' : 'after' },
    field('seconds', '间隔（秒，重复日程最短 60 秒）', 'integer', { min: 1, when: { key: 'kind', values: ['after', 'every'] } }),
    field('date', '日期', 'text', { hint: 'YYYY-MM-DD', when: { key: 'kind', values: ['at'] } }),
    field('time', '时间', 'text', { hint: '09:00', when: { key: 'kind', values: ['at', 'daily', 'weekly'] } }),
    field('weekdays', '星期一到星期日对应 1–7', 'array', { hint: '[1,3,5]', when: { key: 'kind', values: ['weekly'] } }),
    field('expression', 'Cron 表达式', 'text', { hint: '0 9 * * 1-5', when: { key: 'kind', values: ['cron'] } }),
    optional('timeZone', '时区（默认 Host 当地时间）', 'text', { hint: 'Asia/Shanghai', when: { key: 'kind', values: ['at', 'daily', 'weekly', 'cron'] } }),
    field('rrule', '起始时间与 RRULE', 'multiline', { hint: 'DTSTART;TZID=Asia/Shanghai:20261001T090000\nRRULE:FREQ=DAILY', when: { key: 'kind', values: ['rrule'] } }),
    { ...select('target', '投递目标', Object.keys(targets)), choiceLabels: targets, optional: update, initial: update ? '' : 'current' },
    { ...destination, when: { key: 'target', values: ['session'] } },
    optional('agentPreset', 'Agent 预设', 'text', { when: { key: 'target', values: ['new', 'new_once'] } }),
  ]
}

const streamId = field('streamId', '终端 ID')
const read = terminals('list', '查看终端和输出', [optional('streamId', '终端 ID（留空列出全部）')])
const input = terminal('input', '发送输入', [streamId, optional('text', '输入', 'multiline'), check('newline', '追加换行', true)])
const stop = terminal('close', '关闭终端', [streamId], { confirm: '关闭选定终端及其中的进程。' })
export const terminalControls = { read, input, stop }
const dimensions = [field('cols', '列数', 'integer', { min: 2, max: 500, initial: '100' }), field('rows', '行数', 'integer', { min: 1, max: 200, initial: '30' })]
export const panelControls = {
  read: terminals('panelList', '查看用户终端和输出', [optional('streamId', '终端 ID（留空列出全部）')]),
  input: terminal('panelInput', '发送到用户终端', [streamId, optional('text', '输入', 'multiline'), check('newline', '追加回车', true)]),
  stop: terminal('panelClose', '关闭用户终端', [streamId], { confirm: '关闭选定终端及其中的进程。' }),
}
const host = field('host', '主机名')
const config = field('id', 'SSH 配置 ID')
const job = field('jobId', '任务 ID')

export const dshActions: ActionSection[] = [
  { name: '日程', actions: [
    schedule('list', '查看日程', [{ ...optionalCheck('active', '日程状态'), choiceLabels: { true: '已启用', false: '已暂停或已结束' } }, ...paging]),
    change('create', '创建日程', scheduleFields(false), { description: '任务由 Host 上的 DSH 调度。到点时会向目标会话发送提示并启动回合。' }),
    schedule('view', '日程详情', [scheduleId]),
    schedule('history', '投递记录', [scheduleId, optional('before', '上页消息 ID'), limit]),
    change('run', '立即执行', [scheduleId]),
    change('update', '编辑、暂停或恢复', [scheduleId, optionalCheck('active', '启用日程'), ...scheduleFields(true), revision], { description: '只填写需要更改的字段。' }),
    change('delete', '删除日程', [scheduleId, revision], { confirm: '删除该日程和投递记录。' }),
    change('clear', '清理已结束的日程', [], { confirm: '永久删除这台 Host 上所有已结束的 DSH 日程及其投递记录。' }),
  ] },
  { name: '旁路对话', actions: [
    side('list', '查看旁路对话'),
    chat('create', '从当前会话分出对话', [optional('title', '标题'), optional('atSeq', '从事件序号处分支（默认最近回合末尾）', 'integer', { min: 0 }),
      optional('text', '创建后发送的问题', 'multiline')]),
    chat('send', '发送消息', [sideId, text, check('steer', '引导正在运行的回合')]),
    side('read', '查看消息', [sideId, ...paging]), chat('cancel', '中止回复', [sideId]),
  ] },
  { name: '工作区', actions: [
    workspace('list', '工作区与置顶会话'), dshSessions,
    manage('create', '从当前目录新建工作区', [optional('title', '标题')]),
    manage('rename', '重命名工作区', [id, field('title', '标题')]),
    manage('attach', '加入当前会话', [id]), manage('detach', '移出当前会话', [id]),
    manage('move', '调整会话顺序', [id, optional('beforeId', '插到此会话 ID 前')]),
    manage('order', '调整工作区顺序', [id, optional('beforeId', '插到此工作区 ID 前')]),
    manage('pin', '置顶当前会话'), manage('unpin', '取消置顶当前会话'),
    manage('relay', '向其他会话发送消息', [destination, text]),
    manage('import', '导入 DeepSeek 对话 ZIP', [id, field('path', 'Host 上的 ZIP 路径')], { confirm: '把压缩包内的会话和附件导入该工作区。' }),
    manage('remove', '删除工作区', [id], { confirm: '删除该 DSH 工作区及会话关联。' }),
  ] },
  { name: '会话轨迹', actions: [
    workspace('inbox', '收件箱'), workspace('lineage', '会话谱系'),
    workspace('search', '搜索事件', [field('query', '搜索词'), optional('filters', '过滤条件', 'array'), optional('cursor', '下一页游标'), limit]),
    workspace('events', '全部事件', paging), workspace('surface', '可见事件', paging),
    workspace('trace', '追踪事件来源', [seq]), workspace('event', '事件与上下文', [seq, optional('before', '之前条数', 'integer', { min: 0 }), optional('after', '之后条数', 'integer', { min: 0 })]),
  ] },
  { name: '终端', actions: [
    read, terminal('open', '打开交互式终端', [optional('name', '名称'), optional('directory', '工作目录'), optional('type', '类型（默认 shell）')], { confirm: '在当前会话的执行主机上启动交互式终端。' }),
    terminals('details', '终端详情'), terminals('read', '读取指定输出', [streamId, optional('offset', '行偏移', 'integer'), optional('count', '行数', 'integer', { min: 1 })]),
    input, terminal('signal', '向终端发送信号', [streamId, select('signal', '信号', ['SIGINT', 'SIGTERM', 'SIGTSTP', 'SIGHUP', 'SIGKILL'])]), stop,
  ] },
  { name: '用户终端', actions: [
    panelControls.read,
    terminal('panelOpen', '打开用户终端', [optional('shellPath', 'Shell 路径'), ...dimensions], { confirm: '以当前系统用户的权限打开终端。' }),
    terminals('panelShells', '可用的 Shell'), terminals('panelDetails', '终端控制权与进程状态', [streamId]),
    terminals('panelRead', '读取终端历史', [streamId, offset, optional('count', '行数', 'integer', { min: 1 })]),
    panelControls.input, terminal('panelResize', '调整终端大小', [streamId, ...dimensions]),
    terminal('panelRename', '重命名终端', [streamId, field('title', '新名称')]),
    terminal('panelTools', '设置 Agent 对用户终端的访问', [check('enabled', '允许读取本次会话的终端列表与屏幕内容')],
      { confirm: '允许访问后，Agent 能读取本会话用户终端中的文字，读取结果会进入会话记录。' }),
    terminal('panelReturn', '交还 Agent 终端的控制权', [streamId, check('confirmed', '允许在程序运行时交还控制权')],
      { confirm: '让 Agent 继续控制它打开的终端。' }),
    panelControls.stop,
  ] },
  { name: '执行主机', actions: [
    hosts('list', '当前主机与可用主机'), hosts('ssh', 'SSH 配置来源'),
    connect('discover', '添加或更新 SSH 配置', [config, optional('file', 'SSH 配置文件'), optional('handlePrefix', '主机名前缀'), optional('hosts', '主机名', 'lines'), optional('ssh', '连接选项', 'object')]),
    connect('inspect', '测试主机能力', [host]), connect('select', '切换执行主机', [host, field('directory', '远程工作目录')]), connect('local', '切回本地主机'),
    connect('remove', '移除 SSH 配置', [config], { confirm: '从 DSH 移除这个 SSH 来源。' }),
  ] },
  { name: '工作流', actions: [
    jobs('jobs', '工作流任务'),
    workflow('run', '执行工作流', [field('name', '工作流名称'), field('description', '说明'),
      field('script', 'JavaScript 脚本', 'multiline', { hint: 'return args.value' }), optional('args', '脚本参数', 'object'),
      optional('phases', '阶段', 'array', { hint: '[{"title":"分析"},{"title":"执行"}]' }), check('background', '在后台运行', true)],
    { confirm: '使用当前会话的 DSH 工作流工具执行脚本。' }),
    jobs('output', '任务输出', [job, optional('offset', '起始偏移', 'integer', { min: 0 })]), workflow('stop', '停止任务', [job]),
  ] },
  ...dshSettings,
  ...dshMedia,
  { name: 'LiveShare', actions: [
    shared('status', '查看分享服务状态'),
    share('enable', '启动 DSH LiveShare', [], { confirm: '启动本机的 DSH 分享服务。DSH 会尝试重新连接该配置下已保存的分享。' }),
    share('setRelay', '保存中继地址', [field('url', '中继服务地址')], { confirm: '将此地址保存为 DSH 新建分享的中继服务。' }),
    share('test', '测试中继连接'),
    share('clearRelay', '清除中继地址', [], { confirm: '移除 DSH 已保存的中继地址。' }),
    shared('list', '查看当前会话的分享'),
    share('create', '分享当前会话', [optional('title', '分享标题'), optional('prefix', '分享 ID 前缀'), tier,
      check('allowsFork', '允许创建分支'), field('ttlMinutes', lifetime, 'integer', { min: 0, initial: '60' }),
      { ...check('restricted', '仅限指定用户'), local: true },
      field('allowedSubjectIds', '允许访问的用户标识', 'lines', { when: { key: 'restricted', values: [true] } })],
    { description: '使用本机 DSH 已授权的中继。默认只读，链接一小时后失效。',
      confirm: '按所选权限在中继发布当前会话。未指定访问用户时，持有链接的用户可以访问。' }),
    share('permissions', '修改分享权限和有效期', [shareId, { ...tier, optional: true, initial: '' },
      optionalCheck('allowsFork', '允许创建分支'), optional('ttlMinutes', lifetime, 'integer', { min: 0 })],
    { confirm: '修改这条分享中所有会话的访问权限或有效期。' }),
    shared('offers', '查看可向访客开放的插件方法'),
    share('plugins', '调整访客可用的插件', [shareId, field('plugins', '插件名与方法列表', 'object', { hint: '{"plugin": ["method"]}' })],
      { confirm: '将访客权限替换为指定的插件方法。空对象会关闭全部插件访问。' }),
    share('add', '添加关联会话', [shareId, other], { confirm: '按现有分享权限，向访客开放这个关联会话。' }),
    share('remove', '移除关联会话', [shareId, other], { confirm: '停止分享这个关联会话。' }),
    share('primary', '将当前会话设为首选会话', [shareId]),
    shared('audit', '查看分享访问记录', [shareId]),
    share('reconnect', '重新连接分享', [shareId], { confirm: '重新连接中继上的这条分享。' }),
    share('stop', '停止分享', [shareId], { workspace: 'mkdir', live: true, confirm: '撤销该分享及其访问链接，停止访客发起的任务。' }),
  ] },
]
