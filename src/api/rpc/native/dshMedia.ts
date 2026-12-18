import { SESSION_PATH } from '../../types/session.generated'
import { check, field, operation, optional, select, type ActionSection } from './forms'

const write = { write: true, workspace: 'mkdir' } as const
const documents = operation('dsh.documents', SESSION_PATH.DSHDocuments)
const office = operation('dsh.documents.manage', SESSION_PATH.DSHDocumentsManage, write)
const speech = operation('dsh.speech', SESSION_PATH.DSHSpeech)
const voice = operation('dsh.speech.manage', SESSION_PATH.DSHSpeechManage, { write: true, transient: true })
const forge = operation('dsh.review', SESSION_PATH.DSHReview)
const review = operation('dsh.review.manage', SESSION_PATH.DSHReviewManage, { write: true, workspace: 'gitSync' })
const local = operation('dsh.review.manage', SESSION_PATH.DSHReviewManage, write)
const browser = operation('dsh.browser', SESSION_PATH.DSHBrowser)
const control = operation('dsh.browser.manage', SESSION_PATH.DSHBrowserManage, write)
const path = field('path', '文件路径')
const sheet = optional('sheet', '工作表名称')
const provider = field('providerId', '转写服务 ID')
const repo = field('url', '仓库地址')
const url = field('url', 'PR / MR 地址')
const sha = field('headSha', '审查提交 SHA')
const mergeMethod = select('method', '合并方式', ['merge', 'rebase', 'squash'])
const message = field('messageId', '消息 ID')
const feedbackType = optional('category', '反馈类型', 'text', {
  choices: ['task-result', 'instruction-following', 'product-interaction', 'service-stability', 'resource-cost', 'security-privacy-permission', 'other'],
  choiceLabels: { 'task-result': '任务结果', 'instruction-following': '指令遵循', 'product-interaction': '产品交互',
    'service-stability': '服务稳定性', 'resource-cost': '资源成本', 'security-privacy-permission': '安全、隐私与权限', other: '其他' },
})
const feedbackConfirm = { confirm: 'DSH 会记录此次反馈操作。启用反馈共享时，DSH 会一并发送截至当前的会话日志。' }

