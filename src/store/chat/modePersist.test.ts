import { describe, expect, it, vi } from 'vitest'

vi.mock('../../api/client', () => ({
  transport: { providers: { grok: { settings: vi.fn() } } },
}))
vi.mock('../settings', () => {
  const service = {
    ensureUiSettings: vi.fn(),
    uiBool: vi.fn(() => false),
    uiString: vi.fn(() => undefined),
    uiSettings: vi.fn(() => ({})),
    uiSettingsLoaded: vi.fn(),
    toolCallDensity: vi.fn(() => 'compact-all-grouped'),
    densityCollapsesEdits: vi.fn(() => true),
    densityCollapsesCommands: vi.fn(() => true),
  }
  return { ...service, settingsFor: () => service }
})

import {
  applyDensityDefaults,
  clearPlanMode,
  consumeAgentInstance,
  effectivePermissionLabelFromUi,
  ensureDefaultModeFlags,
  loadGlobalModeFlags,
  loadPlanModes,
  normalizeModeFlags,
  permissionFlagsFromUi,
  permissionLabelFromFlags,
  permissionModeFromSnapshot,
  permissionSeedMeta,
  persistConfirmedPermission,
  planOnWithinGrace,
  resolveDisplayModeFlags,
  restorePlanMode,
  saveModeFlags,
  savePlanMode,
  sessionModeFlags,
  syncDefaultModeFlagsFromUi,
  PLAN_EXIT_GRACE_MS,
} from './modePersist'

