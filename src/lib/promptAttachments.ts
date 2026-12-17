import type { ContentBlock } from '../api/types/core'

// The same blocks travel through send, queue and retry. Keep presentation
// metadata off the ACP payload and release it along with the original block.
const labels = new WeakMap<ContentBlock, { name?: string; paths?: string[] }>()

export function imageBlock(data: string, mimeType: string, name: string): ContentBlock {
  const block = { type: 'image', data, mimeType }
  if (name) labels.set(block, { name })
  return block
}

export function promptTextBlock(text: string, paths: string[], meta?: Record<string, unknown>): ContentBlock {
  const block = { type: 'text', text, ...(meta && { _meta: meta }) }
  if (paths.length) labels.set(block, { paths })
  return block
}

export function imageName(block: ContentBlock) {
  return labels.get(block)?.name
}

export function pickedPaths(blocks: ContentBlock[]) {
  for (const block of blocks) {
    const paths = labels.get(block)?.paths
    if (paths) return paths
  }
}
