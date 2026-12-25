/**
 * 快照去重键的长字符串压缩：短串原样 JSON 序列化（保持既有键格式），
 * 超过 256 字符的长串（如 base64 图片、大段回复/思考/命令输出）用无分配的
 * 128-bit 4 路雪崩哈希替代全文，避免重复驻留在 historySnapEventKeys 中。
 */
const COMPACT_THRESHOLD = 256

function mix32(h: number): number {
  h ^= h >>> 16
  h = Math.imul(h, 0x85ebca6b)
  h ^= h >>> 13
  h = Math.imul(h, 0xc2b2ae35)
  h ^= h >>> 16
  return h >>> 0
}

function hex8(n: number): string {
  return (n >>> 0).toString(16).padStart(8, '0')
}

export function compactReplayString(value: string): string {
  if (value.length <= COMPACT_THRESHOLD) return JSON.stringify(value)
  let h0 = 0x811c9dc5
  let h1 = 0x9e3779b1
  let h2 = 0x85ebca77
  let h3 = 0xc2b2ae3d
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i)
    h0 = Math.imul(h0 ^ c, 0x01000193)
    h1 = Math.imul(h1 ^ (c + i), 0x27d4eb2f)
    h2 = Math.imul(h2 ^ ((c << 1) ^ (i >>> 1)), 0x165667b1)
    h3 = Math.imul(h3 ^ (c ^ (i * 31)), 0x9e3779b9)
  }
  const digest = `${hex8(mix32(h0))}${hex8(mix32(h1))}${hex8(mix32(h2))}${hex8(mix32(h3))}`
  return JSON.stringify(`#h:${value.length}:${digest}`)
}