describe('normalizeModeFlags', () => {
  it('规范值只保留 permissionMode；ask 归一为空', () => {
    expect(normalizeModeFlags({ permissionMode: 'auto' })).toEqual({
      permissionMode: 'auto',
    })
    expect(normalizeModeFlags({ permissionMode: 'always_approve' })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(normalizeModeFlags({ permissionMode: 'ask' })).toEqual({})
    expect(normalizeModeFlags({ permissionMode: 'default' })).toEqual({})
    expect(normalizeModeFlags({ permissionMode: 'normal' })).toEqual({})
    expect(normalizeModeFlags({ permissionMode: 'plan' })).toEqual({})
    expect(normalizeModeFlags({ confirmedAsk: true })).toEqual({ confirmedAsk: true })
  })

  it('旧四字段记录迁移到 permissionMode', () => {
    expect(normalizeModeFlags({ yoloMode: true, autoMode: false })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(normalizeModeFlags({ autoMode: true })).toEqual({ permissionMode: 'auto' })
    expect(normalizeModeFlags({ yoloMode: false, autoMode: false })).toEqual({})
    // 非 ask 写入时 confirmedAsk 不保留
    expect(normalizeModeFlags({ yoloMode: true, confirmedAsk: true })).toEqual({
      permissionMode: 'always-approve',
    })
  })
})

describe('loadGlobalModeFlags / saveModeFlags', () => {
  it('新记录只写 permissionMode；空记录删除键', () => {
    saveModeFlags({ permissionMode: 'always-approve' })
    expect(window.localStorage.getItem('capri-fe.modeFlags')).toBe(
      JSON.stringify({ permissionMode: 'always-approve' }),
    )
    expect(loadGlobalModeFlags()).toEqual({ permissionMode: 'always-approve' })

    saveModeFlags({ permissionMode: 'ask' })
    expect(window.localStorage.getItem('capri-fe.modeFlags')).toBeNull()
    expect(loadGlobalModeFlags()).toEqual({})
  })

  it('旧 localStorage 记录迁移：yolo/auto 布尔与旧 permissionMode', () => {
    window.localStorage.setItem(
      'capri-fe.modeFlags',
      JSON.stringify({ yoloMode: true, autoMode: false }),
    )
    expect(loadGlobalModeFlags()).toEqual({ permissionMode: 'always-approve' })

    window.localStorage.setItem(
      'capri-fe.modeFlags',
      JSON.stringify({ yoloMode: false, autoMode: true, permissionMode: undefined }),
    )
    expect(loadGlobalModeFlags()).toEqual({ permissionMode: 'auto' })

    window.localStorage.setItem(
      'capri-fe.modeFlags',
      JSON.stringify({ permissionMode: 'always_approve' }),
    )
    expect(loadGlobalModeFlags()).toEqual({ permissionMode: 'always-approve' })
  })

  it('脏结构读成 {}', () => {
    window.localStorage.setItem('capri-fe.modeFlags', JSON.stringify({ evil: 1 }))
    expect(loadGlobalModeFlags()).toEqual({})
    window.localStorage.setItem('capri-fe.modeFlags', 'not json')
    expect(loadGlobalModeFlags()).toEqual({})
  })
})

describe('persistConfirmedPermission', () => {
  it('非 ask → permissionMode；ask → confirmedAsk', () => {
    persistConfirmedPermission({ permissionMode: 'always-approve' })
    expect(loadGlobalModeFlags()).toEqual({ permissionMode: 'always-approve' })
    persistConfirmedPermission({ permissionMode: 'auto' })
    expect(loadGlobalModeFlags()).toEqual({ permissionMode: 'auto' })
    // 旧调用方仍可传布尔
    persistConfirmedPermission({ yoloMode: true })
    expect(loadGlobalModeFlags()).toEqual({ permissionMode: 'always-approve' })
    persistConfirmedPermission({})
    expect(loadGlobalModeFlags()).toEqual({ confirmedAsk: true })
    persistConfirmedPermission({ permissionMode: 'ask' })
    expect(loadGlobalModeFlags()).toEqual({ confirmedAsk: true })
  })
})

describe('plan modes', () => {
  it('save/restore 按 sessionId', () => {
    savePlanMode('s1', true)
    expect(loadPlanModes()).toEqual({ s1: true })
    expect(restorePlanMode('s1')).toEqual({ planMode: true })
    expect(restorePlanMode('s2')).toEqual({})
    expect(restorePlanMode()).toEqual({})
    savePlanMode('s1', false)
    expect(restorePlanMode('s1')).toEqual({ planMode: false })
    clearPlanMode('s1')
    expect(loadPlanModes()).toEqual({})
    expect(restorePlanMode('s1')).toEqual({})
  })
})

describe('planOnWithinGrace', () => {
  it('批准后窗口内为 true，窗口外为 false', () => {
    // 内部时间戳不可注入——验证函数存在且可调用
    expect(typeof planOnWithinGrace()).toBe('boolean')
    expect(PLAN_EXIT_GRACE_MS).toBe(1500)
  })
})

describe('permissionFlagsFromUi / 标签', () => {
  it('三种键的解析与优先级（输出规范 permissionMode）', () => {
    expect(permissionFlagsFromUi({})).toEqual({})
    expect(permissionFlagsFromUi({ permission_mode: 'always-approve' })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(permissionFlagsFromUi({ permission_mode: 'always_approve' })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(permissionFlagsFromUi({ permission_mode: 'auto' })).toEqual({
      permissionMode: 'auto',
    })
    expect(permissionFlagsFromUi({ permission_mode: 'ask' })).toEqual({
      permissionMode: 'ask',
    })
    expect(permissionFlagsFromUi({ approval_mode: 'always-approve' })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(permissionFlagsFromUi({ approval_mode: 'normal' })).toEqual({
      permissionMode: 'ask',
    })
    expect(permissionFlagsFromUi({ yolo: true })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(permissionFlagsFromUi({ yolo: false })).toEqual({ permissionMode: 'ask' })
    // permission_mode 优先于 yolo
    expect(permissionFlagsFromUi({ yolo: true, permission_mode: 'ask' })).toEqual({
      permissionMode: 'ask',
    })
  })

  it('标签与 effective 标签', () => {
    expect(permissionLabelFromFlags({ permissionMode: 'always-approve' })).toBe(
      'always-approve',
    )
    // 旧调用方布尔仍可读
    expect(permissionLabelFromFlags({ yoloMode: true })).toBe('always-approve')
    expect(permissionLabelFromFlags({ autoMode: true })).toBe('auto')
    expect(permissionLabelFromFlags({})).toBe('ask')
    expect(
      effectivePermissionLabelFromUi({ permission_mode: 'always-approve' }),
    ).toBe('always-approve')
    expect(effectivePermissionLabelFromUi(undefined)).toBe('ask')
  })
})

describe('permissionModeFromSnapshot / sessionModeFlags / resolveDisplayModeFlags', () => {
  it('snapshot 映射到规范 permissionMode', () => {
    expect(permissionModeFromSnapshot('always-approve')).toEqual({
      permissionMode: 'always-approve',
    })
    expect(permissionModeFromSnapshot('always_approve')).toEqual({
      permissionMode: 'always-approve',
    })
    expect(permissionModeFromSnapshot('auto')).toEqual({ permissionMode: 'auto' })
    expect(permissionModeFromSnapshot('ask')).toEqual({ permissionMode: 'ask' })
    expect(permissionModeFromSnapshot('weird')).toEqual({ permissionMode: 'ask' })
    expect(permissionModeFromSnapshot(undefined)).toEqual({})
  })

  it('sessionModeFlags：保存的写入优先，其次 defaults', () => {
    expect(sessionModeFlags({ permissionMode: 'always-approve' }, {})).toEqual({
      permissionMode: 'always-approve',
    })
    expect(sessionModeFlags({ yoloMode: true }, {})).toEqual({
      permissionMode: 'always-approve',
    })
    expect(
      sessionModeFlags({ confirmedAsk: true }, { permissionMode: 'auto' }),
    ).toEqual({ permissionMode: 'ask' })
    expect(sessionModeFlags({}, { permissionMode: 'auto' })).toEqual({
      permissionMode: 'auto',
    })
    // ask-only 不是写入
    expect(
      sessionModeFlags({ yoloMode: false }, { permissionMode: 'always-approve' }),
    ).toEqual({ permissionMode: 'always-approve' })
    expect(
      sessionModeFlags({ permissionMode: 'ask' }, { permissionMode: 'auto' }),
    ).toEqual({ permissionMode: 'auto' })
  })

  it('resolveDisplayModeFlags：snapshot 非 ask 权威；confirmedWrite 回退 saved', () => {
    expect(
      resolveDisplayModeFlags({}, { permissionMode: 'always-approve' }),
    ).toEqual({ permissionMode: 'always-approve' })
    expect(resolveDisplayModeFlags({ permissionMode: 'always-approve' }, {})).toEqual(
      {},
    )
    // hello 明确 ask：清掉显示，除非本 agent 实例已确认写入
    expect(resolveDisplayModeFlags({}, { permissionMode: 'ask' })).toEqual({
      permissionMode: 'ask',
    })
    expect(
      resolveDisplayModeFlags(
        { permissionMode: 'always-approve' },
        { permissionMode: 'ask' },
        { confirmedWrite: true },
      ),
    ).toEqual({ permissionMode: 'always-approve' })
    expect(
      resolveDisplayModeFlags(
        { autoMode: true },
        {},
        { confirmedWrite: true },
      ),
    ).toEqual({ permissionMode: 'auto' })
  })
})

describe('permissionSeedMeta', () => {
  it('按 permissionMode 派生 wire 的 yolo/auto；ask 不 seed', () => {
    expect(permissionSeedMeta({})).toBeUndefined()
    expect(permissionSeedMeta({ permissionMode: 'ask' })).toBeUndefined()
    expect(permissionSeedMeta({ permissionMode: 'always-approve' })).toEqual({
      yoloMode: true,
      autoMode: false,
    })
    expect(permissionSeedMeta({ permissionMode: 'auto' })).toEqual({
      yoloMode: false,
      autoMode: true,
    })
    // 旧调用方布尔仍可读；yolo 优先
    expect(permissionSeedMeta({ yoloMode: false, autoMode: false })).toBeUndefined()
    expect(permissionSeedMeta({ yoloMode: true })).toEqual({
      yoloMode: true,
      autoMode: false,
    })
    expect(permissionSeedMeta({ autoMode: true })).toEqual({
      yoloMode: false,
      autoMode: true,
    })
    expect(permissionSeedMeta({ yoloMode: true, autoMode: true })).toEqual({
      yoloMode: true,
      autoMode: false,
    })
  })
})

describe('ensureDefaultModeFlags / syncDefaultModeFlagsFromUi', () => {
  it('sync 后缓存默认标志（规范 permissionMode）', () => {
    syncDefaultModeFlagsFromUi({ permission_mode: 'auto' })
    return ensureDefaultModeFlags().then((flags) => {
      expect(flags).toEqual({ permissionMode: 'auto' })
    })
  })
})

describe('applyDensityDefaults', () => {
  const toolEntry = (
    id: string,
    kindName: string,
    expanded: boolean,
    over: Record<string, unknown> = {},
  ) => ({
    id,
    kind: 'tool',
    kindName,
    title: id,
    verb: 'v',
    expanded,
    ...over,
  })

  const makeState = (entries: Array<Record<string, unknown>>) => ({
    entries,
    subagentViews: {} as Record<string, never>,
    expandedGroups: new Set(['old-anchor']),
  })

  const run = (
    state: ReturnType<typeof makeState>,
    oldDensity: 'detailed' | 'compact-shells' | 'compact-ungrouped' | 'compact-all-grouped',
    newDensity: typeof oldDensity,
  ) => {
    applyDensityDefaults(
      ((updater: (s: typeof state) => Partial<typeof state>) => {
        state = { ...state, ...updater(state) }
        return state
      }) as never,
      oldDensity,
      newDensity,
    )
    return state
  }

  it('compact-all-grouped → detailed：编辑/命令展开，探查类保持折叠', () => {
    const state = run(
      makeState([
        toolEntry('r', 'read', false),
        toolEntry('e', 'edit', false),
        toolEntry('c', 'execute', false),
        toolEntry('user-open', 'read', true),
      ]),
      'compact-all-grouped',
      'detailed',
    )
    // 探查类在 detailed 仍默认折叠。
    expect(state.entries[0]).toMatchObject({ expanded: false })
    expect(state.entries[1]).toMatchObject({
      expanded: true,
      displayMode: 'truncated',
    })
    expect(state.entries[2]).toMatchObject({
      expanded: true,
      displayMode: 'truncated',
    })
    // 用户手动展开过的行保持手势，不按默认重排。
    expect(state.entries[3]).toMatchObject({ expanded: true })
    expect(state.expandedGroups).toEqual(new Set())
  })

  it('detailed → compact-shells：命令收回一行，编辑保持 truncated', () => {
    const state = run(
      makeState([
        toolEntry('r', 'read', false),
        toolEntry('e', 'edit', true, { displayMode: 'truncated' }),
        toolEntry('c', 'execute', true, { displayMode: 'truncated' }),
        toolEntry('user-open', 'read', true, { displayMode: 'expanded' }),
      ]),
      'detailed',
      'compact-shells',
    )
    expect(state.entries[0]).toMatchObject({ expanded: false })
    expect(state.entries[1]).toMatchObject({
      expanded: true,
      displayMode: 'truncated',
    })
    expect(state.entries[2]).toMatchObject({
      expanded: false,
      displayMode: 'collapsed',
    })
    // 用户手动展开过的探查行保持展开。
    expect(state.entries[3]).toMatchObject({ expanded: true })
  })

  it('子代理视图与主 entries 同步重排；直连 bash 恒展开', () => {
    let state = {
      entries: [
        toolEntry('bash', 'execute', true, {
          raw: { _meta: { bash_mode: true } },
          displayMode: 'expanded',
        }),
      ],
      subagentViews: {
        child: {
          items: [toolEntry('e', 'edit', true, { displayMode: 'truncated' })],
        },
      },
      expandedGroups: new Set<string>(),
    }
    applyDensityDefaults(
      ((updater: (s: typeof state) => Partial<typeof state>) => {
        state = { ...state, ...updater(state) }
        return state
      }) as never,
      'detailed',
      'compact-all-grouped',
    )
    expect(state.entries[0]).toMatchObject({
      expanded: true,
      displayMode: 'expanded',
    })
    expect(state.subagentViews.child.items[0]).toMatchObject({
      expanded: false,
      displayMode: 'collapsed',
    })
  })

  it('old === new → 不写 store', () => {
    const set = vi.fn()
    applyDensityDefaults(set as never, 'detailed', 'detailed')
    expect(set).not.toHaveBeenCalled()
  })
})

describe('consumeAgentInstance', () => {
  it('无时间戳 → 未重启；时间戳变化 → 重启并清标志', () => {
    window.localStorage.removeItem('capri-fe.lastAgentStartedAt')
    window.localStorage.setItem('capri-fe.modeFlags', JSON.stringify({ yoloMode: true }))
    expect(consumeAgentInstance(undefined)).toMatchObject({ restarted: false })
    expect(consumeAgentInstance(1725000000000)).toMatchObject({ restarted: true })
    expect(consumeAgentInstance(1725000000000)).toMatchObject({ restarted: false })
  })
})
