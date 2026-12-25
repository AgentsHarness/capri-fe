// @vitest-environment node
import { connectedRuntime } from '../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { registerQueueView } from './chat/queueAccess'
import type { ChatState } from './chat/types'
import type { ContentBlock } from '../api/types'
import { transport } from '../api/client'
import {
  applyQueueChanged,
  imageMarkerLabels,
  isBashBlocks,
  queueRowText,
  queuedImages,
  userRowText,
  DELETED_ROWS_MAX,
  usePromptQueue,
  type QueuedPrompt,
} from './promptQueue'
import { useToastStore } from './toast'

vi.mock('../api/client', () => ({
  transport: {
    prompt: vi.fn(async () => undefined),
    queueRemove: vi.fn(async () => undefined),
    queueReleaseEdit: vi.fn(async () => undefined),
    queueEdit: vi.fn(async () => undefined),
    queueReorder: vi.fn(async () => undefined),
    queueClear: vi.fn(async () => undefined),
    queueHoldEdit: vi.fn(async () => undefined),
    onEvent: vi.fn(() => () => {}),
  },
}))

const row = (id: string, text: string, over: Partial<QueuedPrompt> = {}): QueuedPrompt => ({
  id,
  text,
  blocks: [{ type: 'text', text }],
  ts: 0,
  ...over,
})

beforeEach(() => {
  registerQueueView(() => ({
    ...connectedRuntime('grok', { followUp: true, images: true, steer: true, queueClear: true, queueRemove: true,
      queueEdit: true, queueEditLock: true, queueReorder: true, queueInterject: true }), conn: 'busy', sessionId: usePromptQueue.getState().sessionId ?? 's1',
  } as ChatState))
  usePromptQueue.setState({
    snapshotReady: true, revision: undefined, editLock: undefined,
    queues: {},
    queue: [],
    sending: false,
    deletedRows: new Map(),
    editIndex: null,
    editDraft: '',
    sessionId: undefined,
  })
  vi.clearAllMocks()
})

