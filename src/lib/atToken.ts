/**
 * The `@` token under the caret, if any — an `@` at word start (text
 * start or after whitespace) with the query = chars between it and the
 * caret. Word-anchored so emails (`foo@bar`) never trigger the picker,
 * and chip labels can't be part of a token (the caret is clamped to chip
 * edges, and a token directly after a chip label isn't `@`-anchored).
 */
export function atTokenAt(
  text: string,
  caret: number,
): { start: number; query: string } | null {
  let i = caret - 1
  while (i >= 0 && !/\s/.test(text[i])) i--
  const start = i + 1
  if (start >= caret) return null
  if (text[start] !== '@') return null
  if (start > 0 && !/\s/.test(text[start - 1])) return null
  return { start, query: text.slice(start + 1, caret) }
}

/** Exact picker results take precedence. For history and typed references,
 * require a path separator, extension or conventional root filename so that
 * prose mentions and email addresses stay plain text. Offsets are UTF-16,
 * like textarea selectionStart. */
export function fileReferences(text: string, picked: string[] = []) {
  const refs: { start: number; end: number; path: string }[] = []
  const paths = [...picked].sort((a, b) => b.length - a.length)
  for (const token of text.matchAll(/(?<!\S)@/g)) {
    const start = token.index
    if (start < (refs.at(-1)?.end ?? 0)) continue
    const rest = text.slice(start + 1)
    const exact = paths.find(path => rest.startsWith(path) && /^(?:$|[\s,;!?，。；！？])/.test(rest.slice(path.length)))
    const quoted = /^"([^"\n]+)"/.exec(rest)
    let path = exact ?? quoted?.[1]
    if (!path) {
      path = /^[^\s"<>，。；！？]+/.exec(rest)?.[0].replace(/[.,;!?)\]}]+$/, '')
      if (!path || !/[/\\]|\.\w|^(?:Dockerfile|Makefile|README|LICENSE)$/.test(path)) continue
    }
    const end = start + 1 + path.length + (quoted && !exact ? 2 : 0)
    refs.push({ start, end, path })
  }
  return refs
}
