/**
 * Raw-level math delimiter normalization for the markdown pipeline.
 *
 * Rewrites the backslash delimiter forms (which remark-parse treats as
 * CommonMark escapes and would strip before the AST exists) into `$` form
 * before parsing:
 *
 * - `\(…\)` → `$…$`
 * - `\[…\]` / `$$…$$` / `\begin{equation[*]}…\end{equation[*]}` → `$$…$$`
 *
 * Span interiors are boundary-trimmed and multi-line interiors are joined
 * with single spaces (TeX treats newlines as spaces). Math content is handed
 * to remark-math / KaTeX verbatim: remark-math consumes math as raw text, so
 * backslashes need no escape protection here.
 *
 * Code (fenced and inline), escaped delimiters (`\\`, `\$`) and unclosed
 * spans are copied through unchanged. Keeping unclosed spans literal is what
 * makes streaming safe: a span normalizes only once its closing token has
 * arrived, so a partial `$E=mc^2` tail stays plain text.
 *
 * Ported from the TUI's `LatexDelimiterNormalizer` (xai-grok-markdown
 * `latex_delimiters.rs`), including its escape parity and look-ahead bound.
 */

/** Inputs larger than this are not converted (TUI MAX_MATH_SOURCE_LEN). */
const MAX_MATH_SOURCE_LEN = 4096

const WS_RE = /\s/
const DIGIT_RE = /^[0-9]$/

function isAsciiWs(ch: string): boolean {
  return ch === ' ' || (ch >= '\t' && ch <= '\r')
}

/** Trim ASCII whitespace at both ends (TUI trim set: ' ' | '\t'..='\r'). */
function trimBoundaryWs(s: string): string {
  let a = 0
  let b = s.length
  while (a < b && isAsciiWs(s[a])) a++
  while (b > a && isAsciiWs(s[b - 1])) b--
  return s.slice(a, b)
}

/** Join a span interior's lines (TUI push_joined_lines: each line trimmed,
 *  non-empty lines joined with single spaces — TeX treats newlines as
 *  spaces). Backslashes pass through untouched; remark-math does not run
 *  CommonMark escape processing inside math. */
function joinSpanLines(s: string): string {
  if (!s.includes('\n')) return s
  return s
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '')
    .join(' ')
}

/**
 * remark-math 把单行 `$$x$$` 当成 inlineMath；display 公式必须写成
 * `$$\n…\n$$`。仅在 display span 位于行首时插入换行，行内出现的
 * `a $$x$$ b` 保持原写法，避免拆散段落。
 */
function displaySpanOut(content: string, atLineStart: boolean): string {
  return atLineStart ? `$$\n${content}\n$$` : `$$${content}$$`
}

/** Find the unescaped `\)` closing a `\(` at `openIdx` (index of the `\`). */
function findInlineClose(text: string, openIdx: number): number {
  let k = openIdx + 2
  const n = text.length
  while (k < n) {
    if (k - (openIdx + 2) > MAX_MATH_SOURCE_LEN) return -1
    if (text[k] === '\\') {
      const nx = text[k + 1]
      if (nx === ')') return k
      if (nx === undefined) break
      k += 2 // `\\` pair or `\x` escape: span content
    } else {
      k += 1
    }
  }
  return -1
}

/**
 * Find a display-span close token from `contentStart` and return its
 * `{ start, len }` (token start and length). Any of `\]`, `$$` (run ≥ 2),
 * `\end{equation[*]}` closes — matching the TUI's "every delimiter
 * normalizes to `$$` independently". Bounded by MAX_MATH_SOURCE_LEN; null
 * when no close is in reach.
 *
 * A blank line or a `>` blockquote marker aborts the search (TUI
 * display_join_aborts_at_blank_line / _blockquote_marker) — those are
 * paragraph breaks / quoted math that must not fuse into one span.
 */