describe('队列基础操作', () => {
  it('权威队列已确认后，迟到的 HTTP 超时不能把消息降级成待重发', async () => {
    vi.mocked(transport.prompt).mockRejectedValueOnce(new Error('timeout'))
    const blocks: ContentBlock[] = [{ type: 'text', text: 'hi' }]
    usePromptQueue.getState().enqueue({ text: 'hi', blocks }, 's1', { promptId: 'p1' })
    applyQueueChanged({ entries: [{ id: 'p1', text: 'hi', version: 2 }] }, 's1')
    await Promise.resolve()
    expect(usePromptQueue.getState().queue[0]).toMatchObject({
      id: 'p1', optimistic: false, degraded: false, version: 2,
    })
  })

  it('enqueue 插入乐观回显行并 fire-and-forget 发 prompt RPC', () => {
    const blocks: ContentBlock[] = [{ type: 'text', text: 'hi' }]
    usePromptQueue.getState().switchSession('sess-1')
    usePromptQueue.getState().enqueue({ text: 'hi', blocks }, 'sess-1')
    const st = usePromptQueue.getState()
    expect(st.queue).toHaveLength(1)
    expect(st.queue[0]).toMatchObject({ text: 'hi', optimistic: true })
    expect(st.sessionId).toBe('sess-1')
    // prompt RPC 本身就是入队：带上行 id（= promptId）供 agent 侧对齐
    expect(transport.prompt).toHaveBeenCalledWith(blocks, {
      questionTimeoutSecs: 1800,
      sessionId: 'sess-1',
      promptId: st.queue[0]?.id,
    })
  })

  it('enqueue 指定 promptId 时解除同 id 的 drain 登记（重发行不被广播滤掉）', () => {
    usePromptQueue.setState({
      sessionId: 's1',
      deletedRows: new Map([['pid-1', row('pid-1', 'old')]]),
    })
    const blocks: ContentBlock[] = [{ type: 'text', text: 'again' }]
    usePromptQueue.getState().enqueue({ text: 'again', blocks }, 's1', {
      promptId: 'pid-1',
    })

    const st = usePromptQueue.getState()
    expect(st.queue[0]?.id).toBe('pid-1')
    expect(st.deletedRows.has('pid-1')).toBe(false)
    expect(transport.prompt).toHaveBeenCalledWith(blocks, {
      questionTimeoutSecs: 1800,
      sessionId: 's1',
      promptId: 'pid-1',
    })
  })

  it('removeAt 等待快照确认删除', () => {
    usePromptQueue.setState({ queue: [row('p1', 'a'), row('p2', 'b')], sessionId: 's' })
    usePromptQueue.getState().removeAt('p1')
    const st = usePromptQueue.getState()
    expect(st.queue.map((q) => q.id)).toEqual(['p1', 'p2'])
    applyQueueChanged({ entries: [row('p2', 'b')] }, 's')
    expect(usePromptQueue.getState().queue.map(q => q.id)).toEqual(['p2'])
    expect(transport.queueRemove).toHaveBeenCalledWith({ id: 'p1' }, 's')
  })

  it('removeAt 携带行版本（agent 侧 remove 按 (id, version) 精确匹配）', () => {
    usePromptQueue.setState({
      queue: [row('p1', 'a', { version: 2 }), row('p2', 'b')],
      sessionId: 's',
    })
    // 编辑过的行（agent 侧 version ≥ 1）不带 expectedVersion 会被 no-op。
    usePromptQueue.getState().removeAt('p1')
    expect(transport.queueRemove).toHaveBeenCalledWith(
      { id: 'p1', expectedVersion: 2 },
      's',
    )
    // 无版本的 FE-owned 行省略键（agent 默认 0 同义）。
    usePromptQueue.getState().removeAt('p2')
    expect(transport.queueRemove).toHaveBeenLastCalledWith({ id: 'p2' }, 's')
  })

  it('clear 等待所有者确认并保留会话标签', () => {
    usePromptQueue.setState({ queue: [row('p1', 'a'), row('p2', 'b')], sessionId: 's' })
    usePromptQueue.getState().clear()
    const st = usePromptQueue.getState()
    expect(st.queue).toHaveLength(2)
    applyQueueChanged({ entries: [] }, 's')
    expect(usePromptQueue.getState().queue).toEqual([])
    expect(st.sessionId).toBe('s')
    expect(transport.queueClear).toHaveBeenCalledWith('s')
  })

  it('requeueFront 放回队首并解除 drain（发送被拒回滚）', () => {
    usePromptQueue.setState({
      queue: [row('a', '1')],
      sessionId: 's1',
    })
    usePromptQueue.getState().requeueFront('s1', row('r', 'again'))
    const st = usePromptQueue.getState()
    expect(st.queue.map((q) => q.id)).toEqual(['r', 'a'])
  })
})

