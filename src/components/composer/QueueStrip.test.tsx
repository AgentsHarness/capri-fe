import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { QueueStrip } from './QueueStrip'
import { usePromptQueue, type QueuedPrompt } from '../../store/promptQueue'
import { queueAccess } from '../../store/chat/queueAccess'
import { useChatStore } from '../../store/chat'
import { connectedRuntime } from '../../test/runtime'

const access = queueAccess({
  ...useChatStore.getState(),
  ...connectedRuntime('grok', {
    followUp: true, steer: true, queueInterject: true, queueReorder: true, queueEdit: true, queueRemove: true,
  }),
  sessionId: 'sess-1', conn: 'busy',
})

beforeEach(() => { usePromptQueue.setState({ snapshotReady: true }) })

function makePrompt(id: string, text: string, overrides: Partial<QueuedPrompt> = {}): QueuedPrompt {
  return {
    id,
    text,
    blocks: [{ type: 'text', text }],
    ts: Date.now(),
    ...overrides,
  }
}

function makeNav(queue: QueuedPrompt[], overrides = {}) {
  return {
    queue,
    queuePanelOpen: true,
    setQueuePanelOpen: vi.fn(),
    queueEditIndex: null,
    queueEditDraft: '',
    queueSel: 0,
    setQueueSel: vi.fn(),
    queueFocus: false,
    setQueueFocus: vi.fn(),
    queueDrag: null,
    queuePanelRef: { current: null },
    onQueueGripPointerDown: vi.fn(),
    onQueueGripPointerMove: vi.fn(),
    onQueueGripPointerUp: vi.fn(),
    ...overrides,
  }
}

