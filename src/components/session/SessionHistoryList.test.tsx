import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import { useChatStore } from '../../store/chat'
import { usePins } from '../../store/historyPins'
import { useHistoryView } from '../../store/historyView'
import { useHistoryOrder } from '../../store/historyOrder'
import { SessionHistoryList } from './SessionHistoryList'

/**
 * 会话行的呈现规则：
 * - 只有「当前」选中行有底色（bg-gn-bg-highlight）；非空闲会话靠行内
 *   字样/图标区分（处理中 = 自转的加载图标 / 待处理 = 蓝色实心菱形 /
 *   后台任务 = bg 徽标 / 完成待查看 = ✓）。
 * - 空闲行不画空心菱形；置顶 / 待办徽标占掉空出来的行首一格，
 *   状态图标要占那一格时徽标退回标题前。
 * - 标记视角的分组标题不带图标。
 */

// 时间戳必须落在「6 小时内活跃」窗口里，否则 workspace 组默认收起、行不渲染
const T_OLD = new Date(Date.now() - 60_000).toISOString()
const T_NEW = new Date(Date.now() - 1_000).toISOString()

function seed() {
  usePins.setState({
    pinnedSessions: new Set(['pinned-idle', 'pinned-run']),
    todos: {},
    fePrefs: {
      liteReplay: false,
      autoTodoNewSession: false,
      workspaceFullPath: false,
      entryFadeIn: true,
      streamTextSmooth: true,
      uiMotion: true,
      thoughtLines: 4,
      groupHoldMs: 1000,
    },
  })
  useChatStore.setState({
    sessionId: undefined,
    cwd: '/x',
    historyLoading: false,
    workspaceLoading: false,
    completedNotices: {},
    continueSession: vi.fn(),
    renameSession: vi.fn(),
    deleteSession: vi.fn(),
    newSession: vi.fn(),
    workspaceLoadMore: vi.fn(),
    switchWorkspaceListMode: vi.fn(),
    workspaces: [
      {
        cwd: '/x',
        label: '/x',
        sessions: [
          { sessionId: 'idle', cwd: '/x', title: '空闲会话', updatedAt: T_OLD },
          { sessionId: 'run', cwd: '/x', title: '处理中会话', updatedAt: T_NEW },
          { sessionId: 'ask', cwd: '/x', title: '待处理会话', updatedAt: T_NEW },
          { sessionId: 'pinned-idle', cwd: '/x', title: '置顶空闲会话', updatedAt: T_OLD },
          { sessionId: 'pinned-run', cwd: '/x', title: '置顶处理中会话', updatedAt: T_OLD },
        ],
      },
    ],
    sessions: [
      { sessionId: 'idle', cwd: '/x', status: { state: 'idle' } },
      { sessionId: 'run', cwd: '/x', status: { state: 'active', busy: true } },
      { sessionId: 'ask', cwd: '/x', status: { state: 'awaiting', busy: true, awaitingInput: true } },
      { sessionId: 'pinned-idle', cwd: '/x', status: { state: 'idle' } },
      { sessionId: 'pinned-run', cwd: '/x', status: { state: 'active', busy: true } },
    ],
  } as never)
}

function row(title: string): HTMLElement {
  const el = screen.getByText(title).closest('div[role="button"]')
  if (!el) throw new Error(`row not found: ${title}`)
  return el as HTMLElement
}

/** 行上的实际 class 集合（避免把 hover: 变体误当成底色）。 */
function rowClasses(title: string): string[] {
  return row(title).className.split(/\s+/)
}

function leading(rowEl: HTMLElement): Element | null {
  return rowEl.firstElementChild
}

beforeEach(() => {
  localStorage.clear()
  useHistoryView.setState({ mode: 'workspace' })
  seed()
})

afterEach(() => {
  cleanup()
})

describe('行底色只留给「当前」', () => {
  it('非空闲行不铺底色，选中行才铺', () => {
    render(<SessionHistoryList />)
    for (const title of ['处理中会话', '待处理会话', '空闲会话']) {
      expect(rowClasses(title)).not.toContain('bg-gn-bg-highlight')
    }
    cleanup()
    useChatStore.setState({ sessionId: 'run' } as never)
    render(<SessionHistoryList />)
    expect(rowClasses('处理中会话')).toContain('bg-gn-bg-highlight')
  })
})

