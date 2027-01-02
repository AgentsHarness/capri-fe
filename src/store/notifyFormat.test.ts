import { beforeEach, describe, expect, it } from 'vitest'
import {
  appendChunkTurnPrompt,
  blocksPromptSummary,
  clearRecordedTurnPromptsForTest,
  clientRequestTitleSuffix,
  closeChunkTurnPrompt,
  describeClientRequest,
  formatNotifyBody,
  formatNotifyContext,
  recordLocalTurnPrompt,
  resolveRecordedTurnPrompt,
} from './notifyFormat'

beforeEach(() => {
  clearRecordedTurnPromptsForTest()
})

describe('notifyFormat', () => {
  it('formatNotifyBody 首行放核心细节，非重复时第二行附简短上下文', () => {
    expect(formatNotifyBody('把浏览器通知加到设置里', '会话：', '分析通知模块')).toBe(
      '把浏览器通知加到设置里\n会话：分析通知模块',
    )
    // 首轮 Prompt 与会话标题相同或前缀一致时不重复占第二行
    expect(formatNotifyBody('排查登录超时问题', '会话：', '排查登录超时问题')).toBe('排查登录超时问题')
    expect(formatNotifyBody('排查登录超时问题并补测试', '会话：', '排查登录超时问题…')).toBe(
      '排查登录超时问题并补测试',
    )
  })

  it('formatNotifyContext 组合 host 与目录名并处理兜底', () => {
    expect(formatNotifyContext({ hostName: 'Mac Studio', cwd: '/Users/benin/ccwork/acp-fe/' })).toBe(
      'Mac Studio · acp-fe',
    )
    expect(formatNotifyContext({ cwd: '/Users/benin/ccwork/acp-hub' })).toBe('acp-hub')
    expect(formatNotifyContext({ fallback: 'Codex' })).toBe('Codex')
    expect(formatNotifyContext({})).toBe('Capri')
  })

  it('describeClientRequest 提取工具命令、提问与选项', () => {
    expect(
      describeClientRequest('permission', {
        toolCall: { title: 'Bash', rawInput: { command: 'git status' } },
      }),
    ).toBe('Bash: git status')
    expect(
      describeClientRequest('permission', {
        toolCall: { title: '执行 git status', rawInput: { command: 'git status' } },
      }),
    ).toBe('执行 git status')
    expect(
      describeClientRequest('question', {
        questions: [{ question: '是否推送远端？' }],
      }),
    ).toBe('是否推送远端？')
    expect(clientRequestTitleSuffix('plan')).toBe('方案待确认')
    expect(clientRequestTitleSuffix('diff_review')).toBe('改动待审查')
    expect(clientRequestTitleSuffix('question')).toBe('需要回复')
    expect(clientRequestTitleSuffix('permission')).toBe('需要审批')
  })

  it('blocksPromptSummary 支持文本与纯图片输入', () => {
    expect(blocksPromptSummary([{ type: 'text', text: '第一行\n  第二行' }])).toBe('第一行 第二行')
    expect(blocksPromptSummary([{ type: 'image', data: 'abc', mimeType: 'image/png' }])).toBe('[图片]')
  })

  it('回合 Prompt 缓存：精确匹配 promptId、chunk 拼接且绝不拿上一轮顶替未知新轮', () => {
    recordLocalTurnPrompt('h1', 's1', 'p1', '第一轮：排查问题', true)
    // 同 promptId 的 chunk 回声不得重复拼接
    appendChunkTurnPrompt('h1', 's1', 'p1', '第一轮：排查问题')
    expect(resolveRecordedTurnPrompt('h1', 's1', 'p1')).toBe('第一轮：排查问题')

    // 未知的新 promptId 不得回退成第一轮的 Prompt
    expect(resolveRecordedTurnPrompt('h1', 's1', 'p2')).toBe('')

    // 纯 chunk 多段输入能正常拼合，回合结束后下一轮匿名 chunk 重新开始
    appendChunkTurnPrompt('h1', 's2', '', '第一段')
    appendChunkTurnPrompt('h1', 's2', '', '第二段')
    expect(resolveRecordedTurnPrompt('h1', 's2', '')).toBe('第一段 第二段')
    closeChunkTurnPrompt('h1', 's2')
    appendChunkTurnPrompt('h1', 's2', '', '新一轮')
    expect(resolveRecordedTurnPrompt('h1', 's2', '')).toBe('新一轮')
  })
})
