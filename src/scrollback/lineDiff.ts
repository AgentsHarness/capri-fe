import type { DiffLine } from './toolDetail'

const DIFF_CONTEXT_LINES = 3
const MYERS_MAX_D = 2000

export function simpleDiffLines(oldText: string, newText: string, startLine = 1): DiffLine[] {
  const oldLines = oldText.replace(/\n$/, '').split('\n')
  const newLines = newText.replace(/\n$/, '').split('\n')
  // Empty old → pure insert; empty new → pure delete
  if (!oldText && newText) {
    return newLines.map((text, i) => ({
      kind: 'insert' as const,
      newNo: startLine + i,
      text,
    }))
  }
  if (oldText && !newText) {
    return oldLines.map((text, i) => ({
      kind: 'delete' as const,
      oldNo: startLine + i,
      text,
    }))
  }
  const ops = diffLines(oldLines, newLines)
  const oldNos: number[] = new Array(ops.length)
  const newNos: number[] = new Array(ops.length)
  let o = startLine
  let n = startLine
  const ranges: Array<{ start: number; end: number }> = []
  for (let i = 0; i < ops.length; i++) {
    oldNos[i] = o
    newNos[i] = n
    const op = ops[i]
    if (op.type === 'equal') {
      o++
      n++
    } else if (op.type === 'delete') {
      o++
    } else {
      n++
    }
    if (op.type !== 'equal') {
      const start = Math.max(0, i - DIFF_CONTEXT_LINES)
      const end = Math.min(ops.length, i + DIFF_CONTEXT_LINES + 1)
      const prev = ranges[ranges.length - 1]
      if (prev && start <= prev.end) prev.end = Math.max(prev.end, end)
      else ranges.push({ start, end })
    }
  }
  if (ranges.length === 0) {
    const out: DiffLine[] = [
      { kind: 'header', text: `@@ -${startLine},${oldLines.length} +${startLine},${newLines.length} @@` },
    ]
    for (let i = 0; i < ops.length; i++) {
      out.push({ kind: 'equal', oldNo: oldNos[i], newNo: newNos[i], text: ops[i].line })
    }
    return out
  }

  const out: DiffLine[] = []
  for (let idx = 0; idx < ranges.length; idx++) {
    const r = ranges[idx]
    if (idx > 0) {
      const skipped = r.start - ranges[idx - 1].end
      if (skipped > 0) {
        out.push({
          kind: 'gap',
          text: skipped === 1 ? '… 1 unchanged line' : `… ${skipped} unchanged lines`,
        })
      }
    }
    let oldCount = 0
    let newCount = 0
    for (let i = r.start; i < r.end; i++) {
      const t = ops[i].type
      if (t !== 'insert') oldCount++
      if (t !== 'delete') newCount++
    }
    out.push({
      kind: 'header',
      text: `@@ -${oldNos[r.start]},${oldCount} +${newNos[r.start]},${newCount} @@`,
    })
    for (let i = r.start; i < r.end; i++) {
      const op = ops[i]
      if (op.type === 'equal') {
        out.push({ kind: 'equal', oldNo: oldNos[i], newNo: newNos[i], text: op.line })
      } else if (op.type === 'delete') {
        out.push({ kind: 'delete', oldNo: oldNos[i], text: op.line })
      } else {
        out.push({ kind: 'insert', newNo: newNos[i], text: op.line })
      }
    }
  }
  return out
}

type DiffOp = { type: 'equal' | 'insert' | 'delete'; line: string }

/** Line diff using common prefix/suffix trimming + Myers shortest edit script. */
function diffLines(a: string[], b: string[]): DiffOp[] {
  const m = a.length
  const n = b.length
  let prefix = 0
  while (prefix < m && prefix < n && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (suffix < m - prefix && suffix < n - prefix && a[m - 1 - suffix] === b[n - 1 - suffix]) suffix++

  const midA = a.slice(prefix, m - suffix)
  const midB = b.slice(prefix, n - suffix)
  let middle: DiffOp[]
  if (midA.length === 0) {
    middle = midB.map((line) => ({ type: 'insert' as const, line }))
  } else if (midB.length === 0) {
    middle = midA.map((line) => ({ type: 'delete' as const, line }))
  } else {
    middle = myersDiffLines(midA, midB)
  }

  const ops: DiffOp[] = []
  for (let i = 0; i < prefix; i++) ops.push({ type: 'equal', line: a[i] })
  for (const op of middle) ops.push(op)
  for (let i = m - suffix; i < m; i++) ops.push({ type: 'equal', line: a[i] })
  return ops
}

function myersDiffLines(a: string[], b: string[]): DiffOp[] {
  const n = a.length
  const m = b.length
  const maxD = Math.min(n + m, MYERS_MAX_D)
  const offset = maxD
  const v = new Int32Array(2 * maxD + 1)
  const trace: Int32Array[] = []

  let foundD = -1
  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice(offset - d, offset + d + 1))
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
        x = v[offset + k + 1]
      } else {
        x = v[offset + k - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[offset + k] = x
      if (x >= n && y >= m) {
        foundD = d
        break
      }
    }
    if (foundD >= 0) break
  }

  if (foundD < 0) {
    const out: DiffOp[] = []
    for (const line of a) out.push({ type: 'delete', line })
    for (const line of b) out.push({ type: 'insert', line })
    return out
  }

  const rev: DiffOp[] = []
  let x = n
  let y = m
  for (let d = foundD; d > 0; d--) {
    const prev = trace[d]
    const k = x - y
    let prevK: number
    if (k === -d || (k !== d && prev[k - 1 + d] < prev[k + 1 + d])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = prev[prevK + d]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      x--
      y--
      rev.push({ type: 'equal', line: a[x] })
    }
    if (x === prevX) {
      y--
      rev.push({ type: 'insert', line: b[y] })
    } else {
      x--
      rev.push({ type: 'delete', line: a[x] })
    }
  }
  while (x > 0 && y > 0) {
    x--
    y--
    rev.push({ type: 'equal', line: a[x] })
  }
  rev.reverse()
  return rev
}