describe('行首状态列', () => {
  it('空闲行不画菱形，置顶徽标占掉这一格', () => {
    render(<SessionHistoryList />)
    const plain = row('空闲会话')
    expect(leading(plain)?.querySelector('svg')).toBeNull()
    expect(leading(plain)?.textContent).toBe('')

    const pinned = row('置顶空闲会话')
    expect(leading(pinned)?.querySelector('[aria-label="已置顶"]')).not.toBeNull()
  })

  it('状态占了行首时，置顶徽标退回标题前', () => {
    render(<SessionHistoryList />)
    const r = row('置顶处理中会话')
    const loader = leading(r)?.querySelector('svg')
    expect(loader).not.toBeNull()
    expect(loader?.classList.contains('animate-spin')).toBe(true)
    expect(leading(r)?.querySelector('[aria-label="已置顶"]')).toBeNull()
    expect(r.querySelectorAll('[aria-label="已置顶"]')).toHaveLength(1)
  })

  it('待处理行行首是实心菱形', () => {
    render(<SessionHistoryList />)
    expect(leading(row('待处理会话'))?.querySelector('svg')).not.toBeNull()
  })

  it('完成待查看行行首是对勾图标', () => {
    useChatStore.setState({ completedNotices: { idle: Date.now() } } as never)
    render(<SessionHistoryList />)
    const completedRow = row('空闲会话')
    const badge = leading(completedRow)
    expect(badge?.getAttribute('aria-label')).toBe('已完成待查看')
    expect(badge?.querySelector('svg')).not.toBeNull()
  })

  it('当前正在看的会话即使有完成记录也不画对勾', () => {
    useChatStore.setState({
      sessionId: 'idle',
      completedNotices: { idle: Date.now() },
    } as never)
    render(<SessionHistoryList />)
    expect(row('空闲会话').querySelector('[aria-label="已完成待查看"]')).toBeNull()
  })
})

describe('live 行字段覆盖 workspace 摘要', () => {
  it('sessions 行的标题与副行摘要覆盖 workspace 列表的持久化摘要', () => {
    useChatStore.setState({
      sessions: [
        {
          sessionId: 'idle',
          cwd: '/x',
          title: 'live 标题',
          lastTurnSummary: 'live 副行',
          status: { state: 'idle' },
        },
      ],
    } as never)
    render(<SessionHistoryList />)
    expect(screen.getByText('live 标题')).toBeInTheDocument()
    expect(screen.queryByText('空闲会话')).toBeNull()
    expect(screen.getByText('live 副行')).toBeInTheDocument()
  })

  it('live 标题 / 摘要为空白时回退 workspace 的摘要', () => {
    useChatStore.setState({
      workspaces: [
        {
          cwd: '/x',
          label: '/x',
          sessions: [
            {
              sessionId: 'idle',
              cwd: '/x',
              title: 'workspace 标题',
              lastTurnSummary: 'workspace 副行',
              updatedAt: T_NEW,
            },
          ],
        },
      ],
      sessions: [{ sessionId: 'idle', cwd: '/x', title: '   ', lastTurnSummary: '  ' }],
    } as never)
    render(<SessionHistoryList />)
    expect(screen.getByText('workspace 标题')).toBeInTheDocument()
    expect(screen.getByText('workspace 副行')).toBeInTheDocument()
  })
})

describe('标记视角', () => {
  it('不铺底色，分组标题不带图标', () => {
    useHistoryView.setState({ mode: 'marked' })
    render(<SessionHistoryList />)
    expect(rowClasses('处理中会话')).not.toContain('bg-gn-bg-highlight')
    for (const label of ['思考中', '置顶']) {
      // 组名被包在 truncate 用的内层 span 里，图标（若有）会是它的兄弟节点
      const labelBox = screen.getByText(label).parentElement
      expect(labelBox?.querySelector('svg')).toBeNull()
    }
  })

  it('行首规则同样生效（空闲的置顶行把徽标提到行首）', () => {
    useHistoryView.setState({ mode: 'marked' })
    render(<SessionHistoryList />)
    const section = row('置顶空闲会话')
    expect(leading(section)?.querySelector('[aria-label="已置顶"]')).not.toBeNull()
  })
})

