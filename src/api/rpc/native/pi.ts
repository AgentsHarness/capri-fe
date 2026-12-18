import { SESSION_PATH } from '../../types/session.generated'
import { isJsonObject } from '../core'
import { check, field, operation, optional, select, type ActionSection } from './forms'

const write = { write: true }
const edit = { write: true, workspace: 'mkdir' } as const
const sessions = operation('pi.session', SESSION_PATH.PiSession)
const session = operation('pi.session.manage', SESSION_PATH.PiSessionManage, write)
const stop = operation('pi.session.manage', SESSION_PATH.PiRetryAbort, { write: true, live: true, transient: true })
const restore = operation('pi.session.manage', SESSION_PATH.PiSessionImport, edit)
const settings = operation('pi.settings', SESSION_PATH.PiSettings)
const configure = operation('pi.settings.manage', SESSION_PATH.PiSettingsManage, edit)
const tools = operation('pi.tools', SESSION_PATH.PiTools)
const invoke = operation('pi.tools.manage', SESSION_PATH.PiToolsManage, edit)
const packages = operation('pi.packages', SESSION_PATH.PiPackages)
const resources = operation('pi.packages.manage', SESSION_PATH.PiPackagesManage, edit)
const mcpRead = operation('pi.mcp', SESSION_PATH.PiMcpRead)
const mcp = operation('pi.mcp.manage', SESSION_PATH.PiMcpManage, edit)
const auth = operation('pi.mcp.auth', SESSION_PATH.PiMcpAuth, write)
const page = [optional('offset', '跳过条数', 'integer', { min: 0 }), optional('limit', '每页条数', 'integer', { min: 1, max: 100 })]
const mode = { ...select('mode', '投递方式', ['one-at-a-time', 'all']), choiceLabels: { 'one-at-a-time': '逐条投递', all: '一次投递全部' } }
const enabled = check('enabled', '启用', true)
const local = check('local', '只应用到当前项目')
const source = field('source', '安装来源', 'text', { hint: 'npm:包名、git:仓库或本地路径' })
const kinds = ['extensions', 'skills', 'prompts', 'themes']
const kind = select('kind', '资源类型', kinds)
const tool = field('name', '工具名')
const key = field('key', '存储键')
const model = [field('provider', '提供商'), field('model', '模型 ID')]
const router = [optional('url', '路由器地址', 'text', { hint: '默认使用 Host 上的 LLAMA_BASE_URL 或本地 9931 端口' }), optional('apiKey', '密钥', 'password')]
const file = field('model', '模型 ID 或仓库与量化名称')
const id = field('id', '路由 ID')
const server = field('name', '服务名')
const mcpTool = field('tool', '工具名')
const visibility = ['codemode', 'deferred', 'direct', 'hidden']
const cursor = [field('server', '服务名'), optional('cursor', '下一页游标')]
const reload = resources('reload', '热加载扩展、技能、模板和主题', [], { confirm: '重新加载当前 Pi 会话中的扩展和配置。' })
const reloadHint = '保存后可在插件分类中热加载。'
const provider = field('provider', '提供商 ID')
const invocation = { confirm: '在当前会话中使用 Pi 的原生工具执行。' }
const path = field('path', '资源路径')

export const piDisplay = sessions('ui', '扩展状态、通知与小组件')

export function readPiDisplay(value: unknown) {
  if (!isJsonObject(value) || !isJsonObject(value.status) || !isJsonObject(value.widgets) || !Array.isArray(value.notices)) return
  const status = Object.entries(value.status).flatMap(([key, text]) => typeof text === 'string' ? [{ key, text }] : [])
  const widgets = Object.entries(value.widgets).flatMap(([key, item]) => {
    if (!isJsonObject(item) || !Array.isArray(item.lines) || item.lines.some(line => typeof line !== 'string')) return []
    return [{ key, text: item.lines.join('\n'), below: item.placement === 'belowEditor' }]
  })
  const notices = value.notices.flatMap(item => isJsonObject(item) && typeof item.message === 'string'
    ? [{ message: item.message, error: item.kind === 'error' }] : [])
  return { status, widgets, notices,
    title: typeof value.title === 'string' ? value.title : '', editor: typeof value.editor === 'string' ? value.editor : '' }
}

