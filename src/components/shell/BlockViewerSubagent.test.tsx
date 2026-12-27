import { act, fireEvent, render, screen } from '@testing-library/react'
import { connectedRuntime } from '../../test/runtime'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useChatStore } from '../../store/chat'
import { handleSubagentEvent } from '../../store/chat/subagentEvent'
import { BlockViewer } from './BlockViewer'
import type { ScrollEntry } from '../../api/types'

describe('BlockViewer Subagent Composer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime('grok', { subagentList: true, subagentMessage: true, subagentMessageTextOnly: true, images: true }),
      sessionId: 'parent',
      sessions: [{ sessionId: 'parent', runtimeId: 'grok', cwd: '/work' }],
      viewerEntryId: 'sub-1',
      entries: [
        {
          id: 'sub-1',
          kind: 'subagent',
          title: 'Code Reviewer',
          status: 'started',
          running: true,
          subagentId: 'sa-456',
          childSessionId: 'child-sess-1',
        } as Extract<ScrollEntry, { kind: 'subagent' }>,
      ],
    })
  })

  it('Grok 只在 Host 持有本次运行的投递地址时打开文字消息框，Esc 只关最上层', () => {
    render(<BlockViewer />)
    expect(screen.queryByTitle('给子代理发消息')).toBeNull()
    act(() => useChatStore.setState(s => ({ entries: s.entries.map(e => ({ ...e, canMessage: true })) })))
    fireEvent.click(screen.getByTitle('给子代理发消息'))
    const editor = screen.getByRole('textbox', { name: '子代理消息' })
    expect(editor.closest('form')?.querySelector('input[type=file]')).toBeNull()
    fireEvent.keyDown(editor, { key: 'Escape' })
    expect(screen.queryByRole('textbox', { name: '子代理消息' })).toBeNull()
    expect(useChatStore.getState().viewerEntryId).toBe('sub-1')
  })

  it('只有运行 ID 时展示任务与最终回复，且不会拿运行 ID 请求子会话历史', () => {
    const fetch = vi.spyOn(useChatStore.getState(), 'fetchSubagentView')
    const { getState, setState } = useChatStore
    const send = (tag: string, fields: object) => handleSubagentEvent(getState, setState, tag, {
      parentSessionId: 'parent', subagentId: 'run-id', ...fields,
    })
    send('subagent_spawned', { description: 'Reviewer', taskPreview: '检查提交记录' })
    setState({ viewerEntryId: getState().subagentIndex['run-id'] })
    render(<BlockViewer />)
    expect(screen.getByText('检查提交记录')).toBeVisible()
    act(() => send('subagent_progress', { taskPreview: '核对最后两次变更' }))
    expect(screen.getByText('核对最后两次变更')).toBeVisible()
    act(() => send('subagent_finished', { status: 'completed', output: '核对完成' }))
    expect(screen.getByText('核对完成')).toBeVisible()
    expect(screen.queryByTitle('给子代理发消息')).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    fetch.mockRestore()
  })

  it('子会话历史尚未返回回复时显示完成事件的结果，回放补齐后只展示一次', () => {
    const { getState, setState } = useChatStore
    const child = { subagent_id: 'grok-run', child_session_id: 'grok-child' }
    handleSubagentEvent(getState, setState, 'subagent_spawned', child)
    setState({ viewerEntryId: getState().subagentIndex['grok-run'],
      subagentViews: { 'grok-child': { fetchState: 'loaded', items: [] } } })
    render(<BlockViewer />)
    act(() => handleSubagentEvent(getState, setState, 'subagent_finished', {
      ...child, status: 'completed', output: '来自完成事件的回复',
    }))
    expect(screen.getByText('来自完成事件的回复')).toBeVisible()
    act(() => setState({ subagentViews: { 'grok-child': { fetchState: 'loaded', items: [
      { id: 'request', kind: 'user', text: '任务原文' },
      { id: 'answer', kind: 'assistant', text: '来自完成事件的回复' },
    ] } } }))
    expect(screen.getByText('任务原文')).toBeVisible()
    expect(screen.getByText('来自完成事件的回复')).toBeVisible()
  })

  it('已结束的子代理弹窗同样不渲染 composer', () => {
    useChatStore.setState({
      entries: [
        {
          id: 'sub-1',
          kind: 'subagent',
          title: 'Code Reviewer',
          status: 'completed',
          running: false,
          canMessage: true,
          subagentId: 'sa-456',
          childSessionId: 'child-sess-1',
        } as Extract<ScrollEntry, { kind: 'subagent' }>,
      ],
    })

    render(<BlockViewer />)
    expect(screen.queryByTitle('给子代理发消息')).toBeNull()
  })

})

