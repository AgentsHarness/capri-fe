import { describe, expect, it } from 'vitest'
import { extractToolDetail } from './toolDetail'
import { toolHeaderExtra } from './toolHeaderExtra'
import { toolHasExpandableBody } from './entryState'

const content = (text: string) => [{ type: 'content', content: { type: 'text', text } }]

describe('命令工具卡', () => {
  it('历史中的 Codex 字符串输出可展开，实时正文优先于过时的字符串', () => {
    const tool = { kind: 'execute', title: 'pwd', status: 'completed', rawOutput: '/tmp/old' }
    expect(toolHasExpandableBody(tool)).toBe(true)
    expect(extractToolDetail(tool)).toMatchObject({ command: 'pwd', output: '/tmp/old' })
    expect(extractToolDetail({ ...tool, content: content('/tmp/new') })).toMatchObject({ output: '/tmp/new' })
  })

  it('命令失败同时保留输出、退出码、耗时与截断提示，不虚构 DSH 退出码', () => {
    const tool = { kind: 'execute', toolFormat: 'command.v1', status: 'failed', rawInput: { command: 'check' },
      rawOutput: { exitCode: 8, durationMs: 65, truncated: true }, content: content('details') }
    expect(extractToolDetail(tool)).toMatchObject({ command: 'check', output: 'details', error: 'exit code 8' })
    expect(toolHeaderExtra(tool, 'execute', true)?.suffix).toBe(' (exit code 8) · 65ms · 已截断')
    expect(extractToolDetail({ ...tool, rawOutput: {}, status: 'completed' })).toMatchObject({ output: 'details', exitCode: undefined })
    expect(toolHeaderExtra({ ...tool, toolFormat: 'unrecognized' }, 'execute', true)?.suffix).toBe(' (exit code 8)')
  })

  it('没有进程输出时也能分辨拒绝和取消', () => {
    const tool = { kind: 'execute', toolFormat: 'command.v1', status: 'failed', title: 'pwd' }
    expect(extractToolDetail({ ...tool, rawOutput: { declined: true } })).toMatchObject({ error: '已拒绝' })
    expect(extractToolDetail({ ...tool, rawOutput: { cancelled: true } })).toMatchObject({ error: '已取消' })
  })
})

describe('文件工具卡', () => {
  const patch = [
    '--- /src/a b', '+++ /src/a b', '@@ -3,2 +4,2 @@', ' line', '-old', '+new',
    '@@ -16 +22 @@', '--- literal', '+++ literal',
    '--- /dev/null', '+++ /src/new file', '@@ -0,0 +1,1 @@', '+fresh',
    '--- /src/removed', '+++ /dev/null', '@@ -1,1 +0,0 @@', '-gone',
  ].join('\n')
  const tool = { kind: 'edit', status: 'completed', toolFormat: 'patch.v1', rawInput: { path: '/src/a b' }, content: content(patch) }
  it('跨文件和多个 hunk 分别重置行号，行内容与文件头相似时仍计入改动', () => {
    const result = extractToolDetail(tool)
    if (result.kind !== 'edit') throw new Error('expected edit')
    expect(result.insertions).toBe(3)
    expect(result.deletions).toBe(3)
    expect(result.fileCount).toBe(3)
    expect(result.files).toMatchObject([
      { path: '/src/a b', changeType: 'modify', insertions: 2, deletions: 2 },
      { path: '/src/new file', changeType: 'add', insertions: 1, deletions: 0 },
      { path: '/src/removed', changeType: 'delete', insertions: 0, deletions: 1 },
    ])
    expect(result.files?.flatMap(file => file.lines)).toEqual([
      { kind: 'equal', text: 'line', oldNo: 3, newNo: 4 },
      { kind: 'delete', text: 'old', oldNo: 4 },
      { kind: 'insert', text: 'new', newNo: 5 },
      { kind: 'gap', text: '…' },
      { kind: 'delete', text: '-- literal', oldNo: 16 },
      { kind: 'insert', text: '++ literal', newNo: 22 },
      { kind: 'insert', text: 'fresh', newNo: 1 },
      { kind: 'delete', text: 'gone', oldNo: 1 },
    ])
    expect(toolHasExpandableBody(tool)).toBe(true)
    expect(toolHeaderExtra(tool, 'edit', false)).toMatchObject({ target: '3 files', suffix: ' (+3/−3)' })
    expect(extractToolDetail({ ...tool, toolFormat: 'unrecognized' })).toMatchObject({ lines: [], insertions: 0 })
  })
  it('同一路径的多个块合为一个文件，纯移动可展开，裸 hunk 保留正文', () => {
    const move = '--- /src/old name\n+++ /src/new name\n'
    const one = '--- a/t.txt\told\n+++ b/t.txt\tnew\n@@ -1 +1 @@\n-x\n+y\n'
    expect(extractToolDetail({ ...tool, content: content(move + one + one) })).toMatchObject({
      fileCount: 2, files: [
        { path: '/src/new name', oldPath: '/src/old name', changeType: 'rename', lines: [] },
        { path: 't.txt', insertions: 2, deletions: 2 },
      ],
    })
    expect(toolHasExpandableBody({ ...tool, content: content(move) })).toBe(true)
    expect(extractToolDetail({ ...tool, content: content('@@ -0,0 +9 @@\n+one') })).toMatchObject({
      lines: [{ kind: 'insert', newNo: 9, text: 'one' }],
    })
  })
  it('lite 保留统计，拒绝时不将补丁误报为已生效', () => {
    const lite = { ...tool, content: undefined, rawOutput: { fileCount: 3, insertions: 3, deletions: 2 } }
    expect(toolHeaderExtra(lite, 'edit', false, [], { surface: 'collapsed' }))
      .toMatchObject({ target: '3 files', suffix: ' (+3/−2)' })
    expect(toolHeaderExtra(lite, 'edit', false, [], { surface: 'fullscreen' })?.target).toBe('3 files (+3/−2)')
    expect(extractToolDetail({ ...tool, content: [{ omitted: 620 }], rawOutput: { insertions: 3, deletions: 2 } }))
      .toMatchObject({ lines: [], insertions: 3, deletions: 2 })
    expect(extractToolDetail({ ...tool, status: 'failed', rawOutput: { declined: true } }))
      .toMatchObject({ error: '已拒绝', lines: [], insertions: 0, deletions: 0 })
  })
})

