import { expect, it } from 'vitest'
import { nativeMedia } from './nativeMedia'

it('keeps mixed MCP media downloadable without injecting active content', () => {
  const audio = btoa('a'.repeat(52))
  const data = { content: [{ type: 'text', text: 'kept' }, { type: 'audio', mimeType: 'audio/wav', data: audio }],
    contents: [{ name: '../file.png', mimeType: 'image/png', blob: 'AQI=' }] }
  const result = nativeMedia(data)
  expect(result?.files.map(file => [file.name, file.blob.type, file.blob.size])).toEqual([['media-1.wav', 'audio/wav', 52], ['file.png', 'image/png', 2]])
  expect(JSON.stringify(result?.metadata)).toContain('kept')
  expect(JSON.stringify(result?.metadata)).not.toContain(audio)
  expect(data.content[1].data).toBe(audio)
  expect(nativeMedia({ media: [{ name: 'unsafe.svg', mime: 'image/svg+xml', base64: 'AQI=' }] })?.files[0].blob.type).toBe('application/octet-stream')
})
