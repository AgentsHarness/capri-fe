// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { ToolCall } from '../api/types/tools'
import { mergeToolCall } from '../store/chat/tools'
import { toolHasExpandableBody } from './entryState'
import { toolResultNote } from './toolResult'
import { extractToolDetail, toolBodyStillOwed } from './toolDetail'
import { toolHeaderExtra } from './toolHeaderExtra'

const content = (text: string) => [{ type: 'content', content: { type: 'text', text } }]
function pi(title: string, kind: string, fields: ToolCall = {}): ToolCall {
  return { runtimeId: 'pi', title, kind, status: 'completed', ...fields }
}

describe('Pi tool calls', () => {
  it('replaces cumulative bash previews, keeps the command and uses the terminal exit status', () => {
    const start = pi('bash', 'execute', { rawInput: { command: 'check' }, status: 'in_progress' })
    const first = mergeToolCall(start, { content: content('one'), rawOutput: {} })
    const next = mergeToolCall(first, { content: content('one\ntwo'), rawOutput: { truncated: true } })
    expect(extractToolDetail(next)).toMatchObject({ command: 'check', output: 'one\ntwo' })
    const failed = mergeToolCall(next, {
      status: 'failed', content: content('error'), rawOutput: { exitCode: 7, durationMs: 720 },
    })
    expect(extractToolDetail(failed)).toMatchObject({ output: 'error', exitCode: 7, error: 'exit code 7' })
    expect(extractToolDetail({ ...failed, rawOutput: { cancelled: true, output: 'partial' } })).toMatchObject({ output: 'partial', error: '已取消' })
    expect(toolHeaderExtra(failed, 'execute', true)).toMatchObject({ target: 'check', suffix: ' (exit code 7) · 720ms' })
  })

  it('uses one-based offsets, strips only Pi continuation notices and keeps the true file length', () => {
    const read = pi('read', 'read', {
      rawInput: { path: 'src/a.ts', offset: 7, limit: 2 },
      content: content('seven\neight\n\n[10 more lines in file. Use offset=9 to continue.]'),
    })
    expect(extractToolDetail(read)).toMatchObject({ path: 'src/a.ts', lineStart: 7, lineEnd: 8, totalLines: 18, content: 'seven\neight' })
    const cut = pi('read', 'read', {
      locations: [{ path: '/ws/file', line: 5 }], rawOutput: { truncated: true },
      content: content('five\nsix\n\n[Showing lines 5-6 of 99 (50KB limit). Use offset=7 to continue.]'),
    })
    expect(extractToolDetail(cut)).toMatchObject({ path: '/ws/file', lineStart: 5, lineEnd: 6, totalLines: 99, content: 'five\nsix' })
    expect(extractToolDetail({ ...read, runtimeId: 'other' })).toMatchObject({ lineStart: 8 })
    for (const runtimeId of ['east', 'west']) {
      expect(extractToolDetail({ ...read, runtimeId, toolFormat: 'pi.text.v1' })).toEqual(extractToolDetail(read))
    }
    expect(extractToolDetail({ ...read, toolFormat: 'unknown' })).toMatchObject({ lineStart: 8 })
    expect(extractToolDetail({ ...read, status: 'failed', content: content('No such file') })).toMatchObject({ error: 'No such file' })
  })

  it('keeps exact old/new line numbers for disjoint Pi diffs, preserving indentation and blank insertions', () => {
    const edit = pi('edit', 'edit', {
      rawInput: { path: 'x.ts' },
      rawOutput: { details: { diff: '  1 context\n- 2 old\n+ 2   new\n+ 3 \n  3 next\n    ...\n-14 b\n+15 B' } },
      content: [{ type: 'diff', oldText: '', newText: 'do not duplicate' }],
    })
    expect(extractToolDetail(edit)).toMatchObject({
      path: 'x.ts', insertions: 3, deletions: 2,
      lines: [
        { kind: 'equal', newNo: 1 }, { kind: 'delete', oldNo: 2 },
        { kind: 'insert', newNo: 2, text: '  new' }, { kind: 'insert', newNo: 3, text: '' },
        { kind: 'equal', oldNo: 3, newNo: 4 }, { kind: 'gap' },
        { kind: 'delete', oldNo: 14 }, { kind: 'insert', newNo: 15 },
      ],
    })
    expect(extractToolDetail({ ...edit, status: 'failed', content: content('cannot match') })).toMatchObject({
      lines: [], insertions: 0, deletions: 0, error: 'cannot match',
    })
  })

  it('uses the shared ACP diff path for edits[] fallback and accounts for clipped writes', () => {
    const edit = pi('edit', 'edit', { content: [
      { type: 'diff', oldText: 'same\nold', newText: 'same\nnew', newLine: 4 },
      { type: 'diff', oldText: 'gone', newText: '' },
    ] })
    expect(extractToolDetail(edit)).toMatchObject({ insertions: 1, deletions: 2 })
    const write = pi('write', 'write', {
      rawOutput: { insertions: 300, truncated: true },
      content: [{ type: 'diff', oldText: '', newText: 'only the first line' }],
    })
    expect(extractToolDetail(write)).toMatchObject({ creating: true, insertions: 300, deletions: 0 })
    expect(toolHeaderExtra(edit, 'edit', false, [write])?.suffix).toContain('+301/−2')
  })

  it('groups grep matches without counting context lines, paths with colons, or truncation notices twice', () => {
    const grep = pi('grep', 'search', {
      rawInput: { pattern: 'ID', glob: '*.ts', ignoreCase: true },
      rawOutput: { truncated: true, details: { matchLimitReached: 2 } },
      content: content('a-1.ts-7- before\na-1.ts:8:   id:2: text\nC:/b.ts:11: ID\n\n[2 matches limit reached]'),
    })
    expect(extractToolDetail(grep)).toMatchObject({
      matchCount: 2, fileCount: 2, pattern: 'ID', glob: '*.ts', caseInsensitive: true,
      fileMatches: [
        { path: 'a-1.ts', matches: [{ lineNumber: 7, context: true }, { lineNumber: 8, content: '  id:2: text' }] },
        { path: 'C:/b.ts', matches: [{ lineNumber: 11, content: 'ID' }] },
      ],
    })
    expect(extractToolDetail({ ...grep, content: content('No matches found') })).toMatchObject({ matchCount: 0, filePaths: [] })
    expect(toolHeaderExtra({ ...grep, status: 'in_progress', content: undefined, rawOutput: {} }, 'search', false)?.suffix).toBeUndefined()
  })

  it('find uses file mode; ls drops the limit notice; errors remain expandable', () => {
    const find = pi('find', 'search', { rawInput: { pattern: '*.go' }, content: content('a.go\ndir/b.go') })
    expect(extractToolDetail(find)).toMatchObject({ outputMode: 'files', fileCount: 2, filePaths: ['a.go', 'dir/b.go'] })
    expect(extractToolDetail({ ...find, content: content('No files found matching pattern') })).toMatchObject({ fileCount: 0 })
    const ls = pi('ls', 'list_dir', { rawOutput: { truncated: true }, content: content('a/\nb\n\n[2 entries limit reached]') })
    expect(extractToolDetail(ls)).toMatchObject({ path: '.', output: 'a/\nb', entryCount: 2 })
    expect(extractToolDetail({ ...ls, content: content('(empty directory)') })).toMatchObject({ entryCount: 0 })
    const failed = { ...ls, status: 'failed', content: content('not a directory') }
    expect(toolHasExpandableBody(failed)).toBe(true)
    expect(extractToolDetail(failed)).toMatchObject({ error: 'not a directory' })
  })

  it('keeps lite summaries without treating metadata as a complete tool body', () => {
    const lite = { _meta: { lite: { omitted: 100 } } }
    const grep = pi('grep', 'search', { ...lite, rawOutput: { matchCount: 4, fileCount: 3 } })
    expect(toolBodyStillOwed(grep)).toBe(true)
    expect(toolHeaderExtra(grep, 'search', false)?.suffix).toContain('4 matches in 3 files')
    const ls = pi('ls', 'list_dir', { ...lite, rawOutput: { entryCount: 18 } })
    expect(extractToolDetail(ls)).toMatchObject({ entryCount: 18 })
    const edit = pi('edit', 'edit', { ...lite, rawOutput: { insertions: 5, deletions: 2 } })
    expect(extractToolDetail(edit)).toMatchObject({ insertions: 5, deletions: 2, lines: [] })
    const image = pi('read', 'read', { ...lite, rawOutput: { imageMime: 'image/png' } })
    expect(extractToolDetail(image)).toMatchObject({ media: 'image', imageMime: 'image/png' })
  })

  it('preserves custom details and avoids duplicating Pi full output paths', () => {
    const result = pi('bash', 'execute', { rawOutput: { truncated: true, details: { fullOutputPath: '/tmp/result' } } })
    expect(toolResultNote(result, false)).toContain('/tmp/result')
    expect(toolResultNote({ ...result, content: content('Full output: /tmp/result') }, false)).toBe('')
    const custom = pi('preview', 'other', { rawOutput: { details: { count: 3 } } })
    expect(extractToolDetail(custom)).toMatchObject({ output: expect.stringContaining('"count": 3') })
  })
})