describe('行编辑（TUI queue_edit 对齐）', () => {
  it('startEdit 锁行、saveEdit 保存文本与首块并通知 host', async () => {
    usePromptQueue.setState({ queue: [row('p1', 'old')], sessionId: 's' })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    expect(usePromptQueue.getState().editIndex).toBe(0)
    expect(usePromptQueue.getState().editDraft).toBe('old')
    expect(transport.queueHoldEdit).toHaveBeenCalledWith({ id: 'p1' }, 's')
    q.setEditDraft('new')
    q.saveEdit()
    const st = usePromptQueue.getState()
    expect(st.editIndex).toBeNull()
    expect(st.queue[0]).toMatchObject({ text: 'old' })
    await vi.waitFor(() => expect(transport.queueEdit).toHaveBeenCalledTimes(1))
    applyQueueChanged({ entries: [row('p1', 'new')] }, 's')
    expect(usePromptQueue.getState().queue[0]?.blocks[0]).toEqual({ type: 'text', text: 'new' })
    expect(transport.queueEdit).toHaveBeenCalledWith({ id: 'p1', newText: 'new' }, 's')
    await vi.waitFor(() => expect(transport.queueReleaseEdit).toHaveBeenCalledWith({ id: 'p1' }, 's'))
  })

  it('saveEdit 空白草稿不得清空行（保留原文）', () => {
    usePromptQueue.setState({ queue: [row('p1', 'keep')], sessionId: 's' })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    q.setEditDraft('   ')
    q.saveEdit()
    expect(usePromptQueue.getState().queue[0]?.text).toBe('keep')
  })

  it('degraded 行编辑正文 → 换新 id（旧 key 可能已被 host 以旧 body 缓存）', () => {
    usePromptQueue.setState({
      queue: [row('old-id', 'old text', { degraded: true, errorText: 'net' })],
      sessionId: 's1',
    })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    q.setEditDraft('new text')
    q.saveEdit()

    const st = usePromptQueue.getState()
    const edited = st.queue[0]
    expect(edited?.id).not.toBe('old-id')
    expect(edited).toMatchObject({ text: 'new text', degraded: true, errorText: 'net' })
    expect(edited?.blocks[0]).toEqual({ type: 'text', text: 'new text' })

    expect(transport.queueEdit).not.toHaveBeenCalled()
    expect(transport.queueHoldEdit).not.toHaveBeenCalled()
  })

  it('degraded 行只改附图也换新 id', () => {
    const img = { type: 'image', data: 'AAAA', mimeType: 'image/png' } as ContentBlock
    usePromptQueue.setState({
      queue: [
        row('old-id', 'pic', {
          degraded: true,
          blocks: [{ type: 'text', text: 'pic' }, img],
        }),
      ],
      sessionId: 's1',
    })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    q.setEditImages([])
    q.saveEdit()

    const edited = usePromptQueue.getState().queue[0]
    expect(edited?.id).not.toBe('old-id')
    expect(edited?.blocks).toEqual([{ type: 'text', text: 'pic' }])
  })

  it('degraded 行内容没变则不换 id', () => {
    usePromptQueue.setState({
      queue: [row('same-id', 'keep', { degraded: true })],
      sessionId: 's1',
    })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    q.saveEdit()

    expect(usePromptQueue.getState().queue[0]?.id).toBe('same-id')
    expect(transport.queueEdit).not.toHaveBeenCalled()
  })

  it('换 id 时清掉旧 id 的删除登记（行还在，不该被当成已删）', () => {
    const old = row('old-id', 'old', { degraded: true })
    usePromptQueue.setState({
      queue: [row('old-id', 'old', { degraded: true })],
      sessionId: 's1',
      deletedRows: new Map([['old-id', old]]),
    })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    q.setEditDraft('new')
    q.saveEdit()

    expect(usePromptQueue.getState().deletedRows.has('old-id')).toBe(false)
  })

  it('cancelEdit 丢弃草稿并释放编辑锁', async () => {
    usePromptQueue.setState({ queue: [row('p1', 'a')], sessionId: 's' })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    q.cancelEdit()
    const st = usePromptQueue.getState()
    expect(st.editIndex).toBeNull()
    expect(st.editDraft).toBe('')
    await vi.waitFor(() => expect(transport.queueReleaseEdit).toHaveBeenCalledWith({ id: 'p1' }, 's'))
  })

  it('删除正在编辑的行会释放编辑锁', async () => {
    usePromptQueue.setState({ queue: [row('p1', 'a'), row('p2', 'b')], sessionId: 's' })
    const q = usePromptQueue.getState()
    q.startEdit(0)
    q.removeAt('p1')
    expect(usePromptQueue.getState().editIndex).toBeNull()
    await vi.waitFor(() => expect(transport.queueReleaseEdit).toHaveBeenCalledWith({ id: 'p1' }, 's'))
    expect(transport.queueRemove).toHaveBeenCalledWith({ id: 'p1' }, 's')
  })
})

describe('moveUp / moveDown', () => {
  it('重排相邻行并同步 host；头/尾越界 no-op', () => {
    usePromptQueue.setState({
      queue: [row('a', '1'), row('b', '2'), row('c', '3')],
      sessionId: 's',
    })
    const q = usePromptQueue.getState()
    q.moveUp(0) // 头部越界
    q.moveDown(2) // 尾部越界
    expect(usePromptQueue.getState().queue.map((x) => x.id)).toEqual(['a', 'b', 'c'])
    q.moveUp(2)
    expect(transport.queueReorder).toHaveBeenCalledWith({ ids: ['a', 'c', 'b'] }, 's')
    applyQueueChanged({ entries: [row('a', '1'), row('c', '3'), row('b', '2')] }, 's')
    expect(usePromptQueue.getState().queue.map((x) => x.id)).toEqual(['a', 'c', 'b'])
    q.moveDown(0)
    applyQueueChanged({ entries: [row('c', '3'), row('a', '1'), row('b', '2')] }, 's')
    expect(usePromptQueue.getState().queue.map((x) => x.id)).toEqual(['c', 'a', 'b'])
    expect(transport.queueReorder).toHaveBeenCalledWith({ ids: ['c', 'a', 'b'] }, 's')
  })

  it('moveTo 跨行拖到目标下标，并修正编辑中的行', () => {
    usePromptQueue.setState({
      queue: [row('a', '1'), row('b', '2'), row('c', '3')],
      sessionId: 's',
      editIndex: 2,
    })
    usePromptQueue.getState().moveTo(2, 0)
    applyQueueChanged({ entries: [row('c', '3'), row('a', '1'), row('b', '2')] }, 's')
    const st = usePromptQueue.getState()
    expect(st.queue.map((x) => x.id)).toEqual(['c', 'a', 'b'])
    expect(st.editIndex).toBe(0)
    expect(transport.queueReorder).toHaveBeenCalledWith({ ids: ['c', 'a', 'b'] }, 's')
  })
})

