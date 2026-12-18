import { SESSION_PATH } from '../../types/session.generated'
import { check, field, operation, optional, select, type ActionSection } from './forms'

const write = { write: true }
const edit = { write: true, workspace: 'mkdir' } as const
const settings = operation('dsh.settings', SESSION_PATH.DSHSettings)
const configure = operation('dsh.settings.manage', SESSION_PATH.DSHSettingsManage, write)
const tools = operation('dsh.tools', SESSION_PATH.DSHTools)
const invoke = operation('dsh.tools.manage', SESSION_PATH.DSHToolsManage, edit)
const mcp = operation('dsh.mcp.manage', SESSION_PATH.DSHMcpManage, write)
const auth = operation('dsh.mcp.auth', SESSION_PATH.DSHMcpAuth, write)
const presets = operation('dsh.agents', SESSION_PATH.DSHAgentsInspect)
const preset = operation('dsh.agents.manage', SESSION_PATH.DSHAgentsManage, edit)
const plugins = operation('dsh.plugins', SESSION_PATH.DSHPluginsInspect)
const plugin = operation('dsh.plugins.manage', SESSION_PATH.DSHPluginsManage, edit)
const skills = operation('dsh.skills', SESSION_PATH.DSHSkillsInspect)
const skill = operation('dsh.skills.manage', SESSION_PATH.DSHSkillsManage, edit)
const server = field('name', 'MCP 服务名')
const tool = field('name', '工具名')
const provider = field('provider', '提供商')
const ref = field('ref', '凭据引用')
const namespace = field('namespace', '设置项名称')
const revision = optional('revision', '配置版本', 'integer', { min: 0 })
const id = field('id', '预设 ID')
const spec = field('spec', '安装来源（包名或路径）')
const bundle = field('name', '插件包名')
const market = field('url', '市场索引地址')
const pluginId = field('pluginId', '插件 ID')
const card = field('cardId', '推荐卡 ID')
export const dshCards = plugins('cards', '本会话的推荐卡与处理状态')
const skillName = field('name', '技能名')
const enabled = check('enabled', '启用', true)
const confirm = '将更改 Host 上的 DSH 配置，部分设置需要重启后生效。'

