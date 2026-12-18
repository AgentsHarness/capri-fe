import { SESSION_PATH } from '../../types/session.generated'
import { check, field, operation, optional, select, type ActionSection } from './forms'

const review = operation('grok.changes', SESSION_PATH.GrokChanges)
const change = operation('grok.changes.manage', SESSION_PATH.GrokChangesManage, {
  write: true, workspace: 'gitWrite',
  confirm: '接受会将补丁标为已处理，拒绝会撤销对应的工作区改动。',
})
const code = operation('grok.code', SESSION_PATH.GrokCode)
const path = field('path', '文件路径')
const turn = field('promptIndex', '回合序号（从 0 开始）', 'integer', { min: 0 })
const decision = { ...select('decision', '处理方式', ['accept', 'reject']), choiceLabels: { accept: '接受', reject: '拒绝并撤销' } }
const symbol = [field('symbol', '符号名'), optional('path', '上下文文件相对路径')]
const position = [field('path', '文件相对路径'), field('row', '行号', 'integer', { min: 1 }), field('column', '列号', 'integer', { min: 1 })]
const limit = field('limit', '最多返回条数', 'integer', { min: 1, initial: '100' })

export const grokCodeActions: ActionSection[] = [
  { name: '代码审查', actions: [
    review('summary', '本次会话的改动统计'),
    review('files', '列出改动文件'),
    review('hunks', '查看补丁', [optional('path', '文件路径（留空查看全部）'),
      { ...select('source', '改动来源', ['all', 'agent', 'external']), choiceLabels: { all: '全部', agent: 'Agent', external: '外部' } }]),
    review('contents', '查看所有文件改动前后的内容'),
    change('hunk', '处理单个补丁', [field('hunkId', '补丁 ID'), decision]),
    change('file', '处理单个文件的补丁', [path, decision]),
    change('turn', '处理单个回合的补丁', [turn, decision]),
    change('all', '处理全部待审补丁', [decision], { confirm: '对本次会话的所有待审补丁应用所选操作。拒绝将撤销对应的工作区改动。' }),
    change('comment', '记录行内评论', [turn, path, field('startLine', '起始行', 'integer', { min: 1 }),
      field('endLine', '结束行', 'integer', { min: 1 }), select('side', '版本', ['new', 'old']),
      optional('text', '引用内容', 'multiline'), field('comment', '评论', 'multiline')],
    { workspace: 'gitSync', confirm: '将评论、代码引用和会话标识提交给 Grok 的审查服务。' }),
    change('deleteComment', '删除行内评论', [field('commentId', '评论 ID')],
      { workspace: 'gitSync', confirm: '向 Grok 的审查服务提交删除标记。' }),
  ] },
  { name: '代码搜索', actions: [
    code('fuzzy', '按名称模糊查找文件', [field('query', '文件名或路径片段'), optional('path', '子目录相对路径'),
      check('dirsOnly', '只查找目录'), check('hidden', '包含隐藏文件'), limit]),
    code('content', '搜索工作区内容', [field('query', '内容或正则表达式', 'multiline'),
      check('caseInsensitive', '忽略大小写'), check('wholeWord', '全词匹配'), check('isRegex', '使用正则表达式'),
      check('includeIgnored', '包含 Git 忽略的文件'), optional('includeGlobs', '包含路径模式', 'lines'),
      optional('excludeGlobs', '排除路径模式', 'lines'), optional('maxFiles', '最多返回文件数', 'integer', { min: 1 }), limit]),
    code('status', '检查代码索引状态'),
    code('definitions', '按名称查找定义', symbol), code('references', '按名称查找引用', symbol),
    code('gotoDefinition', '按光标位置查找定义', position), code('gotoReferences', '按光标位置查找引用', position),
  ] },
  { name: '输入建议', actions: [
    code('suggest', '补全输入', [field('text', '光标前的文字', 'multiline'),
      field('limit', '最多返回条数', 'integer', { min: 1, initial: '8' }), check('tokenOnly', '只补全文件和路径'),
      { ...check('includeAi', '允许使用模型补全'), when: { key: 'tokenOnly', values: [false] } },
      optional('model', '补全模型', 'text', { when: { key: 'includeAi', values: [true] } })]),
    code('suggestPrompt', '生成下一轮提问建议', [optional('model', '建议模型')], { description: '根据当前会话的最近一轮对话生成建议。' }),
  ] },
]