describe('switchSession（per-session stash）', () => {
  it('暂存当前会话队列、恢复目标会话队列；重复切换幂等', () => {
    usePromptQueue.setState({ queue: [row('a', '1')], sessionId: 's1' })
    usePromptQueue.getState().switchSession('s2')
    let st = usePromptQueue.getState()
    expect(st.sessionId).toBe('s2')
    expect(st.queue).toEqual([]) // s2 无历史队列
    expect(st.queues['s1']?.map((q) => q.id)).toEqual(['a'])
    usePromptQueue.getState().switchSession('s1')
    st = usePromptQueue.getState()
    expect(st.queue.map((q) => q.id)).toEqual(['a'])
    usePromptQueue.getState().switchSession('s1') // 幂等
    expect(usePromptQueue.getState().queue.map((q) => q.id)).toEqual(['a'])
  })

  it('切换会话清空编辑态', () => {
    usePromptQueue.setState({
      queue: [row('a', '1')],
      sessionId: 's1',
      editIndex: 0,
      editDraft: 'x',
    })
    usePromptQueue.getState().switchSession('s2')
    const st = usePromptQueue.getState()
    expect(st.editIndex).toBeNull()
    expect(st.editDraft).toBe('')
  })
})

describe('applyQueueChanged（权威快照广播）', () => {
  it('形状不符返回 null 且不动镜像', () => {
    usePromptQueue.setState({ queue: [row('a', '1')] })
    expect(applyQueueChanged({ foo: 1 })).toBeNull()
    expect(usePromptQueue.getState().queue).toHaveLength(1)
  })

  it('权威快照整体替换镜像：乐观行确认（去 optimistic、补 version）', () => {
    usePromptQueue.setState({
      queue: [row('p1', 'hello', { optimistic: true })],
      sessionId: 's1',
    })
    expect(applyQueueChanged({ entries: [{ id: 'p1', text: 'hello', version: 3 }] }, 's1')).toBeNull()
    const q = usePromptQueue.getState().queue
    expect(q).toHaveLength(1)
    expect(q[0]).toMatchObject({ id: 'p1', optimistic: false, version: 3 })
  })

  it('已 drain 的行不被 stale 广播复活', () => {
    usePromptQueue.setState({ queue: [], sessionId: 's1' })
    applyQueueChanged({ entries: [], queueRevision: 3 }, 's1')
    applyQueueChanged({ entries: [{ id: 'p1', text: 'zombie' }], queueRevision: 2 }, 's1')
    expect(usePromptQueue.getState().queue).toEqual([])
  })

  it('running_prompt_id 命中本地行 → 返回收养并从镜像移除', () => {
    usePromptQueue.setState({
      queue: [row('p1', 'run me', { optimistic: true })],
      sessionId: 's1',
    })
    const adoption = applyQueueChanged({ runningPromptId: 'p1' }, 's1')
    expect(adoption).toMatchObject({ id: 'p1', text: 'run me', fromOptimistic: true })
    expect(usePromptQueue.getState().queue).toEqual([])
  })

  it('同文不同 id 不得认领乐观行', () => {
    usePromptQueue.setState({
      queue: [row('local-1', 'same text', { optimistic: true })],
      sessionId: 's1',
    })
    applyQueueChanged({ entries: [{ id: 'server-9', text: 'same text', version: 1 }] }, 's1')
    const q = usePromptQueue.getState().queue
    expect(q).toHaveLength(2)
    expect(q[1]).toMatchObject({ id: 'local-1', optimistic: true })
    expect(q[0]).toMatchObject({ id: 'server-9', optimistic: false, version: 1 })
  })

  it('RPC 失败的降级行不在快照里时保留显示（FE-owned，手动重发）', () => {
    usePromptQueue.setState({
      queue: [row('d1', 'failed send', { degraded: true, errorText: 'net' })],
      sessionId: 's1',
    })
    applyQueueChanged({ entries: [{ id: 'other', text: 'server row' }] }, 's1')
    const ids = usePromptQueue.getState().queue.map((q) => q.id)
    expect(ids).toContain('d1')
    expect(ids).toContain('other')
  })

  it('权威正文覆盖本地 text 块时保住块 _meta（direct-bash 出队不掉标）', () => {
    usePromptQueue.setState({
      queue: [
        row('p1', 'ls -la', {
          optimistic: true,
          blocks: [{ type: 'text', text: 'ls -la', _meta: { bash_command: 'ls -la' } }],
        }),
      ],
      sessionId: 's1',
    })
    applyQueueChanged({ entries: [{ id: 'p1', text: 'ls -la', version: 2 }] }, 's1')
    const q = usePromptQueue.getState().queue
    expect(q[0]?.blocks[0]).toMatchObject({ type: 'text', text: 'ls -la', _meta: { bash_command: 'ls -la' } })
    expect(isBashBlocks(q[0]?.blocks)).toBe(true)
  })

  it('非 bash 行不会被误标，收养行按 blocks 认定', () => {
    expect(isBashBlocks([{ type: 'text', text: '普通提问' }])).toBe(false)
    expect(isBashBlocks([{ type: 'text', text: '', _meta: { bash_command: 'x' } }])).toBe(true)
    expect(isBashBlocks([{ type: 'text', text: 'y', _meta: { bash_command: '' } }])).toBe(false)
    expect(isBashBlocks(undefined)).toBe(false)
  })

  it('非活跃会话的广播走 stash：更新目标会话镜像、不动活跃队列、不返回收养', () => {
    usePromptQueue.setState({ queue: [row('a', 'active row')], sessionId: 's1' })
    const adoption = applyQueueChanged(
      { entries: [{ id: 'x1', text: 'other session' }] },
      's2',
    )
    expect(adoption).toBeNull()
    const st = usePromptQueue.getState()
    expect(st.queue.map((q) => q.id)).toEqual(['a'])
    expect(st.queues['s2']?.map((q) => q.id)).toEqual(['x1'])
  })
})

