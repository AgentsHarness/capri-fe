import { imageBlock, promptTextBlock } from './promptAttachments'
import type { ContentBlock } from '../api/types'
import { expandChips, type PasteChip } from '../components/composer/pasteChips'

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
