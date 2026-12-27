import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, cleanup, act, fireEvent } from '@testing-library/react'
import { transport } from '../../api/client'
import { runtimeInfo } from '../../test/runtime'
import { useChatStore } from '../../store/chat'
import { usePins } from '../../store/historyPins'
import { useHistoryView } from '../../store/historyView'
import { useHistoryOrder } from '../../store/historyOrder'
import { useUiStore } from '../../store/ui'
import { HistorySidebar } from './HistorySidebar'
import { SessionHistoryList } from './SessionHistoryList'
import { DraftHeading } from '../scrollback/EmptyState'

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
  useHistoryView.setState({ mode: 'workspace', agentFilters: new Map() })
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

  it('视口停在顶部时插入新会话（Clone/Fork）保持 scrollTop=0 不被粘性组头遮挡，已下滚时仍锚定原行', () => {
    vi.useFakeTimers()
    resetPrefs()
    useChatStore.setState({
      sessionId: 's1',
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
            { sessionId: 's1', cwd: '/x', title: '原会话', updatedAt: T_OLD },
            { sessionId: 's2', cwd: '/x', title: '更早会话', updatedAt: T_OLD },
          ],
        },
      ],
      sessions: [
        { sessionId: 's1', cwd: '/x', status: { state: 'idle' } },
        { sessionId: 's2', cwd: '/x', status: { state: 'idle' } },
      ],
    } as never)

    const scroller = document.createElement('div')
    scroller.style.overflowY = 'auto'
    scroller.scrollTop = 0
    document.body.appendChild(scroller)

    const HEADER_H = 35
    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (this === scroller) return rectAt(0)
      if (this.hasAttribute('data-hkey')) {
        const rows = Array.from(scroller.querySelectorAll<HTMLElement>('[data-hkey]'))
        return rectAt(HEADER_H + rows.indexOf(this as HTMLElement) * ROW_H - scroller.scrollTop)
      }
      return rectAt(0)
    }

    try {
      render(<SessionHistoryList />, { container: scroller })
      // 1. 在顶部（scrollTop=0）时，Clone/Fork 插入组顶 → scrollTop 保持 0，新行紧贴组头下方不被遮挡
      act(() => {
        useChatStore.setState({
          sessionId: 's-clone',
          workspaces: [
            {
              cwd: '/x',
              label: '/x',
              sessions: [
                { sessionId: 's-clone', cwd: '/x', title: '克隆会话', updatedAt: T_NEW },
                { sessionId: 's1', cwd: '/x', title: '原会话', updatedAt: T_OLD },
                { sessionId: 's2', cwd: '/x', title: '更早会话', updatedAt: T_OLD },
              ],
            },
          ],
          sessions: [
            { sessionId: 's-clone', cwd: '/x', status: { state: 'idle' } },
            { sessionId: 's1', cwd: '/x', status: { state: 'idle' } },
            { sessionId: 's2', cwd: '/x', status: { state: 'idle' } },
          ],
        } as never)
      })
      expect(scroller.scrollTop).toBe(0)

      // 2. 用户手动下滚后再插入新会话 → 锚定仍补偿 scrollTop，不打断阅读位置
      scroller.scrollTop = ROW_H
      act(() => {
        fireEvent.scroll(scroller)
        vi.advanceTimersToNextFrame()
      })
      act(() => {
        useChatStore.setState({
          workspaces: [
            {
              cwd: '/x',
              label: '/x',
              sessions: [
                { sessionId: 's-fork', cwd: '/x', title: '分叉会话', updatedAt: new Date(Date.now() + 5000).toISOString() },
                { sessionId: 's-clone', cwd: '/x', title: '克隆会话', updatedAt: T_NEW },
                { sessionId: 's1', cwd: '/x', title: '原会话', updatedAt: T_OLD },
                { sessionId: 's2', cwd: '/x', title: '更早会话', updatedAt: T_OLD },
              ],
            },
          ],
          sessions: [
            { sessionId: 's-fork', cwd: '/x', status: { state: 'idle' } },
            { sessionId: 's-clone', cwd: '/x', status: { state: 'idle' } },
            { sessionId: 's1', cwd: '/x', status: { state: 'idle' } },
            { sessionId: 's2', cwd: '/x', status: { state: 'idle' } },
          ],
        } as never)
      })
      expect(scroller.scrollTop).toBe(ROW_H * 2)
    } finally {
      document.body.removeChild(scroller)
      vi.useRealTimers()
    }
  })
})

