import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useChatStore } from '../../../store/chat'
import { connectedRuntime } from '../../../test/runtime'
import { AgyQuestionDraft } from './AgyQuestionDraft'

const entry = {
  id: 'q', kind: 'tool' as const, title: 'Run ask_question', status: 'failed', verb: 'Run',
  raw: { name: 'ask_question', toolFormat: 'question.draft.v1', rawInput: { questions: [
    { question: '颜色', options: ['红', '蓝'] },
    { question: '平台', options: ['桌面', '手机'], is_multi_select: true },
  ] } },
}

const initial = useChatStore.getState()
afterEach(() => { useChatStore.setState(initial, true) })

it('只在最新提问准备完整的单选和多选回复，保留已有草稿', () => {
  useChatStore.setState({ ...connectedRuntime('agy'), conn: 'ready', sessionId: 's', entries: [entry] })
  render(<AgyQuestionDraft entry={entry} />)
  const draft = screen.getByRole('button', { name: '填入回复' })
  fireEvent.click(screen.getByText('红'))
  fireEvent.click(screen.getByText('蓝'))
  expect(draft).toBeDisabled()
  fireEvent.click(screen.getByText('桌面'))
  fireEvent.click(screen.getByText('手机'))
  act(() => useChatStore.setState({ composerDraftLen: 3 }))
  expect(draft).toBeDisabled()
  act(() => useChatStore.setState({ composerDraftLen: 0 }))
  fireEvent.click(draft)
  expect(useChatStore.getState().branchDraft?.text).toBe('回答「颜色」：蓝\n回答「平台」：桌面、手机')
  act(() => useChatStore.setState({ entries: [entry, { kind: 'user', id: 'next', text: 'new', expanded: false }] }))
  expect(screen.queryByText('填入回复')).toBeNull()
})
