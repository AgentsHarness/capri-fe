import { runtimeInfo } from '../../test/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useChatStore } from '../../store/chat'
import type { PendingReq } from '../../api/types'
import { QuestionModal } from './QuestionModal'

const transportMock = vi.hoisted(() => ({
  settings: vi.fn(),
  onEvent: () => () => {},
}))
vi.mock('../../api/client', () => ({ transport: { ...transportMock, providers: { grok: transportMock } } }))

const respondXaiMock = vi.fn(async () => true)
const dismissXaiMock = vi.fn(async () => {})

const ANCHOR_ID = 'capri-xai-question-anchor'

function askRow(
  requestId: string,
  params: Record<string, unknown>,
  extra?: Partial<PendingReq>,
) {
  return {
    requestId,
    sessionId: 's1', receivedAt: Date.now(),
    interactionKind: typeof params.interactionKind === 'string' ? params.interactionKind : 'question',
    params: {
      questions: [
        {
          question: 'Q?',
          options: [{ label: 'A', description: 'opt A' }],
        },
      ],
      ...params,
    },
    ...extra,
  }
}

function renderCard(
  params: Record<string, unknown>,
  requestId = 'r1',
  extra?: Partial<PendingReq>,
) {
  if (!document.getElementById(ANCHOR_ID)) {
    const anchor = document.createElement('div')
    anchor.id = ANCHOR_ID
    document.body.appendChild(anchor)
  }
  useChatStore.setState({
    xaiRequests: [askRow(requestId, params, extra)],
    respondXai: respondXaiMock,
    dismissXai: dismissXaiMock,
  })
  return render(<QuestionModal />)
}

afterEach(() => {
  useChatStore.setState({ hostId: undefined, runtimeHost: undefined, sessionId: undefined, sessions: [], runtimes: undefined })
  transportMock.settings.mockReset()
  transportMock.settings.mockResolvedValue({})
  document.getElementById(ANCHOR_ID)?.remove()
  document.body.querySelectorAll('input').forEach((el) => el.remove())
})

it('多文件审批只折叠路径，保留授权范围和单次决策', () => {
  renderCard({ interactionKind: 'permission', questions: [{
    question: 'Codex 请求修改文件\n2 个文件\na.ts\nb.ts → c.ts\n工作目录：/repo',
    options: [{ id: 'accept', label: '仅允许本次' }],
  }] })
  expect(screen.getByText(/b.ts → c.ts/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /2 个文件/ }))
  expect(screen.queryByText(/b.ts → c.ts/)).toBeNull()
  expect(screen.getByText('工作目录：/repo')).toBeVisible()
  expect(screen.getAllByText('仅允许本次')).toHaveLength(1)
})

