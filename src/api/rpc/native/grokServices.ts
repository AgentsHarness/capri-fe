import { SESSION_PATH } from '../../types/session.generated'
import { field, operation, optional, select, type ActionSection } from './forms'

const cloud = operation('grok.cloud', SESSION_PATH.GrokCloud)
const editCloud = operation('grok.cloud.manage', SESSION_PATH.GrokCloudManage, { write: true, workspace: 'gitSync' })
const environment = field('environmentId', '环境 ID')
const configuration = [optional('description', '说明'), optional('repository', '仓库'), optional('defaultBranch', '默认分支'),
  optional('containerImage', '容器镜像'), optional('setupScript', '初始化脚本', 'multiline')]
const drafts = operation('grok.feedback', SESSION_PATH.GrokDrafts)
const editDraft = operation('grok.feedback.manage', SESSION_PATH.GrokDraftsManage, { write: true, workspace: 'mkdir' })
const draftId = field('draftId', '草稿 ID')
const report = [draftId, field('title', '标题'), field('details', '详细内容', 'multiline'),
  { ...select('type', '类型', ['bug', 'idea', 'missing_capability']), choiceLabels: { bug: '缺陷', idea: '建议', missing_capability: '缺少功能' } },
  optional('area', '产品区域'), optional('taskCategory', '任务类型', 'text', { choices: ['code_edit', 'debug', 'explain', 'plan', 'shell', 'search', 'review', 'other'] }),
  optional('failureMode', '失败类型', 'text', { hint: '如 lost_context' })]

export const grokServices: ActionSection[] = [
  { name: '云端环境', actions: [
    cloud('list', '查看云端环境'),
    editCloud('create', '新建云端环境', [field('name', '环境名称'), ...configuration],
      { confirm: '将仓库、镜像和初始化配置提交给 Grok 创建云端环境。' }),
    editCloud('update', '修改云端环境', [environment, optional('name', '环境名称'), ...configuration],
      { description: '留空的字段会保留现有配置。', confirm: '将填写的配置应用到指定的 Grok 云端环境。' }),
    editCloud('delete', '删除云端环境', [environment], { confirm: '永久删除指定的 Grok 云端环境。' }),
    editCloud('terminate', '停止云端沙箱', [field('sandboxId', '沙箱 ID')], { confirm: '终止该沙箱和其中正在运行的任务。' }),
  ] },
  { name: '反馈', actions: [
    { key: 'grok.feedback', title: '发送会话反馈', path: SESSION_PATH.GrokFeedback, write: true,
      fields: [field('text', '反馈内容', 'multiline')], confirm: '将反馈和会话标识发送给 Grok。' },
    drafts('list', '当前会话的反馈草稿'), drafts('get', '查看草稿', [draftId]),
    editDraft('update', '保存草稿', report, { confirm: '用填写的内容替换所选的本地反馈草稿。' }),
    editDraft('delete', '删除草稿', [draftId], { confirm: '删除所选的本地反馈草稿。' }),
    editDraft('send', '提交反馈草稿', report, { workspace: 'gitSync', confirm: '按填写的内容发送反馈，提交成功后 Grok 会移除对应的草稿。' }),
    editDraft('trace', '提交草稿并附会话追踪', report, { workspace: 'gitSync',
      confirm: '向 Grok 提交反馈，并将当前会话的追踪归档一同上传。归档可能包含提示词、文件内容和工具输出。' }),
    editDraft('dismiss', '关闭反馈邀请', [field('requestId', '邀请 ID')], { workspace: 'gitSync', confirm: '告知 Grok 忽略这次反馈邀请。' }),
  ] },
]
