// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ModelOption } from '../../api/types'
import {
  BUILTIN_REASONING_EFFORTS,
  activeContextWindow,
  applySessionModelState,
  contextWindowOptions,
  formatContextWindow,
  modelDisplayName,
  modelLabel,
  modelRowDetail,
  modelRowTitle,
  normalizeEffortOption,
  parseConfigOptions,
} from './model'

describe('modelDisplayName / modelLabel', () => {
  it('目录命中返回 name，miss 返回 id（DSH JSON 元组清洗为可读标识）', () => {
    expect(modelDisplayName(() => ({ models: [{ modelId: 'm1', name: 'Grok' }] }) as never, 'm1')).toBe('Grok')
    expect(modelDisplayName(() => ({ models: [] }) as never, 'm2')).toBe('m2')
    expect(
      modelDisplayName(() => ({ models: [] }) as never, '["magpie","mba/deepseek/deepseek-flash"]'),
    ).toBe('magpie / mba/deepseek/deepseek-flash')
    expect(
      applySessionModelState({ currentModelId: '["magpie","mba/deepseek/deepseek-flash"]' }).modelName,
    ).toBe('magpie / mba/deepseek/deepseek-flash')
  })

  it('effort 括号拼接', () => {
    expect(modelLabel('Grok', 'high')).toBe('Grok(high)')
    expect(modelLabel('Grok')).toBe('Grok')
    expect(modelLabel('Grok', null)).toBe('Grok')
  })
})

describe('模型行副标题', () => {
  const rows: ModelOption[] = [
    { modelId: '["deepseek-official","deepseek-flash"]', name: 'DeepSeek-Flash' },
    { modelId: '["account","flash"]', name: 'DeepSeek-Flash' },
    { modelId: 'unique', name: 'Unique' },
  ]

  it('主标题不带模型 ID；同名时副标题清洗 JSON 数组元组并展示可读标识', () => {
    expect(modelRowTitle(rows[0])).toBe('DeepSeek-Flash')
    expect(modelRowDetail(rows, rows[0])).toBe('deepseek-official / deepseek-flash')
    expect(modelRowDetail(rows, rows[1])).toBe('account / flash')
    expect(modelRowDetail(rows, rows[2])).toBeUndefined()
  })

  it('普通或非法 JSON 的同名模型 ID 保持原样，不破坏展示或抛错', () => {
    const mixed: ModelOption[] = [
      { modelId: 'deepseek-official/deepseek-flash', name: 'Flash' },
      { modelId: ' ["qoder-cn", "deepseek-flash"] ', name: 'Flash' },
      { modelId: '[not-json]', name: 'Flash' },
      { modelId: '[]', name: 'Flash' },
      { modelId: '[1, 2]', name: 'Flash' },
      { modelId: '["", "  "]', name: 'Flash' },
    ]
    expect(modelRowDetail(mixed, mixed[0])).toBe('deepseek-official/deepseek-flash')
    expect(modelRowDetail(mixed, mixed[1])).toBe('qoder-cn / deepseek-flash')
    expect(modelRowDetail(mixed, mixed[2])).toBe('[not-json]')
    expect(modelRowDetail(mixed, mixed[3])).toBe('[]')
    expect(modelRowDetail(mixed, mixed[4])).toBe('[1, 2]')
    expect(modelRowDetail(mixed, mixed[5])).toBe('["", "  "]')
  })

  it('同名且同模型 ID 时副标题改用请求 API base URL', () => {
    const same: ModelOption[] = [
      { modelId: 'shared', name: 'Shared', baseUrl: 'https://api.a/v1' },
      { modelId: 'shared', name: 'Shared', baseUrl: 'https://api.b/v1' },
    ]
    expect(modelRowDetail(same, same[0])).toBe('https://api.a/v1')
    expect(modelRowDetail(same, same[1])).toBe('https://api.b/v1')
    expect(modelRowDetail([{ modelId: 'shared', name: 'Shared' }, { modelId: 'shared', name: 'Shared' }], { modelId: 'shared', name: 'Shared' })).toBeUndefined()
  })
})