describe('目录分组名显示偏好', () => {
  const cwd = 'C:\\Users\\benin\\ccwork\\acp-host'

  function seedWindowsPath() {
    useChatStore.setState({
      cwd,
      workspaces: [
        {
          cwd,
          label: cwd,
          sessions: [
            { sessionId: 'win', cwd, title: 'Windows 会话', updatedAt: T_NEW },
          ],
        },
      ],
      sessions: [{ sessionId: 'win', cwd, status: { state: 'idle' } }],
    } as never)
  }

  it('默认显示短名，Windows 反斜杠路径取最后两段', () => {
    seedWindowsPath()
    render(<SessionHistoryList />)
    expect(screen.getByText('ccwork-acp-host')).toBeInTheDocument()
  })

  it('workspaceFullPath 开启后显示完整路径', () => {
    seedWindowsPath()
    usePins.setState((s) => ({
      fePrefs: { ...s.fePrefs, workspaceFullPath: true },
    }))
    render(<SessionHistoryList />)
    expect(screen.getByText(cwd)).toBeInTheDocument()
    expect(screen.queryByText('ccwork-acp-host')).toBeNull()
  })
})

describe('组头图标与文字同轴', () => {
  it('折叠箭头按 flex 项排（不再被行盒基线抬高）', () => {
    render(<SessionHistoryList />)
    // 组名是 repoNameFromCwd('/x') = 'x'
    const head = screen.getByText('x').closest('button')
    const chevronBox = head?.firstElementChild
    expect(chevronBox?.className).toContain('flex')
    expect(chevronBox?.className).toContain('items-center')
    // 组名容器自己是 flex，置顶图标与文字同轴
    expect(screen.getByText('x').parentElement?.className).toContain('items-center')
  })
})

describe('当前标记字号', () => {
  it('当前行的「当前」字样比 bg 徽标大', () => {
    useChatStore.setState({ sessionId: 'idle' } as never)
    render(<SessionHistoryList />)
    const chip = screen.getByText('当前')
    expect(chip.className).toContain('text-[11px]')
  })
})

describe('分组折叠与展开交互', () => {
  it('点击组头折叠组内行，再次点击展开组内行', () => {
    render(<SessionHistoryList />)
    const head = screen.getByText('x').closest('button')!
    expect(screen.getByText('空闲会话')).toBeInTheDocument()

    // 点击折叠
    act(() => {
      head.click()
    })
    expect(screen.queryByText('空闲会话')).toBeNull()

    // 再次点击展开
    act(() => {
      head.click()
    })
    expect(screen.getByText('空闲会话')).toBeInTheDocument()
  })

  it('各组带 data-gkey 属性', () => {
    const { container } = render(<SessionHistoryList />)
    const group = container.querySelector('[data-gkey="/x"]')
    expect(group).not.toBeNull()
  })
})

/**
 * 操作菜单落位：锚点（光标 / ⋮ 按钮）只给方向，实际位置按菜单实测尺寸算。
 * 旧实现用固定估值（H = 240）夹取，分组菜单只有两项高，右键靠近视口底部
 * 时会被顶到离光标一两百像素的地方；行菜单带待办时又会掉出底边。
 */
