// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { AcpEvent } from '../api/types'
import { replayEnvelopeKeys, replayEventKeys } from '../store/chat/envelopeParse'
import { compactReplayString } from './fastHash'

describe('compactReplayString', () => {
  it('短字符串原样 JSON.stringify 保留既有键格式', () => {
    expect(compactReplayString('hello')).toBe('"hello"')
    const atLimit = 'a'.repeat(256)
    expect(compactReplayString(atLimit)).toBe(JSON.stringify(atLimit))
  })

  it('超长字符串压缩为固定短哈希，且不同内容产生不同哈希', () => {
    const a = 'x'.repeat(50_000) + '1'
    const b = 'x'.repeat(50_000) + '2'
    const ha = compactReplayString(a)
    const hb = compactReplayString(b)
    expect(ha.length).toBeLessThan(64)
    expect(ha).not.toBe(hb)
    expect(ha).toBe(compactReplayString(a))
    expect(ha).toContain('#h:50001:')
  })

  it('超大回复与 base64 图片在快照键与 live 键之间一致且不保留全文', () => {
    const hugeText = '长'.repeat(20_000)
    const envText = {
      method: 'session/update',
      params: { update: { sessionUpdate: 'agent_message_chunk', content: hugeText } },
    }
    const evText: AcpEvent = { type: 'chunk', text: hugeText }
    const envKeys = replayEnvelopeKeys(envText)
    const evKeys = replayEventKeys(evText)
    expect(envKeys).toEqual(evKeys)
    expect(envKeys[0].length).toBeLessThan(128)

    const hugeImg = 'A'.repeat(200_000)
    const envImg = {
      method: 'session/update',
      params: {
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: [{ type: 'image', data: hugeImg, mimeType: 'image/png' }],
        },
      },
    }
    const evImg: AcpEvent = { type: 'image', data: hugeImg, mimeType: 'image/png' }
    expect(replayEnvelopeKeys(envImg)).toEqual(replayEventKeys(evImg))
    expect(replayEnvelopeKeys(envImg)[0].length).toBeLessThan(128)
  })
})