function findDisplayClose(
  text: string,
  contentStart: number,
): { start: number; len: number } | null {
  let k = contentStart
  const n = text.length
  while (k < n) {
    if (k - contentStart > MAX_MATH_SOURCE_LEN) return null
    const ch = text[k]
    if (ch === '\\') {
      const nx = text[k + 1]
      if (nx === ']') return { start: k, len: 2 }
      if (nx === undefined) break
      if (nx === 'e') {
        const m = /^\\end\{equation\*?\}/.exec(text.slice(k))
        if (m) return { start: k, len: m[0].length }
      }
      k += 2 // `\\` pair or `\x` escape: span content
    } else if (ch === '$') {
      if (text[k + 1] === '$') return { start: k, len: 2 }
      if (text[k + 1] === undefined) break
      k += 1 // lone `$` is span content
    } else if (ch === '\n') {
      // Look at the next line's start: blank line or `>` marker aborts.
      let j = k + 1
      while (j < n && (text[j] === ' ' || text[j] === '\t')) j++
      if (j >= n) break
      if (text[j] === '\n' || text[j] === '>') return null
      k += 1
    } else {
      k += 1
    }
  }
  return null
}

/**
 * Find the `$` closing an inline `$…$` span opened at `openIdx`.
 * Flanking rules (pulldown-cmark math extension): the closing `$` must not
 * be preceded by whitespace and must not be followed by a digit (`$5` is
 * currency, not a close). A `$$` run is a display opener, not a close;
 * an escaped `\$` (odd backslash run) is span content, not a close.
 */
function findInlineDollarClose(text: string, openIdx: number): number {
  let k = openIdx + 1
  const n = text.length
  while (k < n) {
    if (k - openIdx > MAX_MATH_SOURCE_LEN) return -1
    const ch = text[k]
    if (ch === '\\') {
      k += 2 // `\$`, `\\` etc: span content (escape parity)
      continue
    }
    if (ch === '$') {
      if (text[k + 1] === '$') {
        k += 2
        continue
      }
      const prev = text[k - 1]
      const nx = text[k + 1]
      if (prev !== undefined && !isAsciiWs(prev) && !(nx !== undefined && DIGIT_RE.test(nx))) {
        return k
      }
    }
    k += 1
  }
  return -1
}

/**
 * Normalize math delimiters in RAW markdown source (before parsing):
 * `\(…\)` → `$…$`, `\[…\]` / `$$…$$` / `\begin{equation[*]}` → `$$…$$`,
 * interiors line-joined. Code (fenced + inline), escaped delimiters
 * (`\\`, `\$`) and unclosed spans stay verbatim.
 *
 * The FE re-normalizes the whole source on every render (streaming chunks
 * arrive as one growing string), which is equivalent to one-shot
 * `push`+`finish` — unclosed tails simply stay literal until their close
 * arrives.
 */