it('按右键选中的会话决定归档与直接删除，已归档会话的删除权限不适用于普通列表', () => {
  const original = useChatStore.getState()
  const runtimes = [
    runtimeInfo('grok', { nativeDirectDelete: true }), runtimeInfo('codex', { nativeArchive: true, nativeDelete: true }),
    runtimeInfo('dsh', { nativeArchive: true, nativeDelete: true }), runtimeInfo('pi', { nativeDirectDelete: true }),
  ]
  const sessions = runtimes.map(({ id }) => ({
    sessionId: 'session-' + id, title: id, cwd: '/x', runtimeId: id, updatedAt: T_NEW,
  }))
  useChatStore.setState({
    hostId: 'h', runtimeHost: 'h', selectedHostId: 'h', sessionId: 'session-grok', sessions, runtimes,
    workspaces: [{ cwd: '/x', label: '/x', sessions }],
  })
  const view = render(<SessionHistoryList />)
  try {
    for (const { title, runtimeId } of sessions) {
      fireEvent.contextMenu(row(title))
      expect(!!screen.queryByRole('button', { name: '永久删除' })).toBe(runtimeId === 'grok' || runtimeId === 'pi')
      expect(!!screen.queryByRole('button', { name: '归档会话' })).toBe(runtimeId === 'codex' || runtimeId === 'dsh')
      fireEvent.keyDown(window, { key: 'Escape' })
    }
  } finally {
    view.unmount()
    useChatStore.setState(original, true)
  }
})

it('Esc 取消删除确认，不传给滚动区或调用删除操作', () => {
  useChatStore.setState({ hostId: 'h', runtimeHost: 'h', selectedHostId: 'h', runtimes: [runtimeInfo('grok', { nativeDirectDelete: true })] })
  render(<SessionHistoryList />)
  fireEvent.contextMenu(row('空闲会话'))
  fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
  const dialog = screen.getByRole('dialog', { name: '永久删除会话' })
  const onKey = vi.fn()
  window.addEventListener('keydown', onKey)
  try {
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(dialog).not.toBeInTheDocument()
    expect(useChatStore.getState().deleteSession).not.toHaveBeenCalled()
    expect(onKey).not.toHaveBeenCalled()
  } finally {
    window.removeEventListener('keydown', onKey)
  }
})