it('标准提问只按 Host 给出的绝对截止时间倒计时，无需读取原生设置', () => {
  vi.useFakeTimers()
  try {
    useChatStore.setState({
      conn: 'ready', hostId: 'device', runtimeHost: 'device', sessionId: 's1',
      sessions: [{ sessionId: 's1', cwd: '/ws', runtimeId: 'worker' }],
      runtimes: [runtimeInfo('worker', { clientResponse: true })],
    })
    renderCard({ deadlineAt: Date.now() + 120_000 }, 'r-neutral', {
      sessionId: 's1', interactionKind: 'question', receivedAt: Date.now() - 20_000, deadlineAt: Date.now() + 25_000,
    })
    expect(screen.getByRole('status')).toHaveTextContent('提问倒计时 0:25')
    act(() => { vi.advanceTimersByTime(25_000) })
    expect(screen.getByRole('status')).toHaveTextContent('提问已超时')
    expect(transportMock.settings).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})

describe('QuestionModal 超时与输入', () => {
  it('缺少绝对截止时间时不启动计时器，也不读取 Agent 设置', () => {
    renderCard({ timeout_secs: 30 })
    expect(screen.queryByRole('status')).toBeNull()
    expect(transportMock.settings).not.toHaveBeenCalled()
  })

  it('重连沿用 Host 截止时间，超时后禁止再次提交', () => {
    vi.useFakeTimers()
    try {
      const card = { receivedAt: Date.now(), deadlineAt: Date.now() + 45_000 }
      renderCard({}, 'replay', card)
      act(() => vi.advanceTimersByTime(20_000))
      act(() => useChatStore.setState({ xaiRequests: [askRow('replay', {}, card)] }))
      expect(screen.getByRole('status')).toHaveTextContent('0:25')
      act(() => vi.advanceTimersByTime(25_000))
      expect(screen.getByRole('status')).toHaveTextContent('已超时')
      respondXaiMock.mockClear()
      fireEvent.click(screen.getByRole('button', { name: '提交' }))
      expect(respondXaiMock).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('普通单选使用选项 ID，重名选项也能区分', async () => {
    respondXaiMock.mockClear()
    renderCard({ questions: [{ question: '选择', options: [{ id: 'a', label: '重复' }, { id: 'b', label: '重复' }] }] },
      'select', { interactionKind: 'select' })
    fireEvent.click(screen.getAllByText('重复')[1])
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(respondXaiMock).toHaveBeenCalledWith('select', { outcome: 'accepted', optionId: 'b' }))
  })
})

describe('QuestionModal 键盘选择 + 提交', () => {
  beforeEach(() => {
    respondXaiMock.mockClear()
    dismissXaiMock.mockClear()
  })

  const twoOptions = {
    questions: [
      {
        question: 'Q?',
        options: [
          { label: 'A', description: 'opt A' },
          { label: 'B', description: 'opt B' },
        ],
      },
    ],
  }

  it('Capri 审批按选项 ID 区分同名操作，禁用自由输入', async () => {
    renderCard({
      interactionKind: 'permission',
      allowInput: false,
      questions: [{ question: '执行？', options: [{ id: 'once', label: '允许' }, { id: 'always', label: '允许' }] }],
    })
    const choices = await screen.findAllByText('允许')
    expect(screen.queryByRole('textbox')).toBeNull()
    fireEvent.click(choices[1]!)
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() => expect(respondXaiMock).toHaveBeenCalledWith('r1', {
      outcome: 'accepted', optionId: 'always',
    }))
  })

  it('最后一题按 Enter → 提交刚选中的那一项（不是上一次渲染的旧选择）', async () => {
    renderCard(twoOptions)
    await waitFor(() => expect(screen.getByText('Q?')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() =>
      expect(respondXaiMock).toHaveBeenCalledWith('r1', {
        outcome: 'accepted',
        answers: { 'Q?': ['A'] },
      }),
    )
  })

  it('点击选项直接选中该项并提交', async () => {
    renderCard(twoOptions)
    await waitFor(() => expect(screen.getByText('Q?')).not.toBeNull())
    fireEvent.click(screen.getByText('B'))
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() =>
      expect(respondXaiMock).toHaveBeenCalledWith('r1', {
        outcome: 'accepted',
        answers: { 'Q?': ['B'] },
      }),
    )
  })

  it('多题：第一题 Enter 只前进到下一题，最后一题才提交（含各题选择）', async () => {
    renderCard({
      questions: [
        { question: 'Q1?', options: [{ label: 'A1' }, { label: 'A2' }] },
        { question: 'Q2?', options: [{ label: 'B1' }, { label: 'B2' }] },
      ],
    })
    await waitFor(() => expect(screen.getByText('Q1?')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(respondXaiMock).not.toHaveBeenCalled()
    // 前进到第二题，聚焦第 2 项后 Enter → 提交两题
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() =>
      expect(respondXaiMock).toHaveBeenCalledWith('r1', {
        outcome: 'accepted',
        answers: { 'Q1?': ['A1'], 'Q2?': ['B2'] },
      }),
    )
  })

  it('多选卡片：Space 切换不提交，提交按钮走当前选择', async () => {
    renderCard({
      questions: [
        { question: 'M?', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] },
      ],
    })
    await waitFor(() => expect(screen.getByText('M?')).not.toBeNull())
    fireEvent.keyDown(window, { key: ' ' })
    expect(respondXaiMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '提交' }))
    await waitFor(() =>
      expect(respondXaiMock).toHaveBeenCalledWith('r1', {
        outcome: 'accepted',
        answers: { 'M?': ['X'] },
      }),
    )
  })

  it('选项无 preview 时不渲染预览容器', async () => {
    renderCard({
      questions: [
        { question: 'Q?', options: [{ label: 'A' }, { label: 'B' }] },
      ],
    })
    await waitFor(() => expect(screen.getByText('Q?')).not.toBeNull())
    expect(screen.queryByText('选项说明')).toBeNull()
  })

  it('存在 preview 选项时预留固定预览框，切换选项时稳定展示相应预览或占位', async () => {
    renderCard({
      questions: [
        {
          question: 'Q?',
          options: [
            { label: 'Opt1', preview: 'Preview content 1' },
            { label: 'Opt2' },
          ],
        },
      ],
    })
    await waitFor(() => expect(screen.getByText('Q?')).not.toBeNull())
    // 初始游标在 Opt1，展示预览框及 Opt1 说明
    expect(screen.getByText(/选项说明/)).not.toBeNull()
    expect(screen.getByText('Preview content 1')).not.toBeNull()

    // 移动游标至 Opt2（无 preview）：预览框不消失，展示占位文案
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    await waitFor(() => expect(screen.getByText('该选项无详细说明')).not.toBeNull())
    expect(screen.getByText(/选项说明/)).not.toBeNull()
  })
})

