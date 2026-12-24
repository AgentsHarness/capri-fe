// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { sealThought, sealThoughtVisual, thoughtElapsedMs, thoughtStartedAt } from './stream'
import type { ChatState } from './types'
import type { ScrollEntry } from '../../api/types'

function stateWith(thought: Partial<Extract<ScrollEntry, { kind: 'thought' }>>): ChatState {
  const entry: ScrollEntry = {
    id: 'th',
    kind: 'thought',
    text: 'thinking…',
    streaming: true,
    displayMode: 'expanded',
    ...thought,
  } as ScrollEntry
  return {
    entries: [entry],
    openThoughtId: 'th',
    openAssistantId: undefined,
    liveStream: null,
  } as unknown as ChatState
}

const sealed = (s: { entries: ScrollEntry[] }) =>
  s.entries.find(
    (e): e is Extract<ScrollEntry, { kind: 'thought' }> => e.kind === 'thought',
  )!

describe('sealThought — foldPinned（TUI display_mode_pinned）豁免', () => {
  it('未钉住：收口折回 collapsed（原有行为）', () => {
    const s = sealThought(stateWith({}))
    expect(sealed(s).displayMode).toBe('collapsed')
    expect(sealed(s).finishedAt).toBeTruthy()
  })

  it('手动展开过（foldPinned）：收口保留 expanded，不丢用户手势', () => {
    const s = sealThought(stateWith({ foldPinned: true }))
    expect(sealed(s).streaming).toBe(false)
    expect(sealed(s).displayMode).toBe('expanded')
    expect(sealed(s).finishedAt).toBeTruthy()
  })

  it('手动折成 truncated（foldPinned）：收口保留 truncated', () => {
    const s = sealThought(
      stateWith({ displayMode: 'truncated', foldPinned: true }),
    )
    expect(sealed(s).displayMode).toBe('truncated')
  })

  it('sealThoughtVisual 同款豁免', () => {
    const kept = sealThoughtVisual(stateWith({ foldPinned: true }))
    expect(sealed(kept).displayMode).toBe('expanded')
    const folded = sealThoughtVisual(stateWith({}))
    expect(sealed(folded).displayMode).toBe('collapsed')
  })
})

describe('thoughtElapsedMs / thoughtStartedAt', () => {
  it('显式单段起止时间优先于 streamStartMs', () => {
    const ev = {
      type: 'thought',
      text: 'hmm',
      thoughtId: 'r1',
      thoughtStartMs: 5000,
      thoughtEndMs: 6500,
      streamStartMs: 1000,
      agentTimestampMs: 9000,
    } as const
    expect(thoughtElapsedMs(ev)).toBe(1500)
    expect(thoughtStartedAt(ev, 0)).toBe(5000)
  })

  it('无 thoughtId 但带 host 合成的 thoughtStartMs/thoughtEndMs（Grok 直播与回放）正常出耗时', () => {
    const ev = {
      type: 'thought',
      text: 'grok thinking',
      streamStartMs: 1000,
      thoughtStartMs: 1000,
      thoughtEndMs: 3400,
    } as const
    expect(thoughtElapsedMs(ev)).toBe(2400)
    expect(thoughtStartedAt(ev, 0)).toBe(1000)
  })

  it('缺少 thoughtStartMs/thoughtEndMs 时绝不误用 streamStartMs（防把旧非 Grok 会话整轮耗时当思考耗时）', () => {
    const ev = {
      type: 'thought',
      text: 'legacy',
      streamStartMs: 1000,
      agentTimestampMs: 90000,
    } as const
    expect(thoughtElapsedMs(ev)).toBeUndefined()
    expect(thoughtStartedAt(ev, 42)).toBe(42)
  })
})