export const piActions: ActionSection[] = [
  { name: '会话控制', actions: [
    sessions('state', '会话状态与投递策略'), piDisplay,
    session('steering', '设置引导消息策略', [mode]),
    session('followup', '设置跟进消息策略', [mode], { description: '一次投递全部时，运行中的跟进消息会直接进入 Pi 队列，提交后只能整批清空。' }),
    session('compaction', '设置自动压缩', [enabled]), session('retry', '设置自动重试', [enabled]), stop('abort', '停止当前重试'),
    session('cycleModel', '轮换到下一个模型'), session('cycleThinking', '轮换思考档位'),
    sessions('last', '最后一条助手回复'), sessions('messages', '当前分支的模型上下文', page),
    sessions('entries', '原生会话条目', [optional('since', '从此条目 ID 之后开始'), ...page]),
  ] },
  { name: '导入与分享', actions: [
    session('jsonl', '导出当前分支 JSONL', [], { filename: 'session.jsonl', transient: true }),
    session('html', '导出 Pi 原生 HTML', [], { transient: true }),
    restore('import', '导入 Pi JSONL', [field('path', 'Host 上的 JSONL 路径')], { description: '导入到当前项目并创建独立会话。' }),
    session('share', '获取原生分享链接', [{ ...select('destination', '分享位置', ['gist', 'radius']), choiceLabels: { gist: 'GitHub 非公开 Gist', radius: 'Radius 组织内分享' } }],
      { confirm: '上传当前分支的对话、工具输入输出、系统提示和工具清单。请核对导出内容及分享范围。' }),
    session('report', '生成 Pi 私密问题报告', [field('description', '问题描述', 'multiline'), optional('summary', '附加摘要', 'multiline'),
      check('includeSession', '附上当前分支原文'), check('upload', '提交给 Pi 开发者（默认下载 ZIP）')],
    { confirm: '报告包含运行环境与错误诊断。勾选提交后会发送到 Pi 的报告服务。' }),
  ] },
  { name: '插件', actions: [
    packages('list', '已配置的扩展包'), packages('inventory', '资源来源与启用状态', [kind]), packages('commands', '已加载的扩展命令'),
    resources('install', '安装扩展包', [source, local], { description: reloadHint, confirm: '在 Host 上安装扩展包，加载时会执行其中的代码。' }),
    resources('update', '更新扩展包', [check('all', '更新全部已配置的包'), { ...source, when: { key: 'all', values: [false] } }], { description: reloadHint, confirm: '更新所选范围内的扩展包。' }),
    resources('remove', '移除扩展包', [source, local], { description: reloadHint, confirm: '从 Pi 的指定范围移除此包。' }),
    resources('toggle', '启停资源', [kind, path, enabled, local], { description: reloadHint }),
    resources('paths', '配置资源路径与排除规则', [kind, local, field('paths', '完整路径列表', 'array', { hint: '["./my-extensions", "-builtin:llama.cpp"]' })],
      { description: reloadHint, confirm: '替换选定范围和资源类型下的路径列表。' }), reload,
  ] },
  { name: '技能', actions: [
    operation('pi.skills', SESSION_PATH.PiSkills)('list', '已加载的技能'), packages('templates', '提示模板'),
    packages('read', '查看技能或模板', [select('kind', '类型', ['skills', 'prompts']), field('name', '名称')]),
    resources('create', '添加技能或模板', [select('kind', '类型', ['skills', 'prompts']), field('name', '名称'), local, field('description', '说明'), field('content', '内容', 'multiline')], { description: reloadHint }),
    reload,
  ] },
  { name: 'MCP', actions: [
    operation('pi.mcp', SESSION_PATH.PiMcp)('list', '查看连接和工具范围'),
    mcpRead('resources', '列出资源', cursor), mcpRead('templates', '列出资源模板', cursor),
    mcpRead('read', '读取指定资源', [field('server', '服务名'), field('uri', '资源 URI')]),
    mcp('add', '从配置迁入单个服务', [server, local, field('config', 'mcpServers 下的单个配置对象', 'object')], { confirm: '保存服务设置并加载 Pi 扩展，可能会启动本地程序。' }),
    mcp('exposure', '设置服务工具可见范围', [server, select('exposure', '范围', visibility), local]),
    mcp('toolExposure', '设置单项工具可见范围', [server, mcpTool, select('exposure', '范围', ['inherit', ...visibility]), local]),
    mcp('reconnect', '重新连接', [server], { description: '通过热加载重新建立当前 Pi 会话的 MCP 连接。' }),
    auth('login', '开始授权', [server]), auth('status', '查看授权进度', [server]),
    auth('redirect', '提交浏览器回调', [server, field('url', '完整回调地址', 'password')]), auth('cancel', '取消授权', [server]),
    auth('logout', '退出 MCP 服务授权', [server], { confirm: '清除选定服务的 OAuth 授权并重新连接。' }),
  ] },
  { name: '工具与脚本', actions: [
    tools('list', '工具清单'), tools('read', '工具参数与说明', [tool]), invoke('toggle', '切换当前会话的工具', [tool, enabled]),
    invoke('call', '调用工具', [tool, optional('args', '参数', 'object')], invocation),
    invoke('code', '执行 Codemode 脚本', [field('code', 'JavaScript', 'multiline', { hint: 'return await api()' })], invocation),
    invoke('store', '保存 Codemode 变量', [key, field('value', '值', 'json')]), invoke('load', '读取 Codemode 变量', [key]),
    invoke('delete', '删除 Codemode 变量', [key], { confirm: '删除当前分支上的这个变量。' }),
    tools('models', '可用的任务模型', [select('kind', '模型类型', ['classifier', 'image', 'chat'])]),
    invoke('classify', '运行模型分类', [...model, field('context', '分类数据与问题', 'object', {
      hint: '{"state":{"text":"已完成"},"questions":{"done":{"type":"bool","instructions":"任务完成了吗？","criteria":{"true":"已完成","false":"待处理"}}}}',
    })], invocation),
    invoke('images', '生成图片', [...model, field('prompt', '图片描述', 'multiline'), optional('options', '生成选项', 'object')], invocation),
  ] },
  { name: '模型与路由', actions: [
    settings('scope', '可轮换的模型范围'),
    configure('scope', '设置模型轮换范围', [check('clear', '清除范围限制'), field('patterns', '模型匹配规则', 'lines', { hint: 'provider/*', when: { key: 'clear', values: [false] } })], { description: '下次启动 Pi 时应用。' }),
    configure('default', '设置默认模型', [field('model', '提供商/模型 ID'), optional('level', '思考档位', 'text', { choices: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] })]),
    settings('providers', '自定义提供商与模型'),
    configure('provider', '添加或更新提供商', [provider, optional('apiKey', '密钥或环境变量名', 'password'), field('config', '提供商配置', 'object', { hint: '{"baseUrl":"http://localhost:8000/v1","api":"openai-completions","models":[{"id":"local"}]}' })],
      { description: '保存至 Pi 的 models.json。' + reloadHint, confirm: '更新该提供商的模型配置。' }),
    configure('removeProvider', '移除提供商', [provider], { confirm: '从 Pi 配置中删除该提供商定义。' }),
    settings('routes', '当前会话的虚拟路由'),
    configure('route', '注册或更新虚拟模型', [id, optional('name', '显示名称'), field('target', '常规模型（提供商/模型 ID）'), optional('advanced', '高思考档位模型'), optional('retry', '重试模型')],
      { description: '路由注册在当前 Pi 进程中，热加载后需要重新注册。' }),
    configure('removeRoute', '注销虚拟模型', [id]),
  ] },
  { name: 'llama.cpp', actions: [
    settings('llama', '本地模型和加载状态', router), settings('props', '路由器属性', router),
    settings('search', '搜索 Hugging Face 模型', [field('query', '关键词')]), settings('details', '查看仓库和量化版本', [field('query', '仓库名')]),
    configure('load', '加载模型', [file, ...router]), configure('unload', '卸载运行中的模型', [file, ...router], { confirm: '从指定路由器的内存中卸载该模型。' }),
    configure('download', '下载模型', [file, ...router], { confirm: '让指定路由器下载该模型。' }),
  ] },
  { name: '运行时设置', actions: [
    settings('read', '查看 Pi 配置', [select('layer', '来源', ['effective', 'user', 'project'])]), settings('trust', '项目信任状态'),
    configure('trust', '设置项目信任', [select('decision', '信任策略', ['allow', 'deny', 'reset'])], { confirm: '修改当前项目的 Pi 信任策略。信任项目会允许执行项目扩展，下次启动时生效。' }),
    settings('keys', '原生快捷键'), configure('keys', '设置或恢复快捷键', [field('key', '操作名'), check('reset', '恢复默认快捷键'), field('bindings', '快捷键', 'lines', { when: { key: 'reset', values: [false] } })]),
    configure('theme', '设置 Pi 终端主题', [field('name', '主题名')]),
  ] },
]