describe('QuestionModal 提交等待态', () => {
  const twoOptions = {
    questions: [
      {
        question: 'Q?',
        options: [{ label: 'A' }, { label: 'B' }],
      },
    ],
  }

  it('回执未到 → 提交按钮转圈且禁用，其余出口一起锁住；连点只发一次请求', async () => {
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    respondXaiMock.mockClear()
    respondXaiMock.mockImplementation(() => gate.then(() => true))
    renderCard(twoOptions)
    await waitFor(() => expect(screen.getByText('Q?')).not.toBeNull())
    fireEvent.click(screen.getByText('A'))
    const submit = screen.getByRole('button', { name: /提交/ })
    fireEvent.click(submit)
    fireEvent.click(submit)
    expect(respondXaiMock).toHaveBeenCalledTimes(1)
    expect(submit).toBeDisabled()
    expect(submit.querySelector('svg.animate-spin')).not.toBeNull()
    // 取消也一起锁住：第二笔应答会撞上「已过期」。
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled()
    release()
    await act(async () => {})
    expect(screen.getByRole('button', { name: /提交/ })).not.toBeDisabled()
  })

  it('应答失败（store 保留卡片）→ 转圈收起，用户可以重试', async () => {
    respondXaiMock.mockClear()
    respondXaiMock.mockRejectedValueOnce(new Error('offline'))
    renderCard(twoOptions)
    await waitFor(() => expect(screen.getByText('Q?')).not.toBeNull())
    fireEvent.click(screen.getByText('A'))
    const submit = screen.getByRole('button', { name: /提交/ })
    fireEvent.click(submit)
    await waitFor(() => expect(submit).not.toBeDisabled())
    expect(submit.querySelector('svg.animate-spin')).toBeNull()
    fireEvent.click(submit)
    expect(respondXaiMock).toHaveBeenCalledTimes(2)
  })
})