describe('纯图片队列行（agent 侧权威正文为空）', () => {
  const imgBlocks: ContentBlock[] = [
    { type: 'text', text: '' },
    { type: 'image', data: 'AAAA', mimeType: 'image/png' },
    { type: 'image', data: 'BBBB', mimeType: 'image/jpeg' },
  ]
  const imgRow = (id: string, over: Partial<QueuedPrompt> = {}): QueuedPrompt => ({
    id,
    text: '',
    blocks: imgBlocks,
    ts: 0,
    ...over,
  })

  it('标记：单张 [image]，多张按序号区分；正文非空时标记附在后面', () => {
    expect(imageMarkerLabels([{ type: 'text', text: 'hi' }])).toEqual([])
    expect(imageMarkerLabels([{ type: 'image', data: 'A', mimeType: 'image/png' }])).toEqual([
      '[image]',
    ])
    expect(imageMarkerLabels(imgBlocks)).toEqual(['[image 1]', '[image 2]'])
    expect(queueRowText(imgRow('p1'))).toBe('[image 1] [image 2]')
    expect(queueRowText({ text: '看图', blocks: imgBlocks })).toBe('看图 [image 1] [image 2]')
    // 用户行只在正文为空时用标记兜底（附图本身另有缩略图渲染）。
    expect(userRowText('', imgBlocks)).toBe('[image 1] [image 2]')
    expect(userRowText('正文', imgBlocks)).toBe('正文')
    expect(userRowText('')).toBe('')
  })

  it('queuedImages 按 blocks 顺序给出 data URI', () => {
    expect(queuedImages(imgBlocks)).toEqual([
      { data: 'data:image/png;base64,AAAA', mimeType: 'image/png' },
      { data: 'data:image/jpeg;base64,BBBB', mimeType: 'image/jpeg' },
    ])
    expect(queuedImages([{ type: 'text', text: 'hi' }])).toEqual([])
  })

  it('空正文的权威条目按 id 认回本地行：确认乐观回显且保留图片 blocks', () => {
    usePromptQueue.setState({
      queue: [imgRow('p1', { optimistic: true })],
      sessionId: 's1',
    })
    applyQueueChanged({ entries: [{ id: 'p1', text: '', version: 3 }] }, 's1')
    const q = usePromptQueue.getState().queue
    expect(q).toHaveLength(1)
    expect(q[0]).toMatchObject({ id: 'p1', optimistic: false, degraded: false, version: 3 })
    // blocks[0] 仍是空的 text block，真图原样保留（编辑/重发都靠它）。
    expect(q[0]?.blocks).toEqual(imgBlocks)
  })

  it('空正文且不认得的条目跳过；同批带正文的行照常应用', () => {
    usePromptQueue.setState({ queue: [row('keep', 'keep me')], sessionId: 's1' })
    applyQueueChanged(
      { entries: [{ id: 'ghost', text: '' }, { id: 'keep', text: 'keep me', version: 1 }] },
      's1',
    )
    const q = usePromptQueue.getState().queue
    expect(q.map((x) => x.id)).toEqual(['keep'])
    expect(q[0]).toMatchObject({ version: 1 })
  })

  it('收养纯图片行：adoption 带图片 blocks（用户行据此标记渲染）', () => {
    usePromptQueue.setState({
      queue: [imgRow('p1', { optimistic: true })],
      sessionId: 's1',
    })
    const adoption = applyQueueChanged(
      { entries: [], runningPromptId: 'p1', runningText: '' },
      's1',
    )
    expect(adoption).toMatchObject({ id: 'p1', text: '', fromOptimistic: true })
    expect(adoption?.blocks.filter((b) => b.type === 'image')).toHaveLength(2)
    expect(usePromptQueue.getState().queue).toEqual([])
  })
})