export const dshSettings: ActionSection[] = [
  { name: 'Agent 预设', actions: [
    presets('list', '可用预设与当前角色'), presets('read', '查看预设配置', [id]),
    preset('select', '应用到当前会话', [id]), preset('default', '设为默认预设', [id]), preset('reset', '恢复默认预设'),
    preset('save', '新建或更新预设', [id, field('name', '名称'), optional('description', '说明'),
      field('plugins', '插件列表', 'array', { hint: '[{"name":"包名","config":{}}]' })], { confirm }),
    preset('remove', '删除预设', [id], { confirm: '移除该自定义预设。' }),
  ] },
  { name: '技能', actions: [
    skills('local', '本地技能'), skills('read', '读取技能内容', [skillName]),
    skill('add', '添加本地技能', [skillName, field('description', '说明'), field('content', '技能指令', 'multiline')]),
    skill('toggle', '启停本地技能', [skillName, enabled]),
    skill('remove', '移除本地技能', [skillName], { confirm: '删除 DSH 本地技能目录中的技能说明文件。' }),
  ] },
  { name: '插件', actions: [
    plugins('bundles', '可用插件包'), plugins('details', '插件包详情', [bundle, select('language', '语言', ['zh', 'en'])]),
    plugins('inventory', '插件实例与运行状态'), plugins('registries', '来源仓库'), plugins('inspect', '检查安装来源', [spec]),
    plugins('versions', '可用版本', [bundle]),
    plugin('install', '安装插件包', [spec, enabled, check('saveExact', '固定版本', true), optional('approvedBuilds', '允许执行构建脚本的包名', 'lines')],
      { confirm: '安装的插件可以在 Host 上执行代码，请确认来源可信。' }),
    plugin('bundle', '启停插件包', [bundle, enabled]), plugin('toggle', '启停插件实例', [field('name', '插件实例 ID'), enabled]),
    plugin('update', '更新插件包', [bundle, field('version', '目标版本')], { confirm: '下载并切换到指定版本。' }),
    plugin('remove', '卸载插件包', [bundle], { confirm: '卸载该 DSH 插件包。' }),
  ] },
  { name: '推荐卡', actions: [
    dshCards, plugins('cardPlugin', '查看推荐插件详情', [card]),
    plugin('cardAct', '处理推荐卡', [card, { ...select('verb', '操作', ['dismiss', 'enable', 'approve', 'create', 'undo', 'restore', 'cancel']),
      choiceLabels: { dismiss: '忽略建议', enable: '启用推荐插件', approve: '批准并执行待处理的构建脚本', create: '创建 DSH 页面', undo: '移除已创建页面', restore: '恢复页面', cancel: '取消创建' } },
      { ...select('slot', '页面位置', ['sidebar-right', 'sidebar-left', 'page']), when: { key: 'verb', values: ['create'] } },
      optional('customLocation', '自定义位置说明', 'text', { when: { key: 'verb', values: ['create'] } }),
    ], { confirm: '对所选推荐卡执行指定操作。启用插件或批准构建会修改本机 DSH 环境。' }),
  ] },
  { name: '插件市场', actions: [
    plugins('markets', '已配置的市场源'),
    plugins('marketSearch', '浏览或搜索市场', [market, optional('text', '搜索词'), optional('category', '分类 ID'), optional('labels', '标签 ID', 'lines'),
      select('sort', '排序', ['default', 'published']), optional('offset', '跳过条数', 'integer', { min: 0 }), optional('limit', '每页条数', 'integer', { min: 1, max: 100 }),
      optional('fetchedAt', '上次查询时间戳', 'integer'), check('refresh', '刷新索引')]),
    plugins('marketEntry', '可用版本与安装来源', [market, bundle]),
    plugins('marketDetail', '读取指定版本的说明', [market, bundle, field('version', '版本'), select('language', '语言', ['zh', 'en']), check('refresh', '刷新')]),
    plugin('marketAdd', '添加市场源', [market], { confirm }),
    plugin('marketRemove', '移除市场源', [market], { confirm }),
  ] },
  { name: 'Cordis', actions: [
    plugins('cordisCatalog', 'Host 服务与检查方法'),
    plugins('cordisQuery', '检查运行环境', [field('provider', '检查服务', 'text', { hint: 'Tool' }), field('method', '方法名', 'text', { hint: 'listTools' }), optional('args', '参数', 'json')]),
    plugins('cordisList', '会话动态插件'), plugins('cordisRead', '查看动态插件版本', [pluginId]),
    plugin('cordisDefine', '定义插件或增加版本', [field('name', '插件名'), field('purpose', '用途'), optional('pluginId', '已有插件 ID'), optional('prefix', '新插件 ID 前缀（3 到 6 个小写字母）'),
      field('code', 'Host 插件代码', 'multiline', { hint: 'return { apply(ctx) {} }' })]),
    plugin('cordisRun', '启动或热更新插件', [pluginId, field('packageId', '版本 ID'), select('mode', '启动方式', ['run', 'update'])],
      { confirm: '在 DSH 进程中执行指定版本的 Host 插件代码。' }),
    plugin('cordisStop', '停止动态插件', [pluginId]), plugin('cordisRemove', '移除动态插件', [pluginId], { confirm: '移除此会话内该插件的所有版本。' }),
  ] },
  { name: 'MCP', actions: [
    mcp('probe', '检查连接', [server]), mcp('restart', '重启服务', [server]),
    mcp('oauth', '设置 OAuth', [server, optional('oauth', 'OAuth 设置', 'object')], { confirm }),
    auth('status', '授权状态', [server]), auth('login', '开始授权', [server]),
    auth('cancel', '取消授权请求', [server, field('id', '授权请求 ID')]),
    auth('logout', '退出服务授权', [server], { confirm: '清除该 MCP 服务的授权。' }),
  ] },
  { name: '工具', actions: [
    tools('list', '当前会话的工具'), tools('read', '参数与说明', [tool]),
    invoke('call', '调用工具', [tool, optional('args', '参数', 'object')], { confirm: '在当前 DSH 会话中调用选定工具。' }),
  ] },
  { name: '模型与凭据', actions: [
    settings('providers', '模型提供商'), settings('models', '模型目录', [provider]),
    settings('discover', '从提供商获取模型', [provider, optional('baseURL', '服务地址'), optional('api', 'API 协议'), optional('apiKey', '密钥', 'password')]),
    settings('credential', '查看凭据配置状态', [ref]),
    configure('credential', '设置凭据', [ref, field('value', '密钥', 'password')], { confirm: '将密钥写入 DSH 凭据存储。' }),
    configure('forget', '移除凭据', [ref], { confirm: '从 DSH 凭据存储中移除此项。' }),
  ] },
  { name: '运行时设置', actions: [
    settings('list', '设置项与生效方式'), settings('read', '读取当前配置与各层来源', [namespace]), settings('schema', '可配置字段', [namespace]),
    settings('logPolicy', '查看会话日志与反馈共享状态', [], { description: '反馈共享由 DSH 部署配置决定。feedback-only 表示发送或删除反馈时会提交会话日志。' }),
    configure('logUpload', '设置会话日志上传', [check('enabled', '允许在官方 DeepSeek 模型请求中附带会话日志'), revision],
      { confirm: '将此设置应用到当前 DSH 的模型请求。提交反馈时的共享策略由 DSH 单独管理。' }),
    configure('update', '更新设置', [namespace, revision, field('patch', '设置补丁', 'object')], { confirm }),
    configure('mutate', '修改或重置指定字段', [namespace, revision, field('ops', '操作列表', 'array', { hint: '[{"op":"set","path":["key"],"value":true},{"op":"unset","path":["other"]}]' })], { confirm }),
  ] },
]