export function normalizeMathDelimiters(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  type State =
    | { kind: 'normal' }
    | { kind: 'inline'; run: number }
    | { kind: 'fenced'; ch: string; len: number }
  let state: State = { kind: 'normal' }
  let atLineStart = true

  while (i < n) {
    if (state.kind === 'normal') {
      if (atLineStart) {
        // Fence open: up to 3 spaces, then a run of ≥3 backticks/tildes.
        const m = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(src.slice(i))
        if (m) {
          const run = m[1]
          out += src.slice(i, i + m[0].length)
          i += m[0].length
          state = { kind: 'fenced', ch: run[0], len: run.length }
          atLineStart = false
          continue
        }
      }
      const ch = src[i]
      if (ch === '\n') {
        out += '\n'
        i += 1
        atLineStart = true
        continue
      }
      if (ch === '`') {
        let j = i
        while (j < n && src[j] === '`') j++
        out += src.slice(i, j)
        i = j
        state = { kind: 'inline', run: j - i }
        atLineStart = false
        continue
      }
      if (ch === '\\') {
        const nx = src[i + 1]
        if (nx === '\\') {
          // Escaped backslash pair: literal, so `\\(` is not an opener.
          out += '\\\\'
          i += 2
          atLineStart = false
          continue
        }
        if (nx === '$') {
          // Escaped dollar: literal (TUI escape parity).
          out += '\\$'
          i += 2
          atLineStart = false
          continue
        }
        if (nx === '(') {
          const close = findInlineClose(src, i)
          if (close > i) {
            out += `$${joinSpanLines(trimBoundaryWs(src.slice(i + 2, close)))}$`
            i = close + 2
            atLineStart = false
            continue
          }
          out += '\\'
          i += 1
          atLineStart = false
          continue
        }
        if (nx === '[') {
          const close = findDisplayClose(src, i + 2)
          if (close) {
            out += displaySpanOut(
              joinSpanLines(trimBoundaryWs(src.slice(i + 2, close.start))),
              atLineStart,
            )
            i = close.start + close.len
            atLineStart = false
            continue
          }
          out += '\\'
          i += 1
          atLineStart = false
          continue
        }
        if (nx === 'b' || nx === 'e') {
          const begin = /^\\begin\{equation\*?\}/.exec(src.slice(i))
          if (begin) {
            const close = findDisplayClose(src, i + begin[0].length)
            if (close) {
              out += displaySpanOut(
                joinSpanLines(
                  trimBoundaryWs(src.slice(i + begin[0].length, close.start)),
                ),
                atLineStart,
              )
              i = close.start + close.len
              atLineStart = false
              continue
            }
          } else {
            const end = /^\\end\{equation\*?\}/.exec(src.slice(i))
            if (end) {
              // Stray \end{equation[*]}: maps to `$$` position-for-position.
              out += '$$'
              i += end[0].length
              atLineStart = false
              continue
            }
          }
        }
        out += '\\'
        i += 1
        atLineStart = false
        continue
      }
      if (ch === '$') {
        if (src[i + 1] === '$') {
          const close = findDisplayClose(src, i + 2)
          if (close) {
            out += displaySpanOut(
              joinSpanLines(trimBoundaryWs(src.slice(i + 2, close.start))),
              atLineStart,
            )
            i = close.start + close.len
            atLineStart = false
            continue
          }
          out += '$$'
          i += 2
          atLineStart = false
          continue
        }
        const nx = src[i + 1]
        if (nx !== undefined && !WS_RE.test(nx) && nx !== '$') {
          const close = findInlineDollarClose(src, i)
          if (close > i) {
            out += `$${joinSpanLines(src.slice(i + 1, close))}$`
            i = close + 1
            atLineStart = false
            continue
          }
        }
        out += '$'
        i += 1
        atLineStart = false
        continue
      }
      // Plain run up to the next interesting char.
      const start = i
      while (i < n && !'\n`\\$'.includes(src[i])) i++
      out += src.slice(start, i)
      atLineStart = false
    } else if (state.kind === 'inline') {
      // Single-line inline code: copy verbatim until a matching backtick
      // run closes it or the line ends (unterminated → back to normal).
      const start = i
      let handled = false
      while (i < n) {
        const c = src[i]
        if (c === '\n') {
          i += 1
          out += src.slice(start, i)
          state = { kind: 'normal' }
          atLineStart = true
          handled = true
          break
        }
        if (c === '`') {
          let j = i
          while (j < n && src[j] === '`') j++
          const run = j - i
          if (run === state.run) {
            i = j
            out += src.slice(start, i)
            state = { kind: 'normal' }
            atLineStart = false
            handled = true
            break
          }
          i = j // non-matching run is literal content
        } else {
          i += 1
        }
      }
      if (!handled) {
        out += src.slice(start, i) // EOF inside code
      }
    } else {
      // Fenced code: copy verbatim until a close fence at line start.
      if (atLineStart) {
        const m = new RegExp(`^[ \\t]{0,3}${state.ch}{${state.len},}[ \\t]*$`).exec(
          src.slice(i),
        )
        if (m) {
          out += src.slice(i, i + m[0].length)
          i += m[0].length
          state = { kind: 'normal' }
          atLineStart = false
          continue
        }
      }
      const start = i
      while (i < n && src[i] !== '\n') i++
      if (i < n) {
        i += 1 // include the newline
        atLineStart = true
      } else {
        atLineStart = false
      }
      out += src.slice(start, i)
    }
  }
  return out
}