describe('删除晚于出队的竞态（remove/clear 没赶上 agent pop 队首）', () => {
  beforeEach(() => useToastStore.setState({ toasts: [] }))
  const toastTexts = () => useToastStore.getState().toasts.map((t) => t.text)

  it('removeAt 登记被删行正文（竞态识别的依据）', () => {
    usePromptQueue.setState({ queue: [row('p1', 'a', { version: 1 })], sessionId: 's' })
    usePromptQueue.getState().removeAt('p1')
    expect(usePromptQueue.getState().deletedRows.get('p1')).toMatchObject({
      id: 'p1',
      text: 'a',
    })
  })

  it('已删行被收养开跑：仍出用户行 + 提示删除未生效，且只提示一次', () => {
    usePromptQueue.setState({ queue: [row('p1', '排队消息二')], sessionId: 's1' })
    usePromptQueue.getState().removeAt('p1')
    const adoption = applyQueueChanged({ runningPromptId: 'p1', entries: [] }, 's1')
    expect(adoption).toMatchObject({ id: 'p1', text: '排队消息二' })
    expect(usePromptQueue.getState().queue).toEqual([])
    expect(toastTexts()).toHaveLength(1)
    expect(toastTexts()[0]).toContain('删除未生效')
    expect(toastTexts()[0]).toContain('排队消息二')
    // 同一回合的后续广播（含带 entries 的快照）不得重复提示
    applyQueueChanged({ runningPromptId: 'p1' }, 's1')
    applyQueueChanged({ runningPromptId: 'p1', entries: [] }, 's1')
    expect(toastTexts()).toHaveLength(1)
  })

  it('清空后队首照旧开跑：同样收养 + 提示', () => {
    usePromptQueue.setState({
      queue: [row('p1', 'one'), row('p2', 'two')],
      sessionId: 's1',
    })
    usePromptQueue.getState().clear()
    const adoption = applyQueueChanged({ runningPromptId: 'p1' }, 's1')
    expect(adoption?.id).toBe('p1')
    expect(toastTexts()[0]).toContain('删除未生效')
  })

  it('普通收养（未删除过）不出提示', () => {
    usePromptQueue.setState({ queue: [row('p1', 'run me')], sessionId: 's1' })
    const adoption = applyQueueChanged({ runningPromptId: 'p1' }, 's1')
    expect(adoption?.text).toBe('run me')
    expect(toastTexts()).toEqual([])
  })

  it('无删除登记的 drain（旧 host 已跑完的 settlePromptRow）不得被复活收养', () => {
    usePromptQueue.setState({
      queue: [],
      sessionId: 's1',
    })
    expect(applyQueueChanged({ runningPromptId: 'p1' }, 's1')).toBeNull()
    expect(toastTexts()).toEqual([])
  })

  it('非活跃会话的竞态广播：不收养、不提示（切回由历史回放渲染）', () => {
    usePromptQueue.setState({ queue: [row('p1', 'a')], sessionId: 's1' })
    usePromptQueue.getState().removeAt('p1')
    usePromptQueue.getState().switchSession('s2')
    expect(applyQueueChanged({ runningPromptId: 'p1' }, 's1')).toBeNull()
    expect(toastTexts()).toEqual([])
  })

  it('requeueFront 放回镜像即撤销登记，之后开跑不误报', () => {
    usePromptQueue.setState({ queue: [row('p1', 'a')], sessionId: 's1' })
    usePromptQueue.getState().removeAt('p1')
    usePromptQueue.setState({ queue: [] })
    usePromptQueue.getState().requeueFront('s1', row('p1', 'a'))
    expect(usePromptQueue.getState().deletedRows.has('p1')).toBe(false)
    const adoption = applyQueueChanged({ runningPromptId: 'p1' }, 's1')
    expect(adoption?.id).toBe('p1')
    expect(toastTexts()).toEqual([])
  })

  it('删除登记有界（最旧的先淘汰）', () => {
    const many = Array.from({ length: DELETED_ROWS_MAX + 5 }, (_, i) =>
      row(`p${i}`, `m${i}`),
    )
    usePromptQueue.setState({ queue: many, sessionId: 's1' })
    usePromptQueue.getState().clear()
    const st = usePromptQueue.getState()
    expect(st.deletedRows.size).toBe(DELETED_ROWS_MAX)
    expect(st.deletedRows.has('p0')).toBe(false)
    expect(st.deletedRows.has(`p${many.length - 1}`)).toBe(true)
  })
})

