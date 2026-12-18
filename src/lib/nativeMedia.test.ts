import { expect, it } from 'vitest'
import { mcpResult } from './mcpPanel'
import { nativeMedia } from './nativeMedia'

it('keeps mixed MCP media downloadable without injecting active content', () => {
  const audio = btoa('a'.repeat(52))
  const data = { content: [{ type: 'text', text: 'kept' }, { type: 'audio', mimeType: 'audio/wav', data: audio }],
    contents: [{ name: '../file.png', mimeType: 'image/png', blob: 'AQI=' }] }
  const result = mcpResult(data)
  expect(result.files.map(f => [f.name, f.blob.type, f.blob.size])).toEqual([['media-1.wav', 'audio/wav', 52], ['file.png', 'image/png', 2]])
  expect(result.text).toContain('kept')
  expect(result.text).not.toContain(audio)
  expect(data.content[1].data).toBe(audio)
  expect(nativeMedia({ media: [{ name: 'unsafe.svg', mime: 'image/svg+xml', base64: 'AQI=' }] })?.files[0].blob.type).toBe('application/octet-stream')
})
