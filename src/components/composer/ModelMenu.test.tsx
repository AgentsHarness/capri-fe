import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, fireEvent } from '@testing-library/react'
import { ModelMenu } from './ModelMenu'
import { formatEffortLabel, resolveEffort } from '../../lib/modelEffort'
import type { ModelOption } from '../../api/types'

const sampleModels: ModelOption[] = [
  {
    modelId: 'grok-4',
    name: 'Grok 4',
    reasoningEfforts: [
      { id: 'low', label: 'Low Effort', value: 'low' },
      { id: 'high', label: 'High Effort', value: 'high', default: true },
    ],
    // 多窗口菜单：模型自己声明的可选窗口（agent 只声明时才发这个键）。
    contextWindow: 256000,
    contextWindows: [256000, 500000],
    contextWindowSelection: 500000,
  },
  {
    modelId: 'deepseek-chat',
    name: 'DeepSeek Chat',
  },
]

describe('ModelMenu', () => {
  const switchModel = vi.fn()
  const menu = { reasoningEffort: 'high', activeId: 'grok-4', switchModel, setModelOpen: vi.fn() }
  const pos = { bottom: 40, right: 20, maxH: 320, width: 280 }

  beforeEach(() => vi.clearAllMocks())

  it('窗口只跟随当前模型，保留选中档位', () => {
    const view = render(<ModelMenu models={sampleModels} pos={pos} menu={menu} />)
    expect(screen.getByRole('button', { name: '500k', pressed: true })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '256k' }))
    expect(switchModel).toHaveBeenCalledWith('grok-4', 'high', { contextWindow: 256000 })
    view.rerender(<ModelMenu models={sampleModels} pos={pos} menu={{ ...menu, activeId: 'deepseek-chat' }} />)
    expect(screen.queryByRole('group')).toBeNull()
    expect(screen.queryByRole('slider')).toBeNull()
    fireEvent.click(screen.getByText('Grok 4'))
    expect(switchModel).toHaveBeenLastCalledWith('grok-4')
    expect(menu.setModelOpen).not.toHaveBeenCalled()
  })

  it('拖动预览不同档位，只在释放时提交排序后的原始值，取消则恢复', () => {
    const levels = ['x_high', 'low', 'high'].map(value => ({ value, label: value, id: value }))
    render(<ModelMenu models={[{ modelId: 'grok-4', reasoningEfforts: levels }]} menu={menu} pos={pos} />)
    const slider = screen.getByRole('slider')
    expect(slider).toHaveValue('1')
    fireEvent.pointerDown(slider, { button: 0 })
    fireEvent.change(slider, { target: { value: '0' } })
    expect(slider).toHaveAttribute('aria-valuetext', 'low')
    fireEvent.pointerCancel(slider)
    expect(slider).toHaveValue('1')
    fireEvent.pointerDown(slider, { button: 0 })
    fireEvent.change(slider, { target: { value: '0' } })
    fireEvent.change(slider, { target: { value: '2' } })
    expect(switchModel).not.toHaveBeenCalled()
    fireEvent.pointerUp(slider)
    expect(switchModel).toHaveBeenCalledExactlyOnceWith('grok-4', 'x_high')
  })

  it('松手后保留目标档位直到 Host 响应，未确认切换则恢复原档', async () => {
    let finish!: () => void
    switchModel.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
    render(<ModelMenu models={sampleModels} menu={menu} pos={pos} />)
    const slider = screen.getByRole('slider')
    fireEvent.pointerDown(slider, { button: 0 })
    fireEvent.change(slider, { target: { value: '0' } })
    fireEvent.pointerUp(slider)
    expect(slider).toHaveAttribute('aria-valuetext', 'low')
    await act(async () => finish())
    expect(slider).toHaveAttribute('aria-valuetext', 'high')
    expect(switchModel).toHaveBeenCalledExactlyOnceWith('grok-4', 'low')
  })

  it('Codex 单独切换 Persistent，关闭时恢复原档位，Fast 独立选择', () => {
    const levels = ['low', 'high', 'persistent'].map(value => ({ value, label: value, id: value }))
    const models = [{ modelId: 'astra', supportsFast: true, fast: true, reasoningEfforts: levels }]
    const renderMenu = (reasoningEffort: string) => <ModelMenu codex models={models} pos={pos}
      menu={{ ...menu, activeId: 'astra', reasoningEffort }} />
    const view = render(renderMenu('high'))
    expect(screen.getByRole('slider')).toHaveAttribute('max', '1')
    fireEvent.click(screen.getByRole('button', { name: 'Persistent' }))
    expect(switchModel).toHaveBeenCalledWith('astra', 'persistent')
    view.rerender(renderMenu('persistent'))
    fireEvent.click(screen.getByRole('button', { name: 'Fast', pressed: true }))
    expect(switchModel).toHaveBeenLastCalledWith('astra', 'persistent', { fast: false })
    fireEvent.click(screen.getByRole('button', { name: 'Persistent', pressed: true }))
    expect(switchModel).toHaveBeenLastCalledWith('astra', 'high')
    view.rerender(<ModelMenu codex models={sampleModels} pos={pos} menu={menu} />)
    expect(screen.queryByRole('button', { name: /Fast|Persistent/ })).toBeNull()
  })

  it('formatEffortLabel 过滤长字符，命中子串时收敛为 low/medium/high/xhigh/max/minimal', () => {
    expect(formatEffortLabel({ id: 'xhigh', label: 'Extra High Effort', value: 'xhigh' })).toBe('xhigh')
    expect(formatEffortLabel({ id: 'high', label: 'High Effort', value: 'high' })).toBe('high')
    expect(formatEffortLabel({ id: 'medium', label: 'Medium Effort', value: 'medium' })).toBe('medium')
    expect(formatEffortLabel({ id: 'low', label: 'Low Effort', value: 'low' })).toBe('low')
    expect(formatEffortLabel({ id: 'max', label: 'Max', value: 'max' })).toBe('max')
    expect(formatEffortLabel({ id: 'minimal', label: 'Minimal', value: 'minimal' })).toBe('minimal')
    expect(formatEffortLabel({ id: 'none', label: 'none', value: 'none' })).toBe('none')
  })

  it('formatEffortLabel 在 value/id 是标准档位词时优先于错位 label', () => {
    // config.toml 曾写出 label=medium/value=high 的错位条目：显示必须跟随 value
    expect(formatEffortLabel({ id: 'high', label: 'medium', value: 'high' })).toBe('high')
    expect(formatEffortLabel({ id: 'max', label: 'high', value: 'max' })).toBe('max')
    // value 归一化（去连字符）后是标准词时同样优先（x-high → xhigh，id=high 不是标准匹配目标）
    expect(formatEffortLabel({ id: 'high', label: 'X-High', value: 'x-high' })).toBe('xhigh')
    // value/id 都不是标准词时才回落到 label 子串匹配
    expect(formatEffortLabel({ id: 'tier1', label: 'High Effort', value: 'tier1' })).toBe('high')
  })

})

it('恢复推理强度时优先完整 wire 值，别名冲突时不猜测', () => {
  const raw = [{ id: 'tier1', value: 'x_high' }, { id: 'tier2', value: 'x-high' }]
  expect(resolveEffort(raw, 'x-high')).toEqual(raw[1])
  expect(resolveEffort(raw, 'tier1')).toEqual(raw[0])
  expect(resolveEffort(raw, 'XHIGH')).toBeUndefined()
  expect(resolveEffort(raw.slice(1), ' X_HIGH ')).toEqual(raw[1])
})
