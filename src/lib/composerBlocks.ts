import { imageBlock, promptTextBlock } from './promptAttachments'
import type { ContentBlock, ScrollEntry } from '../api/types'
import { chipId, expandChips, type PasteChip } from '../components/composer/pasteChips'

/** 滚动区存储预览用的 data URI，输入框的图片块只接收 base64 载荷。 */
export function promptImageChips(images: Extract<ScrollEntry, { kind: 'user' }>['images'] = []): PasteChip[] {
  return images.map((image, index) => {
    const prefix = /^data:(image\/[\w.+-]+);base64,/i.exec(image.data)
    if (!prefix) throw new Error('无法还原消息中的图片')
    const data = image.data.slice(prefix[0].length)
    const name = image.name || String(index + 1)
    const size = Math.floor(data.replace(/=+$/, '').length * 3 / 4)
    return {
      id: chipId(), label: '[Image: ' + name + ']', content: '',
      image: { data, name, mimeType: prefix[1], size },
    }
  })
}

/**
 * Build the wire blocks for the current buffer: the text block (text
 * chips expanded) followed by image blocks in chip order. Image chips
 * never occupy the buffer — the text block carries only what the user
 * typed, and each image travels as its own ContentBlock.
 */
export function buildComposerBlocks(
  textValue: string,
  chipList: PasteChip[],
  paths: string[] = [],
): { expandedText: string; blocks: ContentBlock[] } {
  const expandedText = expandChips(textValue, chipList)
  const blocks: ContentBlock[] = [promptTextBlock(expandedText, paths)]
  for (const c of chipList) {
    if (c.image) {
      blocks.push(imageBlock(c.image.data, c.image.mimeType, c.image.name))
    }
  }
  return { expandedText, blocks }
}
