import { describe, expect, it, beforeEach } from 'vitest'
import {
  captureInitialDeepLink,
  consumeDeepLink,
  parseDeepLink,
  peekDeepLink,
  resetDeepLinkForTest,
  stripDeepLinkParams,
} from './deepLink'

describe('deepLink', () => {
  beforeEach(() => {
    resetDeepLinkForTest()
    window.history.replaceState(null, '', '/')
  })

  it('parses host and session from query string and ignores host-settings route', () => {
    expect(parseDeepLink('?host=mba&session=sess-42')).toEqual({
      hostId: 'mba',
      sessionId: 'sess-42',
    })
    expect(parseDeepLink('?host=%20mba%20')).toEqual({ hostId: 'mba' })
    expect(parseDeepLink('?session=s1')).toEqual({ sessionId: 's1' })
    expect(parseDeepLink('?other=1')).toBeNull()
    expect(parseDeepLink('?host=mba&session=s1', '/host-settings')).toBeNull()
  })

  it('strips only host and session while preserving other query params and hash', () => {
    expect(stripDeepLinkParams({ pathname: '/', search: '?host=h1&foo=bar&session=s1', hash: '#sec' }))
      .toBe('/?foo=bar#sec')
    expect(stripDeepLinkParams({ pathname: '/', search: '?host=h1&session=s1', hash: '' }))
      .toBe('/')
    expect(stripDeepLinkParams({ pathname: '/', search: '?foo=bar', hash: '' }))
      .toBeNull()
  })

  it('captures once and clears URL query params upon consume', () => {
    window.history.replaceState(null, '', '/?host=studio&session=s9&keep=1#anchor')
    expect(captureInitialDeepLink()).toEqual({ hostId: 'studio', sessionId: 's9' })
    expect(peekDeepLink()).toEqual({ hostId: 'studio', sessionId: 's9' })

    // Subsequent capture keeps the first captured target.
    window.history.replaceState(null, '', '/?host=other&session=s2')
    expect(captureInitialDeepLink()).toEqual({ hostId: 'studio', sessionId: 's9' })

    window.history.replaceState(null, '', '/?host=studio&session=s9&keep=1#anchor')
    consumeDeepLink()
    expect(peekDeepLink()).toBeNull()
    expect(window.location.search).toBe('?keep=1')
    expect(window.location.hash).toBe('#anchor')
  })
})