describe('DSH 文件文本回执', () => {
  const tool = { runtimeId: 'dsh', toolFormat: 'dsh.file.v1', status: 'completed', rawInput: { file_path: 'fixture.txt' } }
  const receipt = (body: string) => content(`<path>/tmp/fixture.txt</path>\n<type>file</type>\n<content>\n${body}\n</content>`)

  it('读取时保留缩进和实际起止行，兼容尚未附带格式的历史', () => {
    const read = { ...tool, kind: 'read', content: receipt('7:   a\n8: b\n\n(End of file - total 8 lines)') }
    for (const toolFormat of [read.toolFormat, undefined]) {
      expect(extractToolDetail({ ...read, toolFormat })).toMatchObject({
        path: 'fixture.txt', content: '  a\nb', lineStart: 7, lineEnd: 8, totalLines: 8,
      })
    }
    expect(extractToolDetail({ ...read, content: receipt('7: a\n9: b') })).toMatchObject({ content: '7: a\n9: b' })
    expect(extractToolDetail({ ...read, toolFormat: 'unknown' })).toMatchObject({ content: undefined })
  })

  it('写入完成只展示回执和写入内容，缺失旧文件时不猜测增删行数', () => {
    const write = { ...tool, kind: 'write', rawInput: { ...tool.rawInput, content: 'created line' }, content: receipt('Created file') }
    expect(extractToolDetail(write)).toMatchObject({ path: 'fixture.txt', output: 'Created file\ncreated line', lines: [], insertions: 0 })
    expect(toolHasExpandableBody(write)).toBe(true)
    expect(toolHasExpandableBody({ ...write, status: 'in_progress' })).toBe(false)
    expect(extractToolDetail({ ...write, status: 'failed', rawOutput: { declined: true } })).toMatchObject({ error: '已拒绝', lines: [] })
  })

  it('确认替换后展示局部片段，不推断绝对行号，已有 ACP diff 和裁剪标记优先', () => {
    const edit = { ...tool, kind: 'edit', rawInput: { ...tool.rawInput, old_string: 'old', new_string: 'new' },
      content: content('The file /tmp/fixture.txt has been updated successfully.') }
    expect(extractToolDetail(edit)).toMatchObject({ lines: [{ kind: 'delete', text: 'old' }, { kind: 'insert', text: 'new' }] })
    const detail = extractToolDetail(edit)
    if (detail.kind !== 'edit') throw new Error('expected edit')
    expect(detail.lines[0].oldNo).toBeUndefined()
    expect(extractToolDetail({ ...edit, content: [...edit.content, { type: 'diff', oldText: '', newText: 'actual' }] }))
      .toMatchObject({ lines: [{ kind: 'insert', text: 'actual' }] })
    expect(extractToolDetail({ ...edit, content: [{ omitted: 130 }] })).toMatchObject({ lines: [], output: undefined })
  })
})