describe('BlockViewer 子代理顶部信息汇总与去重', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('运行中且有上下文窗口时：展示进度条与最后工具，抑制重复的独立 token 项、detail 摘要、general-purpose 与 subagentId', () => {
    useChatStore.setState({
      viewerEntryId: 'sub-run',
      entries: [
        {
          id: 'sub-run',
          kind: 'subagent',
          title: '检查渲染管线',
          status: 'started',
          running: true,
          subagentId: '01a0e812-30d4-7613-88d6-10058b44657d',
          childSessionId: 'child-1',
          subagentType: 'general-purpose',
          model: 'grok-4.7',
          reasoningEffort: 'high',
          turns: 3,
          toolCalls: 7,
          tokensUsed: 50_000,
          contextWindowTokens: 128_000,
          contextUsagePct: 42,
          errorCount: 1,
          toolsUsed: ['read_file', 'grep'],
          detail: 'turns=3 tools=7 42% · 12s',
          durationMs: 12_000,
        } as Extract<ScrollEntry, { kind: 'subagent' }>,
      ],
    })

    const { container } = render(<BlockViewer />)
    const headerText = container.querySelector('header')?.textContent ?? ''

    expect(headerText).toContain('检查渲染管线')
    expect(headerText).toContain('grok-4.7(high)')
    expect(headerText).not.toContain('(grok-4.7(high))')
    expect(headerText).toContain('3 turns')
    expect(headerText).toContain('7 tools')
    expect(headerText).toContain('1 error')
    expect(headerText).toContain('Running: grep')
    expect(headerText).toContain('50K / 128K tok')
    expect(headerText).not.toContain('general-purpose')
    expect(headerText).not.toContain('turns=3')
    expect(headerText).not.toContain('01a0e812-30d4-7613-88d6-10058b44657d')
    // 50K 已在上下文窗口 "50K / 128K tok" 中展示，不再重复渲染独立的 "50K tok" 段
    expect(headerText.match(/50K/g)).toHaveLength(1)
  })

  it('已结束时：不展示上下文进度条与 Running 工具，保留独立 token 段，且 title 等于 subagentId 时不把原始 ID 当标题渲染', () => {
    useChatStore.setState({
      viewerEntryId: 'sub-done',
      entries: [
        {
          id: 'sub-done',
          kind: 'subagent',
          title: 'sa-raw-uuid-999',
          status: 'completed',
          running: false,
          subagentId: 'sa-raw-uuid-999',
          childSessionId: 'child-2',
          subagentType: 'code-reviewer',
          model: 'grok-4.7',
          turns: 1,
          toolCalls: 1,
          tokensUsed: 18_000,
          contextWindowTokens: 128_000,
          contextUsagePct: 14,
          toolsUsed: ['read_file'],
          durationMs: 45_000,
        } as Extract<ScrollEntry, { kind: 'subagent' }>,
      ],
    })

    const { container } = render(<BlockViewer />)
    const headerText = container.querySelector('header')?.textContent ?? ''

    expect(headerText).toContain('Agent done')
    expect(headerText).not.toContain('sa-raw-uuid-999')
    expect(headerText).toContain('code-reviewer · grok-4.7')
    expect(headerText).toContain('1 turn')
    expect(headerText).toContain('1 tool')
    expect(headerText).toContain('18K tok')
    expect(headerText).not.toContain('Running:')
    expect(headerText).not.toContain('128K tok')
  })
})