describe('Host 托管队列', () => {
  const sid = `pi_${'1'.repeat(32)}`
  const state = () => usePromptQueue.getState()
  const first = { id: 'a', text: 'same', behavior: 'followUp', version: 1, imageCount: 1 }
  const second = { ...first, id: 'b' }
  const image = { type: 'image', data: 'AAA', mimeType: 'image/png' }
  const snapshot = (entries: unknown[], runningPromptId = 'running') =>
    applyQueueChanged({ hostQueue: true, runningPromptId, runningText: 'same', entries }, sid)

  beforeEach(() => {
    useToastStore.setState({ toasts: [] })
    registerQueueView(() => ({
      sessionId: sid, conn: 'busy', hostId: 'test', runtimeHost: 'test',
      runtimes: [{ id: 'pi', name: 'test', available: true, capabilities: { images: true, queueEdit: true, queueClear: true, queueRemove: true, queueReorder: true, hostQueue: true, followUp: true, steer: true } }],
    } as unknown as ChatState))
    state().switchSession(sid)
  })

  it('降级行本端删除后主机仍可证实已受理，出队采用主机最新正文', () => {
    usePromptQueue.setState({ queue: [row('a', 'same', { behavior: 'followUp', degraded: true })] })
    state().removeAt('a')
    snapshot([first])
    expect(state().queue[0].id).toBe('a')
    const adoption = applyQueueChanged({ hostQueue: true, runningPromptId: 'a', runningText: 'changed', entries: [] }, sid)
    expect(adoption?.text).toBe('changed')
    expect(adoption?.blocks[0]).toEqual({ type: 'text', text: 'changed' })
  })

  it('同文异图只按 promptId 认领，远端纯图行不借用本端图片', () => {
    state().enqueue({ text: 'same', blocks: [{ type: 'text', text: 'same' }, image] }, sid, { promptId: 'a' })
    expect(snapshot([second, { ...second, id: 'remote', text: '' }])).toBeNull()
    const [b, remote, a] = state().queue
    expect(queuedImages(b.blocks)).toEqual([])
    expect(queueRowText(remote)).toBe('[image]')
    expect(remote.blocks.some((b) => b.type === 'image')).toBe(false)
    expect(queuedImages(a.blocks)[0]?.data).toBe('data:image/png;base64,AAA')
    expect(a.optimistic).toBe(true)
    snapshot([first, second])
    expect(state().queue.map((q) => q.id)).toEqual(['a', 'b'])
    const adopted = snapshot([second], 'a')
    expect(adopted?.blocks[1]).toEqual(image)
    expect(queuedImages(state().queue[0].blocks)).toEqual([])
  })

  it('只请求编辑正文，快照确认前不替换旧值、不删旧行重发、不申请 Grok 编辑锁', () => {
    usePromptQueue.setState({ queue: [row('a', 'same', { blocks: [image] })] })
    snapshot([first])
    state().startEdit(0)
    state().setEditDraft('changed')
    state().setEditImages([])
    state().saveEdit()
    expect(transport.queueEdit).toHaveBeenCalledWith({ id: 'a', newText: 'changed', expectedVersion: 1 }, sid)
    expect(transport.queueHoldEdit).not.toHaveBeenCalled()
    expect(transport.queueReleaseEdit).not.toHaveBeenCalled()
    expect(transport.queueRemove).not.toHaveBeenCalled()
    expect(transport.prompt).not.toHaveBeenCalled()
    expect(state().queue[0].text).toBe('same')
    snapshot([{ ...first, text: 'changed', version: 2 }])
    expect(state().queue[0].blocks).toEqual([{ type: 'text', text: 'changed' }, image])
  })

  it('重排、删除和清空均等主机确认，失败时不吞行，出队仍可收养', async () => {
    snapshot([first, second])
    state().moveUp(1)
    expect(transport.queueReorder).toHaveBeenCalledWith({ ids: ['b', 'a'] }, sid)
    expect(state().queue.map((q) => q.id)).toEqual(['a', 'b'])
    snapshot([second, first])
    state().removeAt('b')
    expect(transport.queueRemove).toHaveBeenCalledWith({ id: 'b', expectedVersion: 1 }, sid)
    expect(state().queue.map((q) => q.id)).toEqual(['b', 'a'])
    snapshot([second, first])
    vi.mocked(transport.queueClear).mockRejectedValueOnce(new Error('offline'))
    state().clear()
    await Promise.resolve()
    expect(useToastStore.getState().toasts.at(-1)?.text).toContain('offline')
    expect(state().queue).toHaveLength(2)
    expect(snapshot([first], 'b')?.id).toBe('b')
    state().clear()
    expect(transport.queueClear).toHaveBeenCalledWith(sid)
    expect(state().queue).toHaveLength(1)
    snapshot([])
    expect(state().queue).toEqual([])
  })

  it('Pi 已接收的批量跟进只能整批清空，仍在 Host 的跟进可以单独编辑', () => {
    snapshot([{ ...first, submitted: true, editable: false }, second])
    state().removeAt('a')
    state().moveDown(0)
    state().startEdit(0)
    expect(state().editIndex).toBeNull()
    expect(transport.queueRemove).not.toHaveBeenCalled()
    expect(transport.queueReorder).not.toHaveBeenCalled()
    state().startEdit(1)
    expect(state().editIndex).toBe(1)
    state().cancelEdit()
    state().clear()
    expect(transport.queueClear).toHaveBeenCalledTimes(1)
  })

  it('原生引导与在途行不可编辑、删除或拖动，晚到快照使过期草稿失效', () => {
    state().enqueue({ text: 'same', blocks: [image] }, sid, { promptId: 'a', steer: true })
    state().clear()
    state().startEdit(0)
    state().removeAt('a')
    expect(transport.queueClear).not.toHaveBeenCalled()
    expect(state().editIndex).toBeNull()
    snapshot([first, second])
    state().startEdit(0)
    state().setEditDraft('stale')
    snapshot([{ ...first, behavior: 'steer' }, second])
    expect(state().editIndex).toBeNull()
    state().saveEdit()
    state().startEdit(0)
    state().removeAt('a')
    state().moveUp(1)
    expect(transport.queueReorder).not.toHaveBeenCalled()
    expect(transport.queueRemove).not.toHaveBeenCalled()
    expect(transport.queueEdit).not.toHaveBeenCalled()
    expect(state().queue.map((q) => q.id)).toEqual(['a', 'b'])
  })

  it('后台会话写入空列表时删除 stash，超出上限时裁剪最旧会话', () => {
    usePromptQueue.setState({ sessionId: 'active', queues: {} })
    for (let i = 0; i < 55; i++) {
      applyQueueChanged(
        { entries: [{ id: `id-${i}`, text: `msg-${i}`, version: 1 }] },
        `bg-${i}`,
      )
    }
    expect(Object.keys(state().queues).length).toBe(50)
    expect(Object.hasOwn(state().queues, 'bg-0')).toBe(false)
    expect(Object.hasOwn(state().queues, 'bg-54')).toBe(true)

    applyQueueChanged({ entries: [] }, 'bg-54')
    expect(Object.hasOwn(state().queues, 'bg-54')).toBe(false)
  })
})
