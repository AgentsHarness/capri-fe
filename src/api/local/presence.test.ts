import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPresenceReporter, PRESENCE_HEARTBEAT_MS } from './presence'

describe('createPresenceReporter', () => {
  let hidden = false
  let focused = true

  beforeEach(() => {
    vi.useFakeTimers()
    hidden = false
    focused = true
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
    vi.spyOn(document, 'hasFocus').mockImplementation(() => focused)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('throttles bursts of pointer/key activity to one frame per heartbeat window', () => {
    const sent: boolean[] = []
    const reporter = createPresenceReporter((active) => sent.push(active))

    reporter.syncNow()
    expect(sent).toEqual([true])

    // Burst of 50 events inside cooldown sends zero additional frames.
    for (let i = 0; i < 50; i++) {
      window.dispatchEvent(new Event('pointermove'))
      window.dispatchEvent(new Event('keydown'))
    }
    expect(sent).toEqual([true])

    // After cooldown expires, next real activity re-heartbeats once.
    vi.advanceTimersByTime(PRESENCE_HEARTBEAT_MS)
    window.dispatchEvent(new Event('pointermove'))
    window.dispatchEvent(new Event('wheel'))
    expect(sent).toEqual([true, true])

    reporter.stop()
  })

  it('emits false immediately on blur/hidden (deduped) and true on return', () => {
    const sent: boolean[] = []
    const reporter = createPresenceReporter((active) => sent.push(active))

    reporter.syncNow()
    expect(sent).toEqual([true])

    focused = false
    window.dispatchEvent(new Event('blur'))
    hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    // Duplicate inactive transitions do not emit a second false frame.
    expect(sent).toEqual([true, false])

    // Activity while hidden/blurred does not send active:true.
    window.dispatchEvent(new Event('pointerdown'))
    expect(sent).toEqual([true, false])

    // Returning to foreground & focus immediately sends active:true.
    hidden = false
    focused = true
    window.dispatchEvent(new Event('focus'))
    expect(sent).toEqual([true, false, true])

    reporter.stop()
    // After stop, events do nothing.
    focused = false
    window.dispatchEvent(new Event('blur'))
    expect(sent).toEqual([true, false, true])
  })
})