describe('会话模型目录', () => {
  it('字符串 effort → id/label/value 同值；对象按 value/id/label 归一', () => {
    expect(normalizeEffortOption('high')).toEqual({ id: 'high', label: 'high', value: 'high' })
    expect(normalizeEffortOption({ id: 'h', value: 'high', label: 'High', default: true })).toEqual({
      id: 'h',
      label: 'High',
      value: 'high',
      default: true,
    })
    expect(normalizeEffortOption(' high ')).toEqual({ id: ' high ', label: 'high', value: ' high ' })
    expect(normalizeEffortOption({ id: ' h ', value: ' hi ', label: ' High ' })).toEqual({
      id: ' h ', label: 'High', value: ' hi ',
    })
    expect(normalizeEffortOption(42)).toBeNull()
    expect(normalizeEffortOption({})).toBeNull()
  })

  it('目录解析：supports → 内置 effort；缺标记时用列表，显式 false 禁止档位；否则 undefined', () => {
    const { models = [] } = applySessionModelState({
      availableModels: [
        {
          modelId: 'm1',
          name: 'Model 1',
          _meta: { supportsReasoningEffort: true, totalContextTokens: '128000' },
        },
        {
          model_id: 'm2',
          meta: { reasoningEfforts: ['low', { id: 'med', value: 'medium' }] },
        },
        { modelId: 'm3', _meta: { supportsReasoningEffort: false, reasoningEfforts: ['low'] } },
      ],
    })
    expect(models).toHaveLength(3)
    expect(models[0].name).toBe('Model 1')
    expect(models[0].contextWindow).toBe(128000)
    expect(models[0].reasoningEfforts).toEqual(BUILTIN_REASONING_EFFORTS)
    expect(models[1].reasoningEfforts).toEqual([
      { id: 'low', label: 'low', value: 'low' },
      { id: 'med', label: 'med', value: 'medium' },
    ])
    expect(models[2].reasoningEfforts).toBeUndefined()
  })

  it('窗口目录：解析 contextWindows 与 contextWindow，丢弃非法项', () => {
    const { models = [] } = applySessionModelState({
      availableModels: [
        {
          modelId: 'w1',
          _meta: {
            totalContextTokens: 500000,
            contextWindows: [256000, 500000],
            contextWindow: 256000,
          },
        },
        {
          modelId: 'w2',
          // 脏数据：非数值/0/负数都丢掉；有效项保留原始顺序。
          _meta: { totalContextTokens: 200000, contextWindows: [0, '500000', -1, 'x', 256000] },
        },
        // 没有 contextWindows 键 → undefined（本地不得凭空造菜单）。
        { modelId: 'w3', _meta: { totalContextTokens: 1000000 } },
        // contextWindows 全是非法值 → undefined，同样不出菜单。
        { modelId: 'w4', _meta: { contextWindows: ['', 0] } },
      ],
    })

    expect(models[0].contextWindows).toEqual([256000, 500000])
    expect(models[0].contextWindowSelection).toBe(256000)
    expect(models[0].contextWindow).toBe(500000)
    expect(models[1].contextWindows).toEqual([500000, 256000])
    expect(models[1].contextWindowSelection).toBeUndefined()
    expect(models[2].contextWindows).toBeUndefined()
    expect(models[3].contextWindows).toBeUndefined()
  })
})

describe('上下文窗口菜单（目录驱动）', () => {
  const model = (over: Partial<ModelOption>): ModelOption => ({ modelId: 'm', ...over })

  it('contextWindowOptions：单窗口不算菜单（TUI has_selectable_windows）', () => {
    expect(contextWindowOptions(model({ contextWindows: [256000, 500000] }))).toEqual([
      256000, 500000,
    ])
    expect(contextWindowOptions(model({ contextWindows: [500000] }))).toEqual([])
    expect(contextWindowOptions(model({}))).toEqual([])
    expect(contextWindowOptions(undefined)).toEqual([])
  })

  it('activeContextWindow：会话选择优先，未声明则回落到模型默认窗口', () => {
    expect(
      activeContextWindow(model({ contextWindow: 256000, contextWindows: [256000, 500000] })),
    ).toBe(256000)
    expect(
      activeContextWindow(
        model({ contextWindow: 256000, contextWindows: [256000, 500000], contextWindowSelection: 500000 }),
      ),
    ).toBe(500000)
    // 选择不被当前模型支持（换过模型/目录热重载）→ 用模型默认窗口，
    // 与 ModelState::get_context_window 的过滤一致。
    expect(
      activeContextWindow(
        model({ contextWindow: 256000, contextWindows: [256000, 500000], contextWindowSelection: 1000000 }),
      ),
    ).toBe(256000)
    // 选择等于默认窗口也算有效（TUI 的 default == selection 分支）。
    expect(
      activeContextWindow(model({ contextWindow: 256000, contextWindowSelection: 256000 })),
    ).toBe(256000)
    expect(activeContextWindow(undefined)).toBeUndefined()
  })

  it('formatContextWindow：整百万/整千简写，其余原样', () => {
    expect(formatContextWindow(256000)).toBe('256k')
    expect(formatContextWindow(500000)).toBe('500k')
    expect(formatContextWindow(1000000)).toBe('1m')
    expect(formatContextWindow(2000000)).toBe('2m')
    expect(formatContextWindow(960000)).toBe('960k')
    expect(formatContextWindow(1048576)).toBe('1048576')
    expect(formatContextWindow(12345)).toBe('12345')
  })
})