describe('QueueStrip', () => {
  it('排队消息长时间未确认时只提示状态，不允许手动操作', () => {
    const pending = makePrompt('pending', '消息', { uncertain: true, ts: Date.now() - 15_000 })
    render(
      <QueueStrip
        access={access}
        nav={makeNav([pending])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
        onToggleMode={vi.fn()}
      />,
    )
    expect(screen.getByRole('status')).toBeVisible()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('队列空或面板关闭时渲染为 null', () => {
    const { container: c1 } = render(
      <QueueStrip
        access={access}
        nav={makeNav([])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    expect(c1.firstChild).toBeNull()

    const { container: c2 } = render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'first')], { queuePanelOpen: false })}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    expect(c2.firstChild).toBeNull()
  })

  it('headSteer 为 false 时：队首显示「队列」切换按钮（边框为 prompt-border）', () => {
    const onToggle = vi.fn()
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'hello world')])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
        onToggleMode={onToggle}
      />,
    )
    const btn = screen.getByRole('button', { name: '队列' })
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('text-gn-fg2')
    expect(btn.getAttribute('title')).toContain('当前为 queue（队列）')
    expect(btn).not.toBeDisabled()

    fireEvent.click(btn)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('headSteer 为 true 时：队首显示「引导」切换按钮（青色高亮）', () => {
    const onToggle = vi.fn()
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'hello world')])}
        sendQueuedItem={vi.fn()}
        headSteer={true}
        onToggleMode={onToggle}
      />,
    )
    const btn = screen.getByRole('button', { name: '引导' })
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('text-gn-cyan')
    expect(btn.getAttribute('title')).toContain('当前为 steer（引导）')
    expect(btn).not.toBeDisabled()

    fireEvent.click(btn)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('togglingMode 为 true 时切换按钮处于 disabled 状态', () => {
    const onToggle = vi.fn()
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'hello world')])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
        onToggleMode={onToggle}
        togglingMode={true}
      />,
    )
    const btn = screen.getByRole('button', { name: '队列' })
    expect(btn).toBeDisabled()
  })

  it('点击切换按钮阻止事件冒泡，不触发行的选择 setQueueSel', () => {
    const onToggle = vi.fn()
    const setQueueSel = vi.fn()
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'hello world')], { setQueueSel })}
        sendQueuedItem={vi.fn()}
        headSteer={true}
        onToggleMode={onToggle}
      />,
    )
    const btn = screen.getByRole('button', { name: '引导' })
    fireEvent.click(btn)
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(setQueueSel).not.toHaveBeenCalled()
  })

  it('多行队列仅在队首显示模式按钮，后续行不显示', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav([
          makePrompt('q1', 'first'),
          makePrompt('q2', 'second'),
        ])}
        sendQueuedItem={vi.fn()}
        headSteer={true}
        onToggleMode={vi.fn()}
      />,
    )
    // 只有一个「引导」按钮
    expect(screen.getAllByRole('button', { name: '引导' })).toHaveLength(1)
  })

  it('失败（degraded）队首行不显示模式按钮', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'failed', { degraded: true })])}
        sendQueuedItem={vi.fn()}
        headSteer={true}
      />,
    )
    expect(screen.queryByRole('button', { name: '引导' })).toBeNull()
  })

  it('纯图片行：每张图一个 [image N] 标记，点开是全屏预览', () => {
    const imgs = [
      { type: 'image', data: 'AA', mimeType: 'image/png' },
      { type: 'image', data: 'BB', mimeType: 'image/jpeg' },
    ]
    render(
      <QueueStrip
        access={access}
        nav={makeNav([
          makePrompt('q1', '', { blocks: [{ type: 'text', text: '' }, ...imgs] }),
        ])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    // 正文为空也不该是一条空行：标记就是这行的内容。
    expect(screen.getByRole('button', { name: '[image 1]' })).not.toBeNull()
    const second = screen.getByRole('button', { name: '[image 2]' })
    expect(second.getAttribute('title')).toBe('点击查看图片')
    fireEvent.click(second)
    expect(screen.getByRole('dialog', { name: '图片预览 2/2' })).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '关闭预览' }))
    expect(screen.queryByRole('dialog', { name: /图片预览/ })).toBeNull()
  })

  it('正文 + 单张附图：正文照旧展示，标记不带序号且进 tooltip', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav([
          makePrompt('q1', '看下这张', {
            blocks: [
              { type: 'text', text: '看下这张' },
              { type: 'image', data: 'AA', mimeType: 'image/png' },
            ],
          }),
        ])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    const rowText = screen.getByTitle('看下这张 [image]')
    expect(rowText).not.toBeNull()
    expect(rowText.textContent).toBe('看下这张[image]')
    expect(screen.getByRole('button', { name: '[image]' })).not.toBeNull()
  })

  it('列表行距固定 gap-1 且行 shrink-0：条目变多时滚动，不压缩行间距', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav([
          makePrompt('q1', 'first'),
          makePrompt('q2', 'second'),
          makePrompt('q3', 'third'),
        ])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    const list = document.querySelector('[data-queue-idx]')!.parentElement!
    expect(list.className).toContain('gap-1')
    expect(list.className).toContain('max-h-40')
    for (const el of list.children) {
      expect((el as HTMLElement).className).toContain('shrink-0')
    }
  })

  it('抓手只是视觉提示（非按钮），按钮之外整行可拖拽', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'hello')])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    // 旧的抓手按钮不存在了——拖拽排序不占一个可聚焦的按钮位。
    expect(screen.queryByRole('button', { name: '拖拽排序' })).toBeNull()
    const row = document.querySelector('[data-queue-idx]')!
    expect(row.className).toContain('cursor-grab')
  })

  it('拖动中：抓起行半透明，落点行渲染平直插入线', () => {
    const onUp = vi.fn()
    render(
      <QueueStrip
        access={access}
        nav={makeNav(
          [makePrompt('q1', 'first'), makePrompt('q2', 'second'), makePrompt('q3', 'third')],
          {
            queueDrag: { from: 0, to: 1, slot: 2, over: 1 },
            onQueueGripPointerUp: onUp,
          },
        )}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    const rows = document.querySelectorAll('[data-queue-idx]')
    expect((rows[0] as HTMLElement).className).toContain('opacity-40')
    expect((rows[2] as HTMLElement).className).not.toContain('border-t')

    // 槽位 2 在第 2 行（third）上方渲染平直青色插入线
    const indicator = rows[2].querySelector('[data-drop-indicator]')
    expect(indicator).not.toBeNull()
    expect(indicator?.className).toContain('-top-[2px]')
    expect(indicator?.className).toContain('bg-gn-cyan')
    expect(indicator?.className).toContain('h-0.5')
  })

  it('拖动至队首（slot 0）时在首行上方渲染插入线', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav(
          [makePrompt('q1', 'first'), makePrompt('q2', 'second')],
          {
            queueDrag: { from: 1, to: 0, slot: 0, over: 0 },
          },
        )}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    const rows = document.querySelectorAll('[data-queue-idx]')
    const indicator = rows[0].querySelector('[data-drop-indicator]')
    expect(indicator).not.toBeNull()
    expect(indicator?.className).toContain('-top-[2px]')
    expect(indicator?.className).toContain('bg-gn-cyan')
  })

  it('拖动至队尾（slot = queue.length）时在最后一行下方渲染插入线', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav(
          [makePrompt('q1', 'first'), makePrompt('q2', 'second')],
          {
            queueDrag: { from: 0, to: 1, slot: 2, over: 1 },
          },
        )}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    const rows = document.querySelectorAll('[data-queue-idx]')
    const indicator = rows[1].querySelector('[data-drop-indicator]')
    expect(indicator).not.toBeNull()
    expect(indicator?.className).toContain('-bottom-[2px]')
    expect(indicator?.className).toContain('bg-gn-cyan')
  })

  it('拖动至原地（no-op）时不显示插入指示线', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav(
          [makePrompt('q1', 'first'), makePrompt('q2', 'second')],
          {
            queueDrag: { from: 0, to: 0, slot: 0, over: 0 },
          },
        )}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    expect(document.querySelector('[data-drop-indicator]')).toBeNull()
  })

  it('发送按钮适配移动端短文本且抓手具备 touch-none', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'hello'), makePrompt('q2', 'world')])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
      />,
    )
    const rows = document.querySelectorAll('[data-queue-idx]')

    // 移动端短标签「发送」，桌面端全标签「立即发送」
    const sendBtn = rows[0].querySelector('button[title="立即发送这条"]')!
    expect(sendBtn.textContent).toContain('立即发送')
    expect(sendBtn.textContent).toContain('发送')

    // 抓手包含 data-queue-grip 与 touch-none
    const grip = rows[0].querySelector('[data-queue-grip]')!
    expect(grip).not.toBeNull()
    expect(grip.className).toContain('touch-none')
  })

  it('一行在发送：只锁该行的操作，另一行的删除/编辑仍可用', () => {
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'first'), makePrompt('q2', 'second')])}
        sendQueuedItem={vi.fn()}
        headSteer={false}
        sendingId="q1"
      />,
    )
    const rows = document.querySelectorAll('[data-queue-idx]')
    const del = (r: Element) =>
      r.querySelector('button[aria-label="删除这条排队消息"]') as HTMLButtonElement
    const edit = (r: Element) =>
      r.querySelector('button[title="弹窗编辑这条排队消息"]') as HTMLButtonElement
    expect(del(rows[0])).toBeDisabled()
    expect(edit(rows[0])).toBeDisabled()
    expect(del(rows[1])).not.toBeDisabled()
    expect(edit(rows[1])).not.toBeDisabled()
  })

  it('访客只读：正文与附图标记可见，抓手图标保留但不可拖，发送/编辑/删除/队首模式都不渲染', () => {
    const onToggle = vi.fn()
    const sendQueuedItem = vi.fn()
    render(
      <QueueStrip
        access={access}
        nav={makeNav([makePrompt('q1', 'hello world')])}
        sendQueuedItem={sendQueuedItem}
        headSteer={false}
        onToggleMode={onToggle}
        readonly
      />,
    )
    expect(screen.getByText('hello world')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '队列' })).toBeNull()
    expect(screen.queryByTitle('立即发送这条')).toBeNull()
    expect(screen.queryByTitle('弹窗编辑这条排队消息')).toBeNull()
    expect(screen.queryByRole('button', { name: '删除这条排队消息' })).toBeNull()
    // 抓手图标在（行首对齐与管理员一致），但它不是可抓的东西
    const row = document.querySelector('[data-queue-idx]')!
    expect(row.querySelector('svg.lucide-grip-vertical')).not.toBeNull()
    expect(row.querySelector('[data-queue-grip]')).toBeNull()
    expect(row.querySelector('[title="拖拽排序"]')).toBeNull()
    // 只读态下指针按下不进入拖拽状态机
    fireEvent.pointerDown(row)
    expect(sendQueuedItem).not.toHaveBeenCalled()
    expect(onToggle).not.toHaveBeenCalled()
  })
})
