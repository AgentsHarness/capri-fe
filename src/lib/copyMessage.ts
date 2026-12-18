/** 复制消息原文。提供 Markdown 容器时，同时写入渲染好的富文本。 */
export async function copyMessage(text: string, markdown?: HTMLElement | null) {
  const clipboard = navigator.clipboard
  if (markdown && clipboard?.write && typeof ClipboardItem !== 'undefined') {
    const clone = markdown.cloneNode(true) as HTMLElement
    clone.querySelectorAll('button, script, style').forEach(node => node.remove())
    // 流式刚收口时可能还没渲染为 Markdown 块，此时只复制原文。
    if (clone.querySelector('p, h1, h2, h3, h4, h5, h6, pre, ul, ol, table, blockquote')) {
      try {
        await clipboard.write([new ClipboardItem({
          'text/html': new Blob([clone.innerHTML], { type: 'text/html' }),
          'text/plain': new Blob([text], { type: 'text/plain' }),
        })])
        return
      } catch {
        // 有些浏览器仅允许写入纯文本。
      }
    }
  }
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text)
      return
    } catch {
      // 回退到选区复制，兼容非安全上下文。
    }
  }
  const previous = document.activeElement
  const field = document.createElement('textarea')
  field.value = text
  field.style.cssText = 'position:fixed;opacity:0;top:0;left:0'
  document.body.appendChild(field)
  try {
    field.select()
    if (!document.execCommand('copy')) throw new Error('复制失败')
  } finally {
    field.remove()
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
  }
}