export const dshMedia: ActionSection[] = [
  { name: '文档与附件', actions: [
    documents('list', '浏览工作区', [field('path', '目录', 'text', { initial: '.' })]),
    documents('stat', '文件属性', [path]),
    documents('read', '预览文本', [path, optional('offset', '起始行', 'integer', { min: 1 }), optional('limit', '行数', 'integer', { min: 1 })]),
    documents('download', '打开或下载文件', [path]),
    documents('delivered', '本会话交付的文件'), documents('dependencies', '工作区运行时与依赖'),
    documents('attachments', '会话附件', [optional('attachmentId', '附件 ID（留空列出全部）')]),
    documents('markdown', '导出本会话 Markdown', [], { filename: 'dsh-session.md' }),
    documents('sessionLog', '导出会话日志与附件 ZIP', [check('includeDescendants', '包含子会话')]),
    documents('runtime', 'Office 运行环境'),
    office('render', '渲染文档预览', [path, optional('pages', '页码', 'array', { hint: '[1,2,3]' }), sheet, optional('range', '单元格区域'),
      optional('dpi', '分辨率 DPI', 'integer', { min: 1 }), optional('renderer', '渲染器', 'text', { choices: ['libreoffice', 'poppler'] })]),
    office('convert', '转换文档', [path, select('format', '输出格式', ['pdf', 'docx', 'odt', 'txt', 'xlsx', 'ods', 'csv', 'pptx', 'odp']), sheet]),
    office('recalculate', '重新计算电子表格', [path, select('format', '输出格式', ['xlsx', 'ods'])]),
  ] },
  { name: '语音与翻译', actions: [
    speech('voices', '朗读服务与音色'), voice('speak', '朗读文字', [field('text', '朗读内容', 'multiline'), optional('voice', '音色')]),
    speech('translation', '翻译服务与分段长度'),
    voice('translate', '翻译文字', [select('provider', '翻译服务', ['bing', 'google']),
      field('targetLanguage', '目标语言', 'text', { initial: 'zh-CN' }), optional('sourceLanguage', '原文语言', 'text', { hint: 'auto' }),
      field('text', '原文', 'multiline')], { confirm: '将输入框中的原文发送给选定的翻译服务。' }),
    speech('providers', '转写服务与就绪状态'),
    voice('prepare', '准备本地语音模型', [provider], { confirm: '通过 DSH 下载并准备选定的语音模型。' }),
    voice('cancel', '取消模型准备', [provider]),
    voice('transcribe', '转写录音', [optional('providerId', '转写服务 ID'), optional('language', '语言'), field('audio', '录音', 'recording')],
      { description: '留空时由 DSH 选择可用的语音服务，可能使用云端转写。' }),
  ] },
  { name: '代码审查', actions: [
    forge('providers', '代码托管服务'), forge('ready', '检查仓库连接', [repo]), forge('find', '按分支查找合并请求', [repo, field('branch', '分支')]),
    forge('description', '合并请求详情', [url]), forge('checks', '检查结果', [url]), forge('activity', '活动与讨论', [url]),
    forge('diff', '代码差异', [url, sha]), forge('review', '已提交的审查', [url, sha]), forge('viewed', '已读文件', [url, sha]), forge('file', '读取指定文件', [url, sha, path]),
    review('comment', '发表评论', [url, field('body', '评论', 'multiline')], { confirm: '将评论发布到该合并请求。' }),
    review('submit', '提交审查', [url, sha, select('event', '审查意见', ['comment', 'approve', 'request-changes']), optional('body', '说明', 'multiline'), optional('comments', '行内评论', 'array')], { confirm: '向代码托管服务提交该审查。' }),
    review('state', '变更合并请求状态', [url, select('change', '状态', ['ready', 'draft', 'close', 'reopen'])], { confirm: '修改远端合并请求的状态。' }),
    review('sync', '更新分支', [url, sha, select('method', '同步方式', ['merge', 'rebase'])], { confirm: '更新远端合并请求的分支。' }),
    review('autoMerge', '设置自动合并', [url, check('enabled', '启用自动合并'), { ...sha, when: { key: 'enabled', values: [true] } },
      { ...mergeMethod, when: { key: 'enabled', values: [true] } }], { confirm: '更改该合并请求的自动合并设置。' }),
    review('merge', '合并指定提交', [url, sha, mergeMethod], { confirm: '将指定提交合并到远端目标分支。' }),
  ] },
  { name: '开发工具', actions: [
    local('ralph', '执行 Ralph 迭代', [field('objective', '目标', 'multiline'), optional('maxRounds', '最大轮数', 'integer', { min: 1, max: 64 })]),
    local('enter', '进入工作树', [optional('name', '工作树名称'), optional('from', '起始引用')], { workspace: 'worktree' }),
    local('exit', '退出工作树', [], { workspace: 'worktree' }),
    browser('list', '电脑、浏览器与 LSP 工具'),
    control('enable', '启用原生电脑操作', [], { confirm: '为当前 DSH 进程装载系统的电脑操作服务。' }),
    control('call', '执行已加载的工具', [field('name', '工具名'), field('args', '参数', 'object', { initial: '{}' })], { confirm: '在执行主机上调用该工具。' }),
  ] },
  { name: '消息反馈', actions: [
    forge('messages', '可评价的助手消息', [optional('offset', '跳过最近几条', 'integer', { min: 0 }), optional('limit', '返回条数', 'integer', { min: 1, max: 100 })]),
    forge('feedback', '本会话的消息评价'),
    local('rate', '评价消息', [message, { ...select('rating', '评价', ['positive', 'negative']), choiceLabels: { positive: '有帮助', negative: '有问题' } },
      feedbackType, optional('note', '备注', 'multiline'), optional('ifVersion', '已存在的版本')], feedbackConfirm),
    local('unrate', '删除评价', [message, field('ifVersion', '评价版本')], feedbackConfirm),
    local('session', '记录会话反馈', [feedbackType, field('text', '反馈', 'multiline')], feedbackConfirm),
  ] },
]
