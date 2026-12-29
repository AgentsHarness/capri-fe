import { describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { ToolCall } from '../../api/types'
import { transport } from '../../api/client'
import { useChatStore } from '../../store/chat'
import { ToolDetail } from './ToolDetail'

/** 最小 ToolCall 构造器（同 scrollback/toolDetail.test.ts 约定）。 */
function tc(
  over: Partial<ToolCall> & {
    rawInput?: Record<string, unknown>
    rawOutput?: unknown
  },
): ToolCall {
  const { rawInput, rawOutput, ...rest } = over
  return { id: 't1', title: '', kind: '', ...rest, rawInput, rawOutput } as ToolCall
}

function renderDetail(
  over: Parameters<typeof tc>[0],
  kindName?: string,
  props: Partial<{
    full: boolean
    mergedRaws: ToolCall[]
    className: string
    onLoad: () => void
    loadState: 'loading' | 'error' | 'filled'
  }> = {},
) {
  return render(
    <ToolDetail
      raw={tc(over)}
      kindName={kindName}
      full={props.full}
      mergedRaws={props.mergedRaws}
      className={props.className}
      onLoad={props.onLoad}
      loadState={props.loadState}
    />,
  )
}

describe('ToolDetail — execute', () => {
  it('命令行 + stdout 截断窗口（head 2 / tail 3 + 省略行）', () => {
    const rawOutput = {
      Bash: { output: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n'), exit_code: 0 },
    }
    const { container } = renderDetail(
      { rawInput: { command: 'ls -la', description: 'list files' }, rawOutput },
      'execute',
    )
    // description 作为 $ 命令行出现条件（展示的是 command 本身）
    expect(container.textContent).toContain('ls -la')
    expect(container.textContent).toContain('… +3 lines')
    for (const line of ['a', 'b', 'f', 'g', 'h']) expect(container.textContent).toContain(line)
    expect(container.textContent).not.toContain('\nc\n')
  })

  it('full 模式不截断', () => {
    const rawOutput = { Bash: { output: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].join('\n') } }
    const { container } = renderDetail(
      { rawInput: { command: 'x' }, rawOutput },
      'execute',
      { full: true },
    )
    expect(container.textContent).toContain('h')
    expect(container.textContent).not.toContain('… +')
  })

  it('仅 error → error 行；error + output → 只渲染输出（TUI：有输出不追加错误行）', () => {
    const { container } = renderDetail(
      { rawInput: { command: 'ls' }, rawOutput: { Bash: { exit_code: 2 } } },
      'execute',
    )
    expect(container.textContent).toContain('exit code 2')
    expect(container.querySelector('[style*="accent-error"]')).not.toBeNull()

    const { container: c2 } = renderDetail(
      { rawInput: { command: 'ls' }, rawOutput: { Bash: { exit_code: 2, output: 'partial' } } },
      'execute',
    )
    expect(c2.textContent).toContain('partial')
    expect(c2.textContent).not.toContain('exit code 2')
    expect(c2.querySelector('[style*="accent-error"]')).toBeNull()
  })

  it('命令行按 bash 上色，同一段文本出现在 stdout 时不上色', async () => {
    const command = 'echo "hi" # note'
    const { container } = renderDetail(
      {
        rawInput: { command, description: 'say hi' },
        rawOutput: { Bash: { output: command, exit_code: 0 } },
      },
      'execute',
    )
    const panel = container.querySelector('.bg-gn-bg-dark')
    expect(panel?.textContent).toContain(command)
    expect(panel?.querySelector('[style*="--color-gn-"]')).toBeNull()
    expect(container.textContent).toContain(command)

    await waitFor(() => {
      expect(container.querySelector('[style*="--color-gn-green"]')?.textContent).toBe('"hi"')
      expect(container.querySelector('[style*="--color-gn-muted"]')?.textContent).toBe('# note')
      expect(
        [...container.querySelectorAll('[style*="--color-gn-cyan"]')].map((el) => el.textContent),
      ).toContain('echo')
    })
  })

  it('外部命令和 flag 上色，stdout 不上色', async () => {
    const command = 'git status -s'
    const { container } = renderDetail(
      {
        rawInput: { command, description: 'st' },
        rawOutput: { Bash: { output: command, exit_code: 0 } },
      },
      'execute',
    )
    expect(container.textContent).toContain(command)
    await waitFor(() => {
      expect(
        [...container.querySelectorAll('[style*="--color-gn-blue"]')].map((el) => el.textContent),
      ).toEqual(expect.arrayContaining(['git', 'status']))
      expect(container.querySelector('[style*="--color-gn-teal"]')?.textContent).toBe('-s')
    })
    expect(container.querySelector('.bg-gn-bg-dark')?.querySelector('[style*="--color-gn-"]')).toBeNull()
  })
})

describe('ToolDetail — read', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `line${i}`)

  it('行号 gutter + 首尾截断；full 显示全部', () => {
    const rawOutput = { Read: { FileContent: { content: lines.join('\n'), total_lines: 12 } } }
    const { container } = renderDetail({ rawInput: { path: 'a.ts' }, rawOutput }, 'read')
    expect(container.textContent).toContain('… +4 lines')
    expect(container.textContent).toContain('1') // gutter 从 lineStart(1) 起
    expect(container.textContent).toContain('line11')
    expect(container.textContent).not.toContain('line5')

    const { container: c2 } = renderDetail(
      { rawInput: { path: 'a.ts' }, rawOutput },
      'read',
      { full: true },
    )
    expect(c2.textContent).toContain('line5')
    expect(c2.textContent).not.toContain('… +')
  })

  it('显示读取错误，等待结果、空文件和 PDF 只显示行头', () => {
    const { container } = renderDetail(
      { rawInput: { path: 'a' }, rawOutput: { Read: { NotFound: 'no such file' } } },
      'read',
    )
    expect(container.textContent).toContain('no such file')

    const { container: c2 } = renderDetail(
      { rawInput: { path: 'a' }, rawOutput: { Read: { FileContent: { content: '' } } } },
      'read',
    )
    expect(c2.textContent).not.toContain('(empty)')

    const { container: c3 } = renderDetail({ status: 'in_progress', rawInput: { path: 'a' } }, 'read')
    expect(c3.textContent).toBe('')

    const { container: c4 } = renderDetail(
      { rawInput: { path: 'a.pdf' }, rawOutput: { Read: { Pdf: { data: 'x' } } } },
      'read',
    )
    expect(c4.textContent).not.toContain('(pdf)')
    expect(c4.textContent).not.toContain('pages')
  })

  it('agy read_file 返回二进制图片占位文字时按工作区图片加载渲染', async () => {
    const initial = useChatStore.getState()
    const path = '/Users/benin/.gemini/antigravity-cli/brain/s1/scratch/rendered_page_1.png'
    const raw = {
      kind: 'read',
      mediaMime: 'image/png',
      name: 'read_file',
      status: 'completed',
      title: 'File ../.gemini/antigravity-cli/brain/s1/scratch/rendered_page_1.png',
      locations: [{ path }],
      rawInput: { Path: path, ImageOptions: { MediaResolution: 'high' } },
      rawOutput: 'Showing binary file of type image/png (MediaResolution=high)',
      content: [{ type: 'content', content: { type: 'text', text: 'Showing binary file of type image/png (MediaResolution=high)' } }],
    }
    useChatStore.setState({
      hostId: 'h1', selectedHostId: 'h1', runtimeHost: 'h1', sessionId: 's1', cwd: '/project',
      workspace: { version: 1, filePreview: true, dirs: true, pathSearch: true, contentSearch: true,
        mkdir: false, gitRead: false, gitWrite: false, gitSync: false, worktree: false },
    })
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:agy-image')
    const read = vi.spyOn(transport, 'workspaceFile').mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
    try {
      const view = render(<ToolDetail raw={raw} />)
      expect((await screen.findByRole('img')).getAttribute('src')).toBe('blob:agy-image')
      expect(view.container.textContent).not.toContain('Showing binary file')
      expect(read).toHaveBeenCalledExactlyOnceWith(
        { hostId: 'h1', sessionId: 's1', cwd: '/project', path, imageOnly: true },
        expect.any(AbortSignal),
      )
    } finally {
      cleanup()
      useChatStore.setState(initial, true)
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('Codex imageView 只返回路径时读取当前会话图片，内嵌和裁剪中的结果不读磁盘', async () => {
    const initial = useChatStore.getState()
    const path = '/tmp/out #1%.png'
    const raw = { kind: 'read', runtimeId: 'codex', status: 'completed', title: 'imageView', rawInput: { path } }
    useChatStore.setState({
      hostId: 'h1', selectedHostId: 'h1', runtimeHost: 'h1', sessionId: 's1', cwd: '/project',
      workspace: { version: 1, filePreview: true, dirs: true, pathSearch: true, contentSearch: true,
        mkdir: false, gitRead: false, gitWrite: false, gitSync: false, worktree: false },
    })
    vi.stubGlobal('IntersectionObserver', undefined)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:image')
    const read = vi.spyOn(transport, 'workspaceFile').mockResolvedValue(new Blob(['png'], { type: 'image/png' }))
    try {
      const view = render(<ToolDetail raw={{ ...raw, content: [{ type: 'image', mimeType: 'image/png', data: 'aGk=' }] }} />)
      expect(view.container.querySelector('img')?.src).toBe('data:image/png;base64,aGk=')
      view.rerender(<ToolDetail raw={{ ...raw, _meta: { lite: { omitted: 1000 } } }} />)
      expect(read).not.toHaveBeenCalled()
      view.rerender(<ToolDetail raw={raw} />)
      expect((await screen.findByRole('img')).getAttribute('src')).toBe('blob:image')
      expect(read).toHaveBeenCalledExactlyOnceWith({ hostId: 'h1', sessionId: 's1', cwd: '/project', path, imageOnly: true }, expect.any(AbortSignal))
    } finally {
      cleanup()
      useChatStore.setState(initial, true)
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
    }
  })

  it('ACP 单独返回图片块时只展示图片，混合输出保留文字', () => {
    const image = { type: 'content', content: { type: 'image', data: 'aGk=', mimeType: 'image/png' } }
    const raw = { kind: 'read', status: 'completed', rawInput: { path: 'a.png' }, content: [image] }
    const { container, rerender } = render(<ToolDetail raw={raw} />)
    expect(container.textContent).toBe('')
    expect(container.querySelectorAll('img')).toHaveLength(1)
    expect(container.querySelector('img')?.src).toBe('data:image/png;base64,aGk=')
    rerender(<ToolDetail raw={{ ...raw, content: [{ type: 'text', text: 'caption' }, image] }} />)
    expect(container.textContent).toContain('caption')
    expect(container.querySelectorAll('img')).toHaveLength(1)
  })

  it('图片 base64 内容 → 渲染 <img>，点击放大预览', () => {
    // 1x1 PNG，真实 base64，长度足以通过 readImageSrc 校验
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const { container } = renderDetail(
      {
        rawInput: { path: 'a.png' },
        rawOutput: { Read: { ImageContent: { data: png, mime_type: 'image/png' } } },
      },
      'read',
    )
    const img = container.querySelector('img')
    expect(img).not.toBeNull()
    expect(img!.getAttribute('src')).toBe(`data:image/png;base64,${png}`)
    expect(container.textContent).not.toContain('(image)')
    fireEvent.click(img!)
    const dialog = screen.getByRole('dialog', { name: '图片预览 1/1' })
    expect(dialog.querySelector('img')!.getAttribute('src')).toBe(
      `data:image/png;base64,${png}`,
    )
  })

  it('图片内容缺失/无效 → 正文不再渲染 (image) 占位（只在行头后缀显示）', () => {
    const { container } = renderDetail(
      { rawInput: { path: 'a.png' }, rawOutput: { Read: { ImageContent: {} } } },
      'read',
    )
    expect(container.textContent).not.toContain('(image)')
    expect(container.querySelector('img')).toBeNull()
  })

  it('full + 超长内容分页：显示 200 行 + 加载更多按钮', () => {
    const big = Array.from({ length: 250 }, (_, i) => `row${i}`).join('\n')
    const rawOutput = { Read: { FileContent: { content: big, total_lines: 250 } } }
    const { container } = renderDetail(
      { rawInput: { path: 'big.txt' }, rawOutput },
      'read',
      { full: true },
    )
    expect(container.textContent).toContain('row0')
    expect(container.textContent).not.toContain('row249')
    fireEvent.click(screen.getByRole('button', { name: /\+50 lines/ }))
    expect(container.textContent).toContain('row249')
  })
})

describe('ToolDetail — edit', () => {
  const editsApplied = {
    SearchReplace: {
      EditsApplied: {
        details: [
          { old_string: 'a', new_string: 'b', new_line: 3 },
          { old_string: 'c', new_string: '', start_line: 5 },
        ],
      },
    },
  }

  it('结构化 diff：diffstat + 行内容；@@ hunk 头行不上屏（TUI 只在补丁文本里有 @@）', () => {
    const { container } = renderDetail(
      { title: 'EditFile: /src/x.ts', rawInput: { path: '/src/x.ts' }, rawOutput: editsApplied },
      'edit',
    )
    expect(container.textContent).toMatch(/\+1/)
    expect(container.textContent).toContain('a')
    expect(container.textContent).toContain('b')
    const rows = Array.from(container.querySelectorAll('div')).map((d) => d.textContent)
    expect(rows.some((t) => t?.includes('@@'))).toBe(false)
  })

  it('合并 extra hunks（mergedRaws）中间分隔带不变行数（TUI hunk_gap_lines）', () => {
    const second = tc({
      title: 'EditFile: /src/x.ts',
      rawInput: { path: '/src/x.ts' },
      rawOutput: {
        SearchReplace: {
          EditsApplied: { details: [{ old_string: 'y', new_string: 'z', new_line: 9 }] },
        },
      },
    })
    const { container } = renderDetail(
      { title: 'EditFile: /src/x.ts', rawInput: { path: '/src/x.ts' }, rawOutput: editsApplied },
      'edit',
      { mergedRaws: [second] },
    )
    expect(container.textContent).toContain('z')
    // 主 detail 最后的新文件行号 3（insert b）→ 第二个 raw 起于 9：间隔 5 行
    const separators = Array.from(container.querySelectorAll('div')).filter(
      (d) => d.textContent === '… 5 unchanged lines',
    )
    expect(separators.length).toBeGreaterThan(0)
  })

  it('error → error 行；无行 → (no diff)', () => {
    const { container } = renderDetail(
      { status: 'failed', rawInput: { path: 'x' }, content: 'no' },
      'edit',
    )
    expect(container.textContent).toContain('no')

    const { container: c2 } = renderDetail(
      { rawInput: { path: 'x' }, rawOutput: { SearchReplace: { EditsApplied: { details: [] } } } },
      'edit',
    )
    expect(c2.textContent).toContain('(no diff)')
  })

  it('超长 diff 行内不截断（TUI Truncated/Expanded 同路径全量渲染）', () => {
    const manyDetails = Array.from({ length: 50 }, (_, i) => ({
      old_string: `old${i}`,
      new_string: `new${i}`,
      new_line: i + 1,
    }))
    const { container } = renderDetail(
      {
        title: 'EditFile: /x.ts',
        rawInput: { path: '/x.ts' },
        rawOutput: { SearchReplace: { EditsApplied: { details: manyDetails } } },
      },
      'edit',
    )
    // 首尾 hunk 都直接可见，没有 head/tail 截断
    expect(container.textContent).toContain('new0')
    expect(container.textContent).toContain('new49')
    expect(container.textContent).not.toContain('… +')
  })
})

describe('ToolDetail — search', () => {
  it('meta 行 + 匹配文件行号', () => {
    const rawOutput = {
      Grep: {
        match_count: 3,
        file_matches: [
          {
            path: 'a.ts',
            matches: [{ line_number: 2, content: 'xx  ' }, { line_number: 7, content: 'yy' }],
          },
        ],
      },
    }
    const { container } = renderDetail({ rawInput: { pattern: 'foo' }, rawOutput }, 'search')
    expect(container.textContent).toContain('mode: pattern')
    expect(container.textContent).toContain('a.ts')
    expect(container.textContent).toContain('2')
    expect(container.textContent).toContain('7')
    expect(container.textContent).toContain('xx') // trailing 空白 trimEnd
    expect(container.textContent).not.toContain('xx  ')
  })

  it('no results / filePaths 列表 / error', () => {
    const { container } = renderDetail({ rawInput: { pattern: 'x' } }, 'search')
    expect(container.textContent).toContain('(no results)')

    const { container: c2 } = renderDetail(
      { rawInput: { query: 'y' }, rawOutput: { grep: { match_count: 2, file_paths: ['b.ts'] } } },
      'search',
    )
    expect(c2.textContent).toContain('b.ts')

    const { container: c3 } = renderDetail({ status: 'failed', rawInput: { pattern: 'x' } }, 'search')
    expect(c3.textContent).toContain('Search failed')
  })
})

describe('ToolDetail — list_dir / fetch / web_search / use_tool / generic', () => {
  it('list_dir：输出 / 空 / 错误；行内展开全量渲染不截断（TUI list_dir.rs）', () => {
    const { container } = renderDetail(
      { rawInput: { target_directory: '/tmp' }, rawOutput: { ListDir: { content: 'a\nb' } } },
      'list_dir',
    )
    expect(container.textContent).toContain('a')
    expect(container.textContent).toContain('b')

    const many = Array.from({ length: 15 }, (_, i) => `entry${i}`).join('\n')
    const { container: cLong } = renderDetail(
      { rawInput: { target_directory: '/tmp' }, rawOutput: { ListDir: { content: many } } },
      'list_dir',
    )
    expect(cLong.textContent).toContain('entry0')
    expect(cLong.textContent).toContain('entry14')
    expect(cLong.textContent).not.toContain('… +')

    const { container: c2 } = renderDetail({ rawInput: { path: '/tmp' } }, 'list_dir')
    expect(c2.textContent).toContain('(empty)')

    const { container: c3 } = renderDetail(
      { status: 'failed', rawInput: { path: '/tmp' } },
      'list_dir',
    )
    expect(c3.textContent).toContain('List directory failed')
  })

  it('fetch：meta + 内容 / 无内容 / 错误', () => {
    const rawOutput = { Fetch: { Ok: { status_code: 200, content_type: 'text/html', bytes: 12 } } }
    const { container } = renderDetail(
      { rawInput: { url: 'https://x.dev' }, rawOutput, content: '<html>' },
      'fetch',
    )
    expect(container.textContent).toContain('status 200 · text/html · 12 B')
    expect(container.textContent).toContain('<html>')

    const { container: c2 } = renderDetail({ rawOutput, content: { type: 'image', data: 'aGk=', mime_type: 'image/png' } }, 'fetch')
    expect(c2.querySelector('img')?.src).toBe('data:image/png;base64,aGk=')
    expect(c2.textContent).toBe('status 200 · text/html · 12 B')

    const { container: c3 } = renderDetail(
      { status: 'failed', rawInput: { url: 'u' } },
      'fetch',
    )
    expect(c3.textContent).toContain('Fetch failed')
  })

  it('web_search：内容 + 编号引用（引用可点击 <a>，带 title）', () => {
    const rawOutput = {
      WebSearch: { content: '结果', citations: ['https://a.dev', 'https://b.dev'] },
    }
    const { container } = renderDetail(
      { rawInput: { query: 'q', variant: 'WebSearch' }, rawOutput },
      'search',
    )
    expect(container.textContent).toContain('结果')
    expect(container.textContent).toContain('1. https://a.dev')
    expect(container.textContent).toContain('2. https://b.dev')
    const links = Array.from(container.querySelectorAll('a'))
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://a.dev', 'https://b.dev'])
    expect(links[0]!.getAttribute('title')).toBe('https://a.dev')
    expect(links[0]!.getAttribute('target')).toBe('_blank')
    expect(links[0]!.getAttribute('rel')).toBe('noreferrer')
  })

  it('use_tool：args KV + output / error；失败时 output 转红 error 不双显', () => {
    const { container } = renderDetail(
      {
        rawInput: { tool_name: 'linear_search', variant: 'UseTool', query: 'x' },
        rawOutput: { MCP: { OkayOutput: 'done' } },
      },
      'mcp',
    )
    expect(container.textContent).toContain('query:')
    expect(container.textContent).toContain('x')
    expect(container.textContent).toContain('done')

    const { container: c2 } = renderDetail(
      { rawInput: { tool_name: 't' }, rawOutput: { MCP: { Err: 'boom' } }, status: 'failed' },
      'use_tool',
    )
    expect(c2.textContent).toContain('boom')
    // 原始输出整体挪进红色 error 行，stdout 正文不再重复出现
    expect(c2.textContent!.split('boom').length - 1).toBe(1)
    expect(c2.querySelector('[style*="accent-error"]')).not.toBeNull()

    // null 参数显示 "null"（TUI Value::Null）
    const { container: c3 } = renderDetail(
      { rawInput: { toolName: 't', tool_input: { channel: null } } },
      'use_tool',
    )
    expect(c3.textContent).toContain('channel:')
    expect(c3.textContent).toContain('null')
  })

  it('ask_user：AskUserQuestion 输出渲染编号问答行', () => {
    const answered =
      'User has answered your questions: "Which framework?"="React", "Why?"="Speed. selected preview: x". You can now continue with the user\'s answers in mind.'
    const { container } = renderDetail({ title: 'AskUserQuestion', content: answered }, 'other')
    expect(container.textContent).toContain('1. Which framework?')
    expect(container.textContent).toContain('React')
    expect(container.textContent).toContain('2. Why?')
    expect(container.textContent).toContain('Speed.')
    expect(container.textContent).not.toContain('selected preview:')

    // 未作答 → (no answer)
    const plan =
      'Questions asked\n- "Deploy where?"\n  (No answer provided)'
    const { container: c2 } = renderDetail({ title: 'AskUserQuestion', content: plan }, 'other')
    expect(c2.textContent).toContain('1. Deploy where?')
    expect(c2.textContent).toContain('(no answer)')
  })

  it('ask_user：包含 rawInput.questions 时结构化展示题目与候选选项，不输出裸 JSON', () => {
    const rawInput = {
      variant: 'AskUserQuestion',
      questions: [
        {
          question: '你想如何进行验证？',
          options: [
            { label: '查看倒计时卡片', description: '观察显示是否准确' },
            { label: '提出新的需求', description: '继续调整逻辑' },
          ],
        },
      ],
    }
    const output =
      'User has answered your questions: "你想如何进行验证？"="查看倒计时卡片". You can now continue with the user\'s answers in mind.'

    const { container } = renderDetail(
      { title: 'ask_user_question', rawInput, content: output },
      'ask_user',
    )
    // 结构化渲染了题目与选项
    expect(container.textContent).toContain('1. 你想如何进行验证？')
    expect(container.textContent).toContain('查看倒计时卡片')
    expect(container.textContent).toContain('观察显示是否准确')
    expect(container.textContent).toContain('提出新的需求')
    expect(container.textContent).toContain('继续调整逻辑')
    expect(container.textContent).toContain('→ 查看倒计时卡片')

    // 绝对不作为裸 JSON 输出在 inputArgs 里
    expect(container.textContent).not.toContain('questions:')
    expect(container.textContent).not.toContain('"options"')
  })

  it('ask_user：用户选择 Other 并填写 user notes 时，醒目展示用户输入内容', () => {
    const rawInput = {
      questions: [
        {
          question: '你想如何进行验证？',
          options: [
            { label: 'Option A' },
            { label: 'Other' },
          ],
        },
      ],
    }
    const output =
      'User has answered your questions: "你想如何进行验证？"="Other" user notes: 先帮我部署一下最新的fe到服务器吧. You can now continue with the user\'s answers in mind.'

    const { container } = renderDetail(
      { title: 'ask_user_question', rawInput, content: output },
      'ask_user',
    )
    expect(container.textContent).toContain('1. 你想如何进行验证？')
    expect(container.textContent).toContain('→ Other')
    expect(container.textContent).toContain('用户输入：')
    expect(container.textContent).toContain('先帮我部署一下最新的fe到服务器吧')
  })

  it('ask_user：取消或超时时展示已取消状态，不打印裸 JSON', () => {
    const rawInput = {
      questions: [
        {
          question: '是否需要现在更新并重启本机 host？',
          options: [{ label: '立即更新' }, { label: '暂不更新' }],
        },
      ],
    }
    const output = 'User declined to answer the questions.'

    const { container } = renderDetail(
      { title: 'ask_user_question', rawInput, content: output },
      'ask_user',
    )
    expect(container.textContent).toContain('1. 是否需要现在更新并重启本机 host？')
    expect(container.textContent).toContain('立即更新')
    expect(container.textContent).toContain('暂不更新')
    expect(container.textContent).toContain('(已取消 / 用户放弃回答)')
    expect(container.textContent).not.toContain('questions:')
  })

  it('generic：inputArgs + (no output) 兜底', () => {
    const { container } = renderDetail({ title: 'MyTool', rawInput: { a: '1' } }, 'custom')
    expect(container.textContent).toContain('a:')
    expect(container.textContent).toContain('1')

    const { container: c2 } = renderDetail({ title: 'EmptyTool' }, 'custom')
    expect(c2.textContent).toContain('(no output)')
  })
})
describe('ToolDetail — lite 裁空正文的占位', () => {
  const cut = {
    kind: 'edit',
    rawInput: { path: 'a.ts' },
    content: [{ type: 'diff', omitted: 4096 }],
    _meta: { lite: { omitted: 4096, fields: ['content'] } },
  }

  it('有补全入口：输出已省略 + [加载]，点击触发 onLoad', () => {
    const onLoad = vi.fn()
    renderDetail(cut, 'edit', { onLoad })
    expect(screen.getByText(/输出已省略/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '[加载]' }))
    expect(onLoad).toHaveBeenCalledTimes(1)
  })

  it('加载中不画按钮；失败换成 [重试]', () => {
    const onLoad = vi.fn()
    const r = renderDetail(cut, 'edit', { onLoad, loadState: 'loading' })
    expect(screen.getByText(/正在加载工具输出/)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()

    r.rerender(
      <ToolDetail raw={tc(cut)} kindName="edit" onLoad={onLoad} loadState="error" />,
    )
    expect(screen.getByText(/工具输出加载失败/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '[重试]' }))
    expect(onLoad).toHaveBeenCalledTimes(1)
  })

  it('没有补全入口：只留省略说明', () => {
    renderDetail(cut, 'edit')
    expect(screen.getByText(/输出已省略/)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })
})

describe('Pi 工具结果', () => {
  it('累积快照增加行数时直接显示新行，无需手动加载下一页', () => {
    const snapshot = (text: string) => tc({
      runtimeId: 'pi', title: 'bash', kind: 'execute', status: 'in_progress',
      rawOutput: {}, content: [{ type: 'content', content: { type: 'text', text } }],
    })
    const { rerender, container } = render(<ToolDetail raw={snapshot('one')} />)
    rerender(<ToolDetail raw={snapshot('one\ntwo\nthree')} />)
    expect(container.textContent).toBe('onetwothree')
    expect(container.querySelector('button')).toBeNull()
  })

  it('读取图片和扩展的混合输出复用放大预览，不重复首张图或打印 base64', () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const image = { type: 'content', content: { type: 'image', mimeType: 'image/png', data: png } }
    const result = tc({ runtimeId: 'pi', title: 'read', kind: 'read', content: [
      { type: 'content', content: { type: 'text', text: 'caption' } }, image, image,
    ], rawOutput: { details: { imageUnsupportedByModel: 'text-only-model' } } })
    const { rerender, container } = render(<ToolDetail raw={result} />)
    expect(container.querySelectorAll('img')).toHaveLength(2)
    expect(container.textContent).toContain('text-only-model')
    expect(container.textContent).not.toContain(png)
    rerender(<ToolDetail raw={{ ...result, title: 'preview', kind: 'other' }} />)
    expect(container.textContent).toContain('caption')
    expect(container.querySelectorAll('img')).toHaveLength(2)
    fireEvent.click(container.querySelector('img')!)
    expect(screen.getByRole('dialog').querySelector('img')?.getAttribute('src')).toBe(`data:image/png;base64,${png}`)
  })
})