describe('操作菜单落位', () => {
  const PAD = 8
  type Box = { left: number; top: number; width: number; height: number }

  /** jsdom 里所有元素都是 0×0；菜单落位依赖实测尺寸，按角色给出真实盒子。 */
  function stubRects(menuH: number, trigger?: Box) {
    const rect = (b: Box): DOMRect =>
      ({
        x: b.left,
        y: b.top,
        left: b.left,
        top: b.top,
        width: b.width,
        height: b.height,
        right: b.left + b.width,
        bottom: b.top + b.height,
        toJSON: () => ({}),
      }) as DOMRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.getAttribute('role') === 'menu') {
        return rect({ left: 0, top: 0, width: 176, height: menuH })
      }
      if (trigger && this.getAttribute('aria-label') === '更多操作') return rect(trigger)
      return rect({ left: 0, top: 0, width: 0, height: 0 })
    })
  }

  const head = () => screen.getByText('x').closest('button')!
  const menuTop = () => parseFloat(screen.getByRole('menu').style.top)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('右键落在视口下半部：菜单贴光标，不被高估的高度顶上去', () => {
    stubRects(64)
    render(<SessionHistoryList />)
    fireEvent.contextMenu(head(), { clientX: 40, clientY: 690 })
    const menu = screen.getByRole('menu')
    // 690 + 64 仍在视口内（768 - 8）→ 上沿就是光标
    expect(menu.style.top).toBe('690px')
    expect(menu.style.left).toBe('40px')
  })

  it('下方放不下：翻到光标上方，菜单底边贴光标', () => {
    stubRects(64)
    render(<SessionHistoryList />)
    fireEvent.contextMenu(head(), { clientX: 40, clientY: 750 })
    expect(menuTop()).toBe(686)
  })

  it('⋮ 按钮在视口底部：翻到按钮上方，不再叠在按钮上', () => {
    stubRects(64, { left: 287, top: 700, width: 13, height: 20 })
    render(<SessionHistoryList />)
    fireEvent.click(screen.getAllByLabelText('更多操作')[0])
    const menu = screen.getByRole('menu')
    // 锚点 = 按钮下沿 720 + 4，其下放不下 → 底边贴按钮上沿 700 - 4
    expect(menu.style.top).toBe('632px')
    expect(menu.style.left).toBe('124px')
  })

  it('菜单比剩余空间都高：夹到上边距，不越出屏幕上沿', () => {
    stubRects(900)
    render(<SessionHistoryList />)
    fireEvent.contextMenu(head(), { clientX: 40, clientY: 700 })
    expect(menuTop()).toBe(PAD)
  })

  it('右键贴右缘：菜单整块移进视口，左缘不被裁掉', () => {
    stubRects(64)
    render(<SessionHistoryList />)
    fireEvent.contextMenu(head(), { clientX: window.innerWidth - 24, clientY: 100 })
    const left = parseFloat(screen.getByRole('menu').style.left)
    expect(left).toBeGreaterThanOrEqual(PAD)
    expect(left + 176).toBeLessThanOrEqual(window.innerWidth - PAD)
  })
})

/**
 * 钉住顺序（固定默认）：host 每推一次活动/状态都不该
 * 让行或整组挪位，否则用户正在看的目录会被顶到最上面。
 */
describe('钉住顺序', () => {
  const OLD_ISO = new Date(Date.now() - 40_000).toISOString()
  const NEW_ISO = new Date(Date.now() - 10_000).toISOString()

  /** /a 的会话较旧、/b 的会话较新；flip 时把 /a 换成最新且在跑。 */
  function fixture(aUpdated: string, bUpdated: string, aState: 'idle' | 'active') {
    useChatStore.setState({
      sessionId: undefined,
      cwd: '/a',
      workspaceLoading: false,
      historyLoading: false,
      completedNotices: {},
      selectedHostId: undefined,
      workspaces: [
        {
          cwd: '/a',
          label: '/a',
          sessions: [{ sessionId: 'sa', cwd: '/a', title: '甲会话', updatedAt: aUpdated }],
        },
        {
          cwd: '/b',
          label: '/b',
          sessions: [{ sessionId: 'sb', cwd: '/b', title: '乙会话', updatedAt: bUpdated }],
        },
      ],
      sessions: [
        { sessionId: 'sa', cwd: '/a', updatedAt: aUpdated, status: { state: aState } },
        { sessionId: 'sb', cwd: '/b', updatedAt: bUpdated, status: { state: 'idle' } },
      ],
    } as never)
  }

  function order(container: HTMLElement): string[] {
    return [...container.querySelectorAll('[data-hkey]')].flatMap((el) => {
      const key = el.getAttribute('data-hkey')
      return key ? [key] : []
    })
  }

  beforeEach(() => {
    useHistoryOrder.setState({ anchors: {}, collapse: {}, pendingReanchor: false, hostScope: '' })
    useHistoryView.setState({ mode: 'workspace' })
    fixture(OLD_ISO, NEW_ISO, 'idle')
  })

  it('活动与状态同时反转：行序与组序都不动', () => {
    const { container } = render(<SessionHistoryList />)
    expect(order(container)).toEqual(['sb', 'sa'])
    // /a 的会话变成最新活动且正在跑 —— 钉住形态下既不升组内、也不将
    // /a 顶到最前。
    act(() => fixture(new Date(Date.now() + 60_000).toISOString(), OLD_ISO, 'active'))
    expect(order(container)).toEqual(['sb', 'sa'])
    // 不浮上来 ≠ 看不见：组头带在跑数量，折叠/超出名额也不丢信号。
    expect(screen.getByLabelText('1 个会话在运行')).not.toBeNull()
  })

  it('显式刷新（requestReanchor）后按最新活动重排一次', () => {
    const { container } = render(<SessionHistoryList />)
    expect(order(container)).toEqual(['sb', 'sa'])
    const later = new Date(Date.now() + 60_000).toISOString()
    act(() => fixture(later, OLD_ISO, 'idle'))
    expect(order(container)).toEqual(['sb', 'sa'])
    useHistoryOrder.getState().requestReanchor()
    act(() =>
      useHistoryOrder.getState().seed(
        [
          { sessionId: 'sa', ms: Date.parse(later) },
          { sessionId: 'sb', ms: Date.parse(OLD_ISO) },
        ],
        'local',
      ),
    )
    expect(order(container)).toEqual(['sa', 'sb'])
  })

  it('待处理会话仍然浮到组内最前（钉住形态唯一的实时例外）', () => {
    useChatStore.setState({
      workspaces: [
        {
          cwd: '/a',
          label: '/a',
          sessions: [
            { sessionId: 'sa', cwd: '/a', title: '甲会话', updatedAt: NEW_ISO },
            { sessionId: 'sc', cwd: '/a', title: '丙会话', updatedAt: OLD_ISO },
          ],
        },
      ],
      sessions: [
        { sessionId: 'sa', cwd: '/a', updatedAt: NEW_ISO, status: { state: 'idle' } },
        { sessionId: 'sc', cwd: '/a', updatedAt: OLD_ISO, status: { state: 'idle' } },
      ],
    } as never)
    const { container } = render(<SessionHistoryList />)
    // 钉住：按锚定的活动时间，sa（较新）在前
    expect(order(container)).toEqual(['sa', 'sc'])
    // sc 转为待处理 → 升到自己组最前
    act(() =>
      useChatStore.setState({
        sessions: [
          { sessionId: 'sa', cwd: '/a', updatedAt: NEW_ISO, status: { state: 'idle' } },
          {
            sessionId: 'sc',
            cwd: '/a',
            updatedAt: OLD_ISO,
            status: { state: 'awaiting', busy: true, awaitingInput: true },
          },
        ],
      } as never),
    )
    expect(order(container)).toEqual(['sc', 'sa'])
  })
})