it('保留编辑请求的多行预填与提交时的缩进', async () => {
  respondXaiMock.mockReset()
  renderCard({ multiline: true, prefill: '  one\ntwo', questions: [{ question: 'edit', options: [] }] }, 'editor', { interactionKind: 'editor' })
  const input = screen.getByRole('textbox', { name: 'edit' })
  expect(input).toHaveValue('  one\ntwo')
  fireEvent.change(input, { target: { value: '  three\n    four\n' } })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '提交' })) })
  await waitFor(() => expect(respondXaiMock).toHaveBeenCalledWith('editor', expect.objectContaining({
    value: '  three\n    four\n',
  })))
})

describe('通用审批卡的确认边界', () => {
  const prompt = 'bash\ncd /tmp/a b\n  pwd'
  const permission = {
    interactionKind: 'permission',
    questions: [{ question: prompt, options: [{ id: 'accept', label: '允许一次' }, { id: 'decline', label: '拒绝' }] }],
  }
  beforeEach(() => {
    respondXaiMock.mockReset()
    dismissXaiMock.mockReset().mockResolvedValue(undefined)
  })

  it('点击拒绝后，即使鼠标移到允许，回车仍提交已选 ID 和原始多行标题', async () => {
    renderCard(permission, 'codex')
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    fireEvent.mouseEnter(screen.getByRole('button', { name: '允许一次' }))
    fireEvent.keyDown(window, { key: 'Enter' })
    await waitFor(() => expect(respondXaiMock).toHaveBeenCalledWith('codex', {
      outcome: 'accepted', optionId: 'decline',
    }))
  })

  it('审批首次回车只明确选择，取消按钮保留自己的键盘语义', async () => {
    renderCard(permission, 'dsh')
    expect(screen.getByRole('button', { name: '提交' })).toBeDisabled()
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(respondXaiMock).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '提交' })).toBeEnabled()
    const cancel = screen.getByRole('button', { name: '取消' })
    expect(fireEvent.keyDown(cancel, { key: 'Enter' })).toBe(true)
    expect(respondXaiMock).not.toHaveBeenCalled()
    fireEvent.click(cancel)
    await waitFor(() => expect(dismissXaiMock).toHaveBeenCalledWith('dsh'))
  })

  it('方向键同步移动审批焦点和选择，其他控件上的回车不会提交审批', async () => {
    renderCard(permission, 'keyboard')
    const allow = screen.getByRole('button', { name: '允许一次' })
    const reject = screen.getByRole('button', { name: '拒绝' })
    act(() => allow.focus())
    fireEvent.keyDown(allow, { key: 'ArrowDown' })
    expect(reject).toHaveFocus()
    expect(reject).toHaveAttribute('aria-pressed', 'true')
    const other = render(<button aria-pressed="true">其他操作</button>)
    fireEvent.keyDown(other.container.firstElementChild!, { key: 'Enter' })
    expect(respondXaiMock).not.toHaveBeenCalled()
    fireEvent.keyDown(reject, { key: 'Enter' })
    await waitFor(() => expect(respondXaiMock).toHaveBeenCalledWith('keyboard', expect.objectContaining({ optionId: 'decline' })))
  })

  it('上一张卡片的迟到回执不能解除下一张卡的提交锁', async () => {
    let finishFirst!: () => void
    let finishSecond!: () => void
    respondXaiMock.mockReturnValueOnce(new Promise<boolean>(resolve => { finishFirst = () => resolve(true) }))
      .mockReturnValueOnce(new Promise<boolean>(resolve => { finishSecond = () => resolve(true) }))
    renderCard(permission, 'one')
    const answer = () => {
      fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
      fireEvent.click(screen.getByRole('button', { name: '提交' }))
    }
    answer()
    act(() => useChatStore.setState({ xaiRequests: [askRow('two', permission)] }))
    answer()
    await act(async () => finishFirst())
    expect(screen.getByRole('button', { name: '提交' })).toBeDisabled()
    await act(async () => finishSecond())
    expect(screen.getByRole('button', { name: '提交' })).toBeEnabled()
  })
})
