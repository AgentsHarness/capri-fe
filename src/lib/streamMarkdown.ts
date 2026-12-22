import type { ExtraProps } from 'react-markdown'

export type MarkdownStream = {
  source: string
  /** 已经有后续块的前缀，分界处的换行保留在前一块里。 */
  blocks: string[]
  tail: string
  /** 列表等结构中的围栏仍需 Markdown 解析，闭合前跳过高亮。 */
  openFence: boolean
  /** 独立的顶层代码围栏，在结束标记到达前可以直接追加代码文本。 */
  openCode?: string
}

type MarkdownElement = NonNullable<ExtraProps['node']>

// 只放行确定会生成单个纯文本段落的行。首尾空白、块标记、行内语法、
// 字符实体、GFM 裸链接和邮箱都交给原解析器，避免自行解释 Markdown。
export function isPlainParagraph(source: string): boolean {
  return source.length > 0 && !/^[\s#>+-]|^\d{1,9}[.)]|\s$|[\0\r\n\t`*_~$\\[<&@:]|www\./i.test(source)
}

/** 只标记末尾仍在增长的正文。已闭合的行内格式、公式和高亮代码直接显示。 */
export function markStreamTail() {
  return (tree: Pick<MarkdownElement, 'children'>) => {
    let node = tree.children.at(-1)
    while (node?.type === 'element') {
      const index = node.children.findLastIndex(child => child.type !== 'text' || child.value.trim() !== '')
      const last = node.children[index]
      if (last?.type === 'text' && /^(p|li|td|th|h[1-6])$/.test(node.tagName)) {
        node.children[index] = {
          type: 'element', tagName: 'mark', properties: {}, children: [last], position: last.position,
        }
        return
      }
      node = last
    }
  }
}

const ROWS_PER_GROUP = 16
const listMarker = /^(?:([-*+])|(\d{1,9})([.)]))(?:[ \t]|$)/

type RowGroups = {
  kind: 'table' | 'ol' | 'ul'
  start?: number
  header?: string
  groups: string[]
}

/**
 * 很长的 GFM 表格或单行列表没有段落分界。只对规则的行分组，仍由
 * 原解析器处理对齐、行内格式和任务项。嵌套、续行等交给整块解析。
 */
export function splitMarkdownRows(source: string): RowGroups | undefined {
  const marker = listMarker.exec(source)
  if (!marker && !source.startsWith('|')) return
  const lines = source.trimEnd().split(/\r?\n/)
  if (lines.length <= ROWS_PER_GROUP) return
  const groups: string[] = []
  let rows: RowGroups
  let first = 0
  if (!marker) {
    const [head, separator] = lines
    if (!/^\|(?:[ \t]*:?-+:?[ \t]*\|)+[ \t]*$/.test(separator)) return
    if (!head.trimEnd().endsWith('|') || head.includes('\\|')) return
    if (head.split('|').length !== separator.split('|').length) return
    if (!lines.every(line => line.startsWith('|'))) return
    rows = { kind: 'table', header: head + '\n' + separator, groups }
    first = 2
  } else {
    const ordered = !!marker[2]
    // 只有序号、还没收到点号时，Markdown 会把它当作上一项的续行。
    if (ordered && /^\d{1,9}$/.test(lines[lines.length - 1])) {
      const partial = lines.pop()
      lines[lines.length - 1] += '\n' + partial
    }
    for (const line of lines) {
      const item = listMarker.exec(line)
      if (!item || item[1] !== marker[1] || item[3] !== marker[3]) return
      if (/^(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,})$/.test(line)) return
    }
    rows = ordered ? { kind: 'ol', start: Number(marker[2]), groups } : { kind: 'ul', groups }
  }
  for (let i = first; i < lines.length; i += ROWS_PER_GROUP) {
    groups.push(lines.slice(i, i + ROWS_PER_GROUP).join('\n'))
  }
  return rows
}

/**
 * 只重新扫描还可能被续写的末块。普通段落在空行后切，列表项和缩进
 * 续行可能跨空行。代码围栏独立成块，避免后面的文字触发重复高亮。
 * 最后一行的围栏还可能继续增长，只在读到换行后固定切点。
 */
export function splitMarkdownStream(source: string, previous?: MarkdownStream): MarkdownStream {
  const prefix = previous && source.startsWith(previous.source) ? previous : undefined
  const blocks = prefix ? prefix.blocks.slice() : []
  let start = prefix ? prefix.source.length - prefix.tail.length : 0
  let fence: string | undefined
  let codeStart: number | undefined
  let afterBlank = false
  let inList = false
  let inMath = false
  const cut = (end: number) => {
    if (end > start) blocks.push(source.slice(start, end))
    start = end
    inList = false
    afterBlank = false
  }

  for (let pos = start; pos < source.length;) {
    const newline = source.indexOf('\n', pos)
    const end = newline < 0 ? source.length : newline
    const line = source.slice(pos, end).replace(/\r$/, '')
    const marker = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      const validIndent = codeStart == null || /^ {0,3}[`~]/.test(line)
      if (validIndent && marker && marker[1].startsWith(fence) && !marker[2].trim()) {
        if (codeStart != null && newline >= 0) cut(end + 1)
        fence = undefined
        codeStart = undefined
      }
    } else if (inMath) {
      if (/^\s*[$]{2,}\s*$/.test(line)) inMath = false
    } else if (!line.trim()) {
      afterBlank = true
    } else {
      const list = listMarker.test(line.trimStart())
      // 尚未写完的 "1" 也可能是下一个有序列表项。
      const continuation = inList && (list || (newline < 0 && /^\d{1,9}$/.test(line)))
      const topLevel = !/^[ \t]/.test(line)
      const opening = marker && !(marker[1][0] === '`' && marker[2].includes('`'))
      if (topLevel && ((afterBlank && !continuation) || (opening && newline >= 0))) cut(pos)
      if (list) inList = true
      afterBlank = false
      if (opening) {
        fence = marker[1]
        if (topLevel && newline >= 0) codeStart = end + 1
      } else if (/^\s*[$]{2,}\s*$/.test(line)) {
        inMath = true
      }
    }
    pos = end + 1
  }
  return {
    source,
    blocks,
    tail: source.slice(start),
    openFence: !!fence,
    openCode: codeStart == null ? undefined : source.slice(codeStart),
  }
}