describe('标记类操作不挪滚动位置', () => {
  // 行布局桩：行 top = 行序 × 行高 − scrollTop（相对容器视口顶部）。
  const ROW_H = 32
  const rectAt = (top: number) =>
    ({ top, bottom: top, left: 0, right: 0, x: 0, y: top, width: 0, height: 0 }) as unknown as DOMRect

  // 'z1' 排在 s1..s6 之后（同锚时按 sessionId 升序），取消标记后它落回
  // 末位、退出默认展示名额，锚点行的位移才会真的进 delta 计算。
  const IDS = ['z1', 's1', 's2', 's3', 's4', 's5', 's6']

  function seedRows() {
    useChatStore.setState({
      sessionId: undefined,
      cwd: '/x',
      historyLoading: false,
      workspaceLoading: false,
      completedNotices: {},
      continueSession: vi.fn(),
      renameSession: vi.fn(),
      deleteSession: vi.fn(),
      newSession: vi.fn(),
      workspaceLoadMore: vi.fn(),
      switchWorkspaceListMode: vi.fn(),
      workspaces: [
        {
          cwd: '/x',
          label: '/x',
          sessions: IDS.map((id, i) => ({
            sessionId: id,
            cwd: '/x',
            title: `会话${i}`,
            updatedAt: T_OLD,
          })),
        },
      ],
      sessions: IDS.map((id) => ({ sessionId: id, cwd: '/x', status: { state: 'idle' } })),
    } as never)
  }

  const origGBCR = Element.prototype.getBoundingClientRect
  afterEach(() => {
    Element.prototype.getBoundingClientRect = origGBCR
  })

  /**
   * 标记状态要走 store 的写入 API 建立：entries 是真相源，直接改
   * pinnedSessions / todos 投影会让随后的 toggleSessionPin 基于空 entries
   * 反过来「置顶」（见 historyPins 的 write）。
   */
  function resetPrefs() {
    usePins.setState({
      entries: {},
      pinnedWorkspaces: new Set<string>(),
      pinnedSessions: new Set<string>(),
      todos: {},
    })
  }

  /** 渲染进一个已滚过一行的 overflow 容器（行偏移由桩给，jsdom 不做布局）。 */
  function mountScrolledOneRow() {
    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    scroller.scrollTop = ROW_H
    document.body.appendChild(scroller)

    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this === scroller) return rectAt(0)
      if (this.hasAttribute('data-hkey')) {
        const rows = Array.from(scroller.querySelectorAll<HTMLElement>('[data-hkey]'))
        return rectAt(rows.indexOf(this as HTMLElement) * ROW_H - scroller.scrollTop)
      }
      return rectAt(0)
    }

    render(<SessionHistoryList />, { container: scroller })
    return scroller
  }

  it('取消待办：重排后 scrollTop 原地不动', () => {
    resetPrefs()
    usePins.getState().setTodoStatus('z1', 'todo')
    seedRows()
    const scroller = mountScrolledOneRow()

    // 待办行升到最前，视口已滚过它一行 → 视口第一行是它下面那一行
    fireEvent.contextMenu(row('会话0'), { clientX: 8, clientY: 8 })
    fireEvent.click(screen.getByText('取消待办'))

    expect(scroller.scrollTop).toBe(ROW_H)
    document.body.removeChild(scroller)
  })

  it('取消置顶：重排后 scrollTop 原地不动', () => {
    resetPrefs()
    usePins.getState().toggleSessionPin('z1')
    seedRows()
    const scroller = mountScrolledOneRow()

    fireEvent.contextMenu(row('会话0'), { clientX: 8, clientY: 8 })
    fireEvent.click(screen.getByText('取消置顶'))

    expect(scroller.scrollTop).toBe(ROW_H)
    document.body.removeChild(scroller)
  })

  it('取消置顶目录：组换位后 scrollTop 原地不动', () => {
    resetPrefs()
    usePins.getState().toggleWorkspacePin('/a')
    // /b 的行活动更新：取消置顶后组序会换回来（/b 在前）
    useChatStore.setState({
      sessionId: undefined,
      cwd: '/a',
      historyLoading: false,
      workspaceLoading: false,
      completedNotices: {},
      continueSession: vi.fn(),
      renameSession: vi.fn(),
      deleteSession: vi.fn(),
      newSession: vi.fn(),
      workspaceLoadMore: vi.fn(),
      switchWorkspaceListMode: vi.fn(),
      workspaces: [
        {
          cwd: '/a',
          label: '/a',
          sessions: [
            { sessionId: 'a1', cwd: '/a', title: 'A一', updatedAt: T_OLD },
            { sessionId: 'a2', cwd: '/a', title: 'A二', updatedAt: T_OLD },
          ],
        },
        {
          cwd: '/b',
          label: '/b',
          sessions: [
            { sessionId: 'b1', cwd: '/b', title: 'B一', updatedAt: T_NEW },
            { sessionId: 'b2', cwd: '/b', title: 'B二', updatedAt: T_NEW },
          ],
        },
      ],
      sessions: [
        { sessionId: 'a1', cwd: '/a', status: { state: 'idle' } },
        { sessionId: 'a2', cwd: '/a', status: { state: 'idle' } },
        { sessionId: 'b1', cwd: '/b', status: { state: 'idle' } },
        { sessionId: 'b2', cwd: '/b', status: { state: 'idle' } },
      ],
    } as never)

    const scroller = mountScrolledOneRow()
    const head = scroller.querySelector<HTMLElement>('[data-gkey="/a"] button')
    if (!head) throw new Error('group header not found')

    fireEvent.contextMenu(head, { clientX: 8, clientY: 8 })
    fireEvent.click(screen.getByText('取消置顶'))

    expect(scroller.scrollTop).toBe(ROW_H)
    document.body.removeChild(scroller)
  })
})