describe('从分组目录新建会话', () => {
  beforeEach(() => {
    useChatStore.setState({
      hostId: 'h', runtimeHost: 'h', selectedHostId: 'h', conn: 'ready',
      runtimeChoice: 'codex', cwd: '/other', sessionId: 'old',
      runtimes: [runtimeInfo('codex'), { ...runtimeInfo('pi'), name: 'Pi' },
        { ...runtimeInfo('grok'), available: false }],
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    useChatStore.setState(useChatStore.getInitialState(), true)
  })

  it('右键进入草稿，切换 Agent 后发送首条消息才创建一次会话', async () => {
    const create = vi.spyOn(transport, 'newSession').mockResolvedValue({ sessionId: 'created', runtimeId: 'pi' })
    const prompt = vi.spyOn(transport, 'prompt').mockResolvedValue(undefined)
    useChatStore.setState({
      newSession: useChatStore.getInitialState().newSession,
      refreshSessions: vi.fn(), refreshGitInfo: vi.fn(),
    })
    render(<SessionHistoryList />)
    fireEvent.contextMenu(screen.getByText('x').closest('button')!)
    fireEvent.click(screen.getByRole('button', { name: '在此目录新建会话' }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(useChatStore.getState()).toMatchObject({ sessionId: undefined, cwd: undefined, emptyCwd: '/x' })
    render(<DraftHeading />)
    expect(screen.queryByRole('button', { name: 'grok' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pi' }))
    expect(create).not.toHaveBeenCalled()
    expect(prompt).not.toHaveBeenCalled()
    await act(async () => { await useChatStore.getState().send('开始') })
    expect(create).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ runtimeId: 'pi', cwd: '/x' }))
    expect(prompt).toHaveBeenCalledWith([{ type: 'text', text: '开始' }], expect.objectContaining({ sessionId: 'created' }))
    expect(useChatStore.getState()).toMatchObject({ sessionId: 'created', cwd: '/x', runtimeChoice: 'pi' })
  })

  it('侧栏仅在创建成功时回顶，摘要晚到也能看到新会话且不会再次回顶', async () => {
    vi.spyOn(transport, 'newSession')
      .mockRejectedValueOnce(new Error('创建失败'))
      .mockResolvedValueOnce({ sessionId: 'created', runtimeId: 'codex' })
    useChatStore.setState({
      newSession: useChatStore.getInitialState().newSession,
      refreshSessionLists: vi.fn(), refreshSessions: vi.fn(), refreshGitInfo: vi.fn(),
    })
    const { container } = render(<HistorySidebar />)
    const scroller = container.querySelector<HTMLElement>('.gn-history-scroll')!
    scroller.style.overflowY = 'auto'
    scroller.scrollTop = 240
    act(() => useChatStore.getState().resetToEmpty('/x'))
    expect(scroller.scrollTop).toBe(240)
    await act(async () => {
      await expect(useChatStore.getState().newSession('/x')).rejects.toThrow('创建失败')
    })
    expect(scroller.scrollTop).toBe(240)
    await act(async () => { await useChatStore.getState().newSession('/x') })
    expect(scroller.scrollTop).toBe(0)
    expect(scroller.querySelector('[aria-current="page"]')).toHaveAttribute('data-hkey', 'created')

    scroller.scrollTop = 120
    const [group] = useChatStore.getState().workspaces
    const summary = { sessionId: 'created', cwd: '/x', title: '新会话标题', updatedAt: T_NEW }
    act(() => useChatStore.setState({ workspaces: [{ ...group, sessions: [summary, ...group.sessions] }] }))
    expect(scroller.querySelectorAll('[data-hkey="created"]')).toHaveLength(1)
    expect(row('新会话标题')).toHaveAttribute('aria-current', 'page')
    expect(scroller.scrollTop).toBe(120)
    act(() => useChatStore.setState({ sessionId: 'idle' }))
    expect(scroller.scrollTop).toBe(120)
  })

  it('手机分组菜单可以取消，切换设备后不能沿用旧目录', () => {
    render(<SessionHistoryList />)
    const open = () => fireEvent.click(screen.getAllByLabelText('更多操作')[0])
    open()
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    open()
    act(() => useChatStore.setState({ selectedHostId: 'other' }))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(useChatStore.getState().newSession).not.toHaveBeenCalled()
    expect(useChatStore.getState()).toMatchObject({ sessionId: 'old', runtimeChoice: 'codex' })
  })

  it('手机在草稿中选择目录后关闭历史，保留当前 Agent 的模型', () => {
    useChatStore.setState({ sessionId: undefined, historyOpen: true, pendingModel: { modelId: 'draft' } })
    render(<SessionHistoryList />)
    fireEvent.click(screen.getAllByLabelText('更多操作')[0])
    fireEvent.click(screen.getByRole('button', { name: '在此目录新建会话' }))
    expect(useChatStore.getState()).toMatchObject({
      historyOpen: false, emptyCwd: '/x', runtimeChoice: 'codex', pendingModel: { modelId: 'draft' },
    })
    expect(useChatStore.getState().newSession).not.toHaveBeenCalled()
  })
})

describe('跨目录的 Agent 筛选', () => {
  const PI_ID = 'pi_0123456789abcdef0123456789abcdef'

  function seedMixed(runtimes = [{ id: 'grok', name: 'Grok' }, { id: 'pi', name: 'Pi' }]) {
    useChatStore.setState({
      sessionId: undefined,
      cwd: '/multi',
      refreshSessionLists: vi.fn(),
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

  function filter() {
    return screen.getByRole('button', { name: /^按 Agent 筛选/ })
  }

  function option(name: RegExp) {
    return screen.getByRole('menuitemradio', { name })
  }

  it('共用一个筛选，计入折叠的目录，隐藏无匹配的目录并在清除时恢复', () => {
    seedMixed()
    const { workspaces } = useChatStore.getState()
    useChatStore.setState({ workspaces: [
      ...workspaces,
      { cwd: '/other', label: 'other', sessions: [
        { sessionId: 'other-pi', runtimeId: 'pi', title: '其他 Pi', cwd: '/other', updatedAt: T_NEW },
        { sessionId: 'other-grok', runtimeId: 'grok', title: '其他 Grok', cwd: '/other', updatedAt: T_OLD },
      ] },
      { cwd: '/single', label: 'single', sessions: [
        { sessionId: 'single-grok', runtimeId: 'grok', title: '仅 Grok', cwd: '/single', updatedAt: T_NEW },
      ] },
    ] })
    render(<HistorySidebar />)
    fireEvent.click(screen.getByTitle('/other'))
    expect(screen.queryByText('其他 Pi')).toBeNull()
    fireEvent.click(filter())
    expect(option(/^全部\s*5$/)).toBeInTheDocument()
    fireEvent.click(option(/^Pi\s*2$/))
    expect(row('Pi 会话')).toBeInTheDocument()
    expect(screen.queryByText('Grok 会话')).toBeNull()
    expect(screen.queryByTitle('/single')).toBeNull()
    fireEvent.click(screen.getByTitle('/other'))
    expect(row('其他 Pi')).toBeInTheDocument()
    expect(screen.queryByText('其他 Grok')).toBeNull()
    fireEvent.click(filter())
    fireEvent.click(option(/^全部\s*5$/))
    expect(row('仅 Grok')).toBeInTheDocument()
    expect(row('其他 Grok')).toBeInTheDocument()
  })

  it('默认显示全部，按 Agent 切换后可恢复，计数始终来自所有会话', () => {
    seedMixed()
    render(<HistorySidebar />)
    expect(filter()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(row('Pi 会话')).toBeInTheDocument()
    fireEvent.click(filter())
    expect(filter()).toHaveAttribute('aria-expanded', 'true')
    expect(option(/^全部\s*2$/)).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(option(/^Pi\s*1$/))
    expect(screen.queryByRole('menu')).toBeNull()
    expect(filter()).toHaveFocus()
    expect(row('Pi 会话')).toBeInTheDocument()
    expect(screen.queryByText('Grok 会话')).toBeNull()
    fireEvent.click(filter())
    expect(option(/^Pi/)).toHaveFocus()
    expect(option(/^Grok\s*1$/)).toHaveAttribute('aria-checked', 'false')
    fireEvent.click(option(/^全部\s*2$/))
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(row('Pi 会话')).toBeInTheDocument()
  })

  it('方向键循环浏览选项，Esc 只关闭菜单并还焦，不触发滚动区快捷键', () => {
    seedMixed()
    render(<HistorySidebar />)
    const onKey = vi.fn()
    window.addEventListener('keydown', onKey)
    try {
      fireEvent.keyDown(filter(), { key: 'ArrowDown' })
      expect(option(/^全部/)).toHaveFocus()
      fireEvent.keyDown(option(/^全部/), { key: 'ArrowUp' })
      expect(option(/^Pi/)).toHaveFocus()
      fireEvent.keyDown(option(/^Pi/), { key: 'Home' })
      expect(option(/^全部/)).toHaveFocus()
      fireEvent.keyDown(option(/^全部/), { key: 'End' })
      expect(option(/^Pi/)).toHaveFocus()
      fireEvent.keyDown(option(/^Pi/), { key: 'Escape' })
      expect(screen.queryByRole('menu')).toBeNull()
      expect(filter()).toHaveFocus()
      expect(onKey).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', onKey)
    }
  })

  it('列表滚动或点菜单外关闭，滚动消息和菜单自身不打断选择', () => {
    seedMixed()
    const { container } = render(<><div data-testid="conversation" /><HistorySidebar /></>)
    fireEvent.click(filter())
    fireEvent.scroll(screen.getByTestId('conversation'))
    fireEvent.scroll(screen.getByRole('menu').firstElementChild!)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.scroll(container.querySelector('.gn-history-scroll')!)
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.click(filter())
    fireEvent.pointerDown(document.body, { pointerType: 'touch' })
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('目录和标记双向共享筛选，全局搜索和其他设备独立', () => {
    seedMixed()
    usePins.setState({ pinnedSessions: new Set(['grok-live', PI_ID]) })
    useChatStore.setState({ selectedHostId: 'host-a', refreshSessionLists: vi.fn() })
    useUiStore.setState({ sidebarCollapsed: false })
    render(<HistorySidebar />)
    fireEvent.click(filter())
    fireEvent.click(option(/^Pi/))
    fireEvent.click(screen.getByRole('button', { name: '搜索历史会话' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Grok' } })
    expect(screen.getByText('Grok 会话')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('清空搜索'))
    expect(screen.queryByText('Grok 会话')).toBeNull()
    expect(row('Pi 会话')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '标记视图' }))
    expect(row('Pi 会话')).toBeInTheDocument()
    expect(screen.queryByText('Grok 会话')).toBeNull()
    fireEvent.click(filter())
    expect(option(/^Pi/)).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(option(/^Grok/))
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(screen.queryByText('Pi 会话')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '目录视图' }))
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(screen.queryByText('Pi 会话')).toBeNull()
    act(() => useChatStore.setState({ selectedHostId: 'host-b' }))
    expect(row('Pi 会话')).toBeInTheDocument()
    act(() => useChatStore.setState({ selectedHostId: 'host-a' }))
    expect(screen.queryByText('Pi 会话')).toBeNull()
  })

  it('标记无匹配时仍能切换筛选，运行中且置顶的会话只计一次', () => {
    seedMixed()
    usePins.setState({ pinnedSessions: new Set(['grok-live']) })
    useChatStore.setState({ sessions: [
      { sessionId: 'grok-live', cwd: '/multi', runtimeId: 'grok', status: { state: 'active', busy: true } },
      { sessionId: PI_ID, cwd: '/multi', runtimeId: 'pi' },
    ] })
    render(<HistorySidebar />)
    fireEvent.click(filter())
    fireEvent.click(option(/^Pi/))
    fireEvent.click(screen.getByRole('button', { name: '标记视图' }))
    expect(screen.queryByText('Grok 会话')).toBeNull()
    fireEvent.click(filter())
    expect(option(/^Pi\s*0$/)).toHaveAttribute('aria-checked', 'true')
    expect(option(/^Grok\s*1$/)).toBeInTheDocument()
    fireEvent.click(option(/^全部\s*1$/))
    expect(screen.getAllByText('Grok 会话')).toHaveLength(2)
  })

  it('待确认的旧摘要可单独筛选，恢复归属后自动回到全部，再有未知摘要也不恢复旧筛选', () => {
    seedMixed([{ id: 'custom', name: 'Custom' }, { id: 'pi', name: 'Pi' }])
    const onlyPi = useChatStore.getState().sessions.filter(item => item.runtimeId === 'pi')
    useChatStore.setState({ sessions: onlyPi })
    render(<HistorySidebar />)
    fireEvent.click(filter())
    expect(screen.queryByRole('menuitemradio', { name: /^Grok/ })).toBeNull()
    fireEvent.click(option(/^待确认/))
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(screen.queryByText('Pi 会话')).toBeNull()
    act(() => useChatStore.setState({
      sessions: [...onlyPi, { sessionId: 'grok-live', cwd: '/multi', runtimeId: 'custom' }],
    }))
    fireEvent.click(filter())
    expect(option(/^全部/)).toHaveAttribute('aria-checked', 'true')
    expect(option(/^Custom/)).toBeInTheDocument()
    expect(screen.queryByRole('menuitemradio', { name: /^待确认/ })).toBeNull()
    act(() => useChatStore.setState({ sessions: onlyPi }))
    expect(row('Pi 会话')).toBeInTheDocument()
  })

  it('每个目录各有一种 Agent 时，按所有目录合计的种类决定是否提供筛选', () => {
    seedMixed()
    const grok = { sessionId: 'grok-live', cwd: '/multi', title: 'Grok 会话', updatedAt: T_NEW }
    const other = { sessionId: 'other', cwd: '/other', title: '其他会话', updatedAt: T_NEW }
    const groups = (runtimeId: string) => [
      { cwd: '/multi', label: 'multi', sessions: [grok] },
      { cwd: '/other', label: 'other', sessions: [{ ...other, runtimeId }] },
    ]
    useChatStore.setState({ workspaces: groups('grok') })
    render(<HistorySidebar />)
    expect(screen.queryByRole('button', { name: /^按 Agent 筛选/ })).toBeNull()
    act(() => useChatStore.setState({ workspaces: groups('pi') }))
    fireEvent.click(filter())
    fireEvent.click(option(/^Pis*1$/))
    expect(row('其他会话')).toBeInTheDocument()
    expect(screen.queryByTitle('/multi')).toBeNull()
  })

  it('runtime 目录里没有名字时按 id 首字母大写兜底', () => {
    seedMixed([
      { id: 'grok', name: '  ' },
      { id: 'pi', name: 'Pi' },
    ])
    render(<HistorySidebar />)
    fireEvent.click(filter())
    fireEvent.click(option(/^Grok/))
    expect(row('Grok 会话')).toBeInTheDocument()
    expect(screen.queryByText('Pi 会话')).toBeNull()
  })
})
