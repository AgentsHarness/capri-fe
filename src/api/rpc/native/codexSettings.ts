import { SESSION_PATH } from '../../types/session.generated'
import { mcpSubscriptions } from './codexStreams'
import { check, field, operation, optional, select, type ActionSection } from './forms'

const config = operation('codex.config', SESSION_PATH.CodexConfig)
const editConfig = operation('codex.config.manage', SESSION_PATH.CodexConfigManage, { write: true })
const providers = operation('codex.providers', SESSION_PATH.CodexProviders)
const editProvider = operation('codex.providers.manage', SESSION_PATH.CodexProvidersManage, { write: true })
const migration = operation('codex.migration', SESSION_PATH.CodexMigration)
const importData = operation('codex.migration.manage', SESSION_PATH.CodexMigrationManage, { write: true, workspace: 'mkdir' })
const environment = operation('codex.environments', SESSION_PATH.CodexEnvironments)
const editEnvironment = operation('codex.environments.manage', SESSION_PATH.CodexEnvironmentsManage, { write: true, workspace: 'mkdir' })
const feedback = operation('codex.diagnostics.manage', SESSION_PATH.CodexDiagnosticsManage, { write: true, workspace: 'mkdir' })
const page = [optional('cursor', '下一页游标'), optional('limit', '每页条数', 'integer', { min: 1 })]
const environmentId = field('environmentId', '环境 ID')
const providerId = field('providerId', '服务商 ID')
const expectedVersion = optional('expectedVersion', '预期配置版本')
const reload = check('reloadUserConfig', '立即重载', true)
const source = [optional('migrationSource', '迁移来源'), optional('source', '原始应用')]
const report = [field('classification', '类别'), optional('reason', '说明', 'multiline'), optional('tags', '标签', 'object'), check('includeLogs', '附带日志')]
const settings = ['model', 'review_model', 'model_context_window', 'model_auto_compact_token_limit', 'model_auto_compact_token_limit_scope',
  'model_reasoning_effort', 'model_reasoning_summary', 'model_verbosity', 'plan_mode_reasoning_effort', 'service_tier', 'approval_policy',
  'approvals_reviewer', 'sandbox_mode', 'sandbox_workspace_write', 'permissions', 'default_permissions', 'web_search', 'personality',
  'developer_instructions', 'compact_prompt', 'project_root_markers', 'project_doc_max_bytes', 'project_doc_fallback_filenames',
  'include_environment_context', 'allow_login_shell', 'thread_unload_delay_secs', 'history', 'check_for_update_on_startup',
  'hide_agent_reasoning', 'tools', 'tui', 'analytics', 'windows']

export const codexSettings: ActionSection[] = [
  { name: 'MCP', actions: [
    { key: 'codex.mcp.manage', path: SESSION_PATH.CodexMcpManage, action: 'reload', title: '重载 MCP 服务', write: true },
    { key: 'codex.mcp.auth', path: SESSION_PATH.CodexMcpAuth, title: '发起 OAuth 授权', write: true,
      fields: [field('name', '服务名称'), optional('scopes', '授权范围', 'lines'), select('clientRegistration', '客户端注册', ['auto', 'cimd', 'dcr']), optional('timeoutSecs', '超时秒数', 'integer', { min: 1 })] },
    ...mcpSubscriptions,
  ] },
  { name: '模型服务商', actions: [
    providers('list', '服务商目录'), providers('capabilities', '当前服务商能力'),
    editProvider('default', '设置默认服务商', [providerId]),
    editProvider('customGateway', '配置自定义网关', [optional('providerId', '现有服务商 ID（留空新建）'), field('name', '名称'), field('baseUrl', 'API 地址'), optional('envKey', '密钥环境变量名')]),
    editProvider('bedrock', '配置 Amazon Bedrock', [select('providerId', '服务商', ['amazon-bedrock', 'amazon-bedrock-runtime']), optional('profile', 'AWS 配置名'), optional('region', '区域')]),
    editProvider('gcp', '配置 Google Cloud', [select('providerId', '服务商', ['gcp']), optional('projectId', '项目 ID'), optional('location', '区域'), optional('credentialFile', '凭据文件路径')]),
  ] },
  { name: '配置与权限', actions: [
    config('read', '查看配置', [check('includeLayers', '按来源显示配置层')]),
    config('requirements', '配置约束'), config('permissions', '权限配置列表', page),
    editConfig('set', '写入用户配置', [select('keyPath', '配置项', settings), field('value', '配置值', 'json', { hint: '例如 "low"、false、1024 或 null' }),
      select('mergeStrategy', '合并策略', ['replace', 'upsert']), expectedVersion, reload], { confirm: '将该配置写入当前 Host 的 Codex 用户配置文件。' }),
    editConfig('batch', '批量写入配置', [field('edits', '配置项', 'array', { hint: '[{"keyPath":"model_verbosity","value":"low"}]' }), expectedVersion, reload], { confirm: '将所有指定项一起写入 Codex 用户配置。' }),
    config('features', '实验功能列表', page),
    editConfig('features', '切换实验功能', [field('enablement', '功能名称和开关', 'object', { hint: '{"功能名":true}' })], { confirm: '更新本机的 Codex 实验功能开关。' }),
  ] },
  { name: '迁移', actions: [
    migration('detect', '查找可迁移内容', [...source, check('includeHome', '包含用户目录'), optional('maxSessions', '最大会话数', 'integer', { min: 1 }), optional('maxSessionAgeDays', '近几天', 'integer', { min: 1 })]),
    migration('history', '查看迁移历史'),
    importData('import', '导入选定项', [...source, optional('providerId', '目标服务商 ID'), field('migrationItems', '从检测结果选取的条目', 'array')], { confirm: '将这些会话或设置迁移到本机 Codex。' }),
    importData('record', '记录外部迁移结果', [providerId, field('itemTypeResults', '逐项导入结果', 'array')]),
  ] },
  { name: '执行环境', actions: [
    environment('info', '环境信息', [environmentId]), environment('status', '环境状态', [environmentId]),
    editEnvironment('add', '添加执行环境', [environmentId, field('execServerUrl', '执行服务器地址'), optional('connectTimeoutMs', '连接超时毫秒', 'integer', { min: 1 }), optional('skills', '技能配置', 'object')], { confirm: '将此执行服务器接入 Codex。' }),
    environment('readiness', '检查 Windows 沙箱'),
    editEnvironment('setup', '准备 Windows 沙箱', [select('mode', '安装权限', ['unelevated', 'elevated'])], { confirm: '在此 Host 启动 Windows 沙箱准备流程。' }),
  ] },
  { name: '诊断与反馈', actions: [
    { key: 'codex.diagnostics', path: SESSION_PATH.CodexDiagnostics, action: 'diagnostics', title: '服务进程诊断' },
    feedback('save', '将反馈保存到本地', [field('savePath', '保存位置（绝对路径）'), ...report]),
    feedback('upload', '提交反馈', report, { confirm: '将当前会话的反馈及勾选的日志发送至 Codex。' }),
  ] },
]