describe('文件夹组内的 agent 分类', () => {
  const PI_ID = 'pi_0123456789abcdef0123456789abcdef'

  function seedMixed(runtimes: { id: string; name: string }[]) {
    useChatStore.setState({
      sessionId: undefined,
      cwd: '/multi',
      historyLoading: false,
      workspaceLoading: false,
      completedNotices: {},
      continueSession: vi.fn(),
      renameSession: vi.fn(),
      deleteSession: vi.fn(),
      newSession: vi.fn(),
      workspaceLoadMore: vi.fn(),
      switchWorkspaceListMode: vi.fn(),
      runtimes: runtimes.map((r) => ({
        ...r,
        available: true,
        capabilities: {},
      })),
      workspaces: [
        {
          cwd: '/multi',
          label: '/multi',
          sessions: [
            { sessionId: 'grok-live', cwd: '/multi', title: 'Grok 会话', updatedAt: T_NEW },
            { sessionId: PI_ID, cwd: '/multi', title: 'Pi 会话', updatedAt: T_OLD },
          ],
        },
      ],
      sessions: [
        { sessionId: 'grok-live', cwd: '/multi', runtimeId: 'grok', status: { state: 'idle' } },
        { sessionId: PI_ID, cwd: '/multi', runtimeId: 'pi', status: { state: 'idle' } },
      ],
    } as never)
  }

  it('同一目录 ≥2 种 agent：出现「全部 / 各 agent」横向按钮，默认全部', () => {
    seedMixed([
      { id: 'grok', name: 'Grok' },
      { id: 'pi', name: 'Pi' },
    ])
    render(<SessionHistoryList />)
    const chips = [...document.querySelectorAll<HTMLElement>('[data-agent]')]
    expect(chips.map((c) => c.getAttribute('data-agent'))).toEqual(['all', 'grok', 'pi'])
    expect(chips.map((c) => c.textContent)).toEqual(['全部2', 'Grok1', 'Pi1'])
    expect(chips[0].getAttribute('aria-pressed')).toBe('true')
    // 默认「全部」：两个 agent 的会话都列出来
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(row('Pi 会话')).toBeInTheDocument()
  })

  it('多运行时设备上归属待确认的旧摘要可单独筛选，恢复后归入所属 Agent', () => {
    seedMixed([{ id: 'custom', name: 'Custom' }, { id: 'pi', name: 'Pi' }])
    useChatStore.setState(state => ({
      runtimes: state.runtimes?.map(item => ({ ...item, capabilityVersion: 10 })),
      sessions: state.sessions.filter(item => item.runtimeId === 'pi'),
    }))
    render(<SessionHistoryList />)
    expect(document.querySelector('[data-agent="grok"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^待确认/ }))
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(screen.queryByText('Pi 会话')).toBeNull()
    act(() => useChatStore.setState(state => ({
      sessions: [...state.sessions, { sessionId: 'grok-live', cwd: '/multi', runtimeId: 'custom' }],
    })))
    expect(screen.queryByRole('button', { name: /^待确认/ })).toBeNull()
    expect(screen.getByRole('button', { name: /^Custom/ })).toBeInTheDocument()
  })

  it('点某个 agent 按钮只列它的会话，再点「全部」恢复', () => {
    seedMixed([
      { id: 'grok', name: 'Grok' },
      { id: 'pi', name: 'Pi' },
    ])
    render(<SessionHistoryList />)
    fireEvent.click(screen.getByRole('button', { name: /^Pi/ }))
    expect(row('Pi 会话')).toBeInTheDocument()
    expect(screen.queryByText('Grok 会话')).toBeNull()
    expect(screen.getByRole('button', { name: /^Pi/ }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: /^全部/ }))
    expect(screen.getByText('Grok 会话')).toBeInTheDocument()
    expect(screen.getByText('Pi 会话')).toBeInTheDocument()
  })

  it('组内只有一种 agent：不画切换条', () => {
    seedMixed([{ id: 'grok', name: 'Grok' }])
    useChatStore.setState({
      sessions: [
        { sessionId: 'grok-live', cwd: '/multi', runtimeId: 'grok', status: { state: 'idle' } },
      ],
      workspaces: [
        {
          cwd: '/multi',
          label: '/multi',
          sessions: [
            { sessionId: 'grok-live', cwd: '/multi', title: 'Grok 会话', updatedAt: T_NEW },
          ],
        },
      ],
    } as never)
    render(<SessionHistoryList />)
    expect(document.querySelectorAll('[data-agent]')).toHaveLength(0)
  })

  it('runtime 目录里没有名字时按 id 首字母大写兜底', () => {
    seedMixed([
      { id: 'grok', name: '  ' },
      { id: 'pi', name: 'Pi' },
    ])
    render(<SessionHistoryList />)
    const chips = [...document.querySelectorAll<HTMLElement>('[data-agent]')]
    expect(chips.map((c) => c.textContent?.replace(/\d+$/, ''))).toEqual([
      '全部',
      'Grok',
      'Pi',
    ])
  })
})