describe('applySessionModelState', () => {
  it('读取会话的模型与档位，重名时附带当前模型 ID', () => {
    const out = applySessionModelState({
      currentModelId: 'two', reasoningEffort: ' high ',
      availableModels: [
        { modelId: 'one', name: 'Shared' },
        { modelId: 'two', name: 'Shared', _meta: { reasoningEffort: 'low' } },
      ],
    })
    expect(out).toMatchObject({ currentModelId: 'two', modelName: 'Shared · two', reasoningEffort: 'high' })
    expect(out.models).toHaveLength(2)
  })

  it('保留原生模型行，在当前模型上按行内档位、标记默认项、首个档位对象的顺序取值', () => {
    const defaults = [{ id: 'l', value: 'low' }, { id: 'h', value: 'high', default: true }]
    const session = (meta: Record<string, unknown>) => applySessionModelState({
      current_model_id: 'mx',
      available_models: [
        { modelId: 'other', _meta: { reasoningEffort: 'unrelated' } },
        { model_id: 'mx', name: 'Model X', meta },
      ],
    })
    expect(session({ reasoning_effort: 'medium', reasoning_efforts: defaults })).toMatchObject({
      modelName: 'Model X', currentModelId: 'mx', reasoningEffort: 'medium',
    })
    expect(session({ reasoning_efforts: defaults }).reasoningEffort).toBe('high')
    expect(session({ reasoningEfforts: [defaults[0]] }).reasoningEffort).toBe('low')
    expect(session({ reasoningEfforts: ['low', 'high'] }).reasoningEffort).toBeUndefined()
    expect(session({ supportsReasoningEffort: true }).reasoningEffort).toBeUndefined()
  })

  it('显式空档位清除旧选择，未下发目录时保留原目录，显式空目录则清空', () => {
    expect(applySessionModelState({ currentModelId: 'mx' })).toStrictEqual({
      currentModelId: 'mx', modelName: 'mx', reasoningEffort: undefined,
    })
    expect(applySessionModelState({ availableModels: [] })).toStrictEqual({ models: [], reasoningEffort: undefined })
    expect(applySessionModelState({
      currentModelId: 'mx', reasoningEffort: '', availableModels: [{ modelId: 'mx', _meta: { reasoningEffort: 'high' } }],
    }).reasoningEffort).toBeUndefined()
  })

  it('缺失模型快照和旧的嵌套元数据均不覆盖当前会话', () => {
    const modelState = { currentModelId: 'stale', availableModels: [], reasoningEffort: 'low' }
    for (const value of [null, undefined, {}, { name: 'Provider', _meta: { modelState } }, { modelState }]) {
      expect(applySessionModelState(value)).toStrictEqual({})
    }
  })
})

describe('parseConfigOptions — ACP configOptions 的模型/档位投影', () => {
  it('按完整 ID 找到分组模型，缺少选项时只保留同一模型的快照名称', () => {
    const snapshot = applySessionModelState({ currentModelId: 'alpha', currentModelName: 'Alpha Display' })
    const select = (currentValue: string) => parseConfigOptions([{ id: 'model', currentValue,
      options: [{ group: 'provider', options: [{ value: 'beta', name: 'Beta Display' }] }] }], snapshot)
    expect(select('beta')).toEqual({ modelId: 'beta', modelName: 'Beta Display' })
    expect(select('alpha').modelName).toBe('Alpha Display')
    expect(select('gamma').modelName).toBe('gamma')
  })

  it('按 id 取 model / reasoning_effort，模型名取 options 里的 label', () => {
    const out = parseConfigOptions([
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: 'grok-4',
        options: [
          { value: 'grok-3', name: 'Grok 3' },
          { value: 'grok-4', name: 'Grok 4' },
        ],
      },
      {
        id: 'reasoning_effort',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [{ value: 'high', name: 'High' }],
      },
    ])
    expect(out).toEqual({ modelId: 'grok-4', modelName: 'Grok 4', reasoningEffort: 'high' })
  })

  it('id 缺失时退回 category / type 的写法', () => {
    const out = parseConfigOptions([
      { type: 'model', currentValue: 'm1' },
      { category: 'thought_level', currentValue: 'low' },
    ])
    expect(out.modelId).toBe('m1')
    expect(out.modelName).toBe('m1')
    expect(out.reasoningEffort).toBe('low')
  })

  it('数组没带某个 selector → 该字段缺省（调用方不会误清空）', () => {
    const out = parseConfigOptions([{ id: 'reasoning_effort', currentValue: 'high' }])
    expect(out.modelId).toBeUndefined()
    expect(out.modelName).toBeUndefined()
    expect(out.reasoningEffort).toBe('high')
  })

  it('非数组 / 空数组 / 脏元素 → 空结果，不抛错', () => {
    expect(parseConfigOptions(undefined)).toEqual({})
    expect(parseConfigOptions({ model: 'x' })).toEqual({})
    expect(parseConfigOptions([])).toEqual({})
    expect(parseConfigOptions([null, 'x', 3])).toEqual({})
  })

  it('currentValue 为空白 → 该字段缺省', () => {
    const out = parseConfigOptions([
      { id: 'model', currentValue: '   ' },
      { id: 'reasoning_effort', currentValue: '' },
    ])
    expect(out.modelId).toBeUndefined()
    expect(out.reasoningEffort).toBeUndefined()
  })
})
