import { createContext, isValidElement, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { Components, ExtraProps } from 'react-markdown'
import type { Mermaid } from 'mermaid'
import { useActiveTheme } from '../../store/theme'
import { createModuleHook } from '../../hooks/useLazyModule'
import { normalizeMathDelimiters } from '../../lib/mathDelimiters'
import { isPlainParagraph, markStreamTail, splitMarkdownRows, splitMarkdownStream, type MarkdownStream } from '../../lib/streamMarkdown'
import { ZoomableImage } from './ImageLightbox'
import { AssistantFileLink } from './AssistantVideo'
import { AssistantImage } from './AssistantImage'
import { AssistantActionCard } from './AssistantActionCard'
import { SmoothStreamText } from './SmoothStreamText'

const codeClass = 'my-2 overflow-x-auto rounded bg-gn-bg-code px-2.5 py-2 font-mono text-[12.5px] leading-snug text-gn-fg2'

/* ------------------------------------------------------------------------
 * Mermaid diagrams — TUI parity (`◇ mermaid` + `[Open Image] [Copy Source]`,
 * `rendering diagram…` status, source fallback on failure / open fence).
 * ---------------------------------------------------------------------- */

/** Lazy mermaid module handle: only loaded when a closed ```mermaid fence
 *  actually renders, so the ~1MB library never lands in the main bundle. */
let mermaidModule: Promise<Mermaid> | null = null
function loadMermaid(): Promise<Mermaid> {
  mermaidModule ??= import('mermaid').then((m) => m.default)
  return mermaidModule
}

/** Unique per-instance render ids (mermaid rejects duplicate diagram ids). */
let diagramSeq = 0

type MermaidStatus =
  | { kind: 'rendering' }
  | { kind: 'ready'; svg: string }
  | { kind: 'error' }

/** Normalize a mermaid source for comparison (CRLF→LF, drop trailing NLs). */
function normalizeSource(s: string): string {
  return s.replace(/\r\n/g, '\n').replace(/\n+$/, '')
}

/**
 * Bodies of *closed* ```mermaid fences in `source`, in document order.
 *
 * An unterminated fence (mid-stream tail) is never included, so streaming
 * blocks keep showing boxed source until the fence closes — the same rule as
 * the TUI's `MermaidContent` detection. Blockquote-nested fences
 * (`> ```mermaid`) are matched and de-prefixed, like the TUI's clean source.
 */
function closedMermaidBodies(source: string): Set<string> {
  const set = new Set<string>()
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const isOpen = (line: string) =>
    /^[ \t]*(?:>[ \t]*)?```[ \t]*mermaid(?:[ \t].*)?$/i.test(line)
  const isClose = (line: string) => /^[ \t]*(?:>[ \t]*)?```[ \t]*$/.test(line)
  let i = 0
  while (i < lines.length) {
    if (!isOpen(lines[i])) {
      i++
      continue
    }
    const body: string[] = []
    let j = i + 1
    while (j < lines.length && !isClose(lines[j])) {
      body.push(lines[j].replace(/^[ \t]*>[ \t]?/, ''))
      j++
    }
    if (j < lines.length) set.add(normalizeSource(body.join('\n')))
    i = j + 1
  }
  return set
}

/** Plain text of a code node's children (strings only — highlighted blocks
 *  never reach here since rehype-highlight ignores mermaid fences). */
function nodeText(children: ReactNode): string {
  if (Array.isArray(children)) {
    return children.map((c) => (typeof c === 'string' ? c : '')).join('')
  }
  return typeof children === 'string' ? children : ''
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      img.onload = img.onerror = null
      resolve(img)
    }
    img.onerror = () => {
      img.onload = img.onerror = null
      reject(new Error('image load failed'))
    }
    img.src = url
  })
}

function canvasToPngUrl(canvas: HTMLCanvasElement): Promise<string> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('png encode failed'))
        return
      }
      resolve(URL.createObjectURL(blob))
    }, 'image/png')
  })
}

function downloadUrl(url: string, filename: string) {
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
}

function MermaidDiagram({ source }: { source: string }) {
  const { family, polarity } = useActiveTheme()
  const codex = family.id === 'codex'
  const mermaidTheme = polarity === 'light' ? 'default' : 'dark'
  const [status, setStatus] = useState<MermaidStatus>({ kind: 'rendering' })

  useEffect(() => {
    let cancelled = false
    const id = `gn-mermaid-${++diagramSeq}`
    // 源/主题变了先回到 rendering：否则 status 仍是上一次的 ready，
    // 新图渲染完成前一直显示**上一张图**（且不显示 rendering 提示）。
    setStatus({ kind: 'rendering' })
    void (async () => {
      try {
        const mermaid = await loadMermaid()
        mermaid.initialize({ startOnLoad: false, theme: mermaidTheme })
        const { svg } = await mermaid.render(id, source)
        if (!cancelled) setStatus({ kind: 'ready', svg })
      } catch {
        if (!cancelled) setStatus({ kind: 'error' })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [source, mermaidTheme])

  // Render failure → boxed source fallback (TUI semantics for unsupported
  // diagrams): no diagram, no affordance row.
  if (status.kind === 'error') {
    return (
      <pre className={codeClass}>
        <code className="language-mermaid text-gn-fg2">{source}</code>
      </pre>
    )
  }

  /** [Open Image]: rasterize the rendered SVG to a HiDPI PNG (canvas) and
   *  open it in a new tab; fall back to the raw SVG or a download. */
  const openImage = async () => {
    if (status.kind !== 'ready') return
    const createSvgUrl = () =>
      URL.createObjectURL(new Blob([status.svg], { type: 'image/svg+xml;charset=utf-8' }))
    const svgUrl = createSvgUrl()
    let svgRevoked = false
    const canvas = document.createElement('canvas')
    try {
      const img = await loadImage(svgUrl)
      const scale = 2
      const width = Math.max(1, Math.round(img.naturalWidth * scale))
      const height = Math.max(1, Math.round(img.naturalHeight * scale))
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('canvas 2d context unavailable')
      ctx.fillStyle = getComputedStyle(document.body).backgroundColor || '#141414'
      ctx.fillRect(0, 0, width, height)
      ctx.drawImage(img, 0, 0, width, height)
      URL.revokeObjectURL(svgUrl)
      svgRevoked = true
      const pngUrl = await canvasToPngUrl(canvas)
      const opened = !!window.open(pngUrl, '_blank')
      if (!opened) downloadUrl(pngUrl, 'diagram.png')
      setTimeout(() => URL.revokeObjectURL(pngUrl), opened ? 60_000 : 5_000)
    } catch {
      // PNG pipeline failed — open the raw SVG instead.
      const fallbackUrl = svgRevoked ? createSvgUrl() : svgUrl
      const opened = !!window.open(fallbackUrl, '_blank')
      if (!opened) downloadUrl(fallbackUrl, 'diagram.svg')
      setTimeout(() => URL.revokeObjectURL(fallbackUrl), opened ? 60_000 : 5_000)
      svgRevoked = true
    } finally {
      canvas.width = 0
      canvas.height = 0
      if (!svgRevoked) URL.revokeObjectURL(svgUrl)
    }
  }

  /** [Copy Source]: copy the diagram's mermaid source to the clipboard. */
  const copySource = async () => {
    try {
      await navigator.clipboard.writeText(source)
    } catch {
      // Legacy fallback for non-secure contexts.
      const ta = document.createElement('textarea')
      ta.value = source
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      try {
        document.execCommand('copy')
      } catch {
        /* ignore */
      }
      document.body.removeChild(ta)
    }
  }

  return (
    <div className="gn-mermaid my-2">
      {status.kind === 'ready' ? (
        <div className="overflow-x-auto" dangerouslySetInnerHTML={{ __html: status.svg }} />
      ) : (
        <div className="min-h-[3.25rem] rounded border border-dashed border-gn-prompt-border bg-gn-bg-code/40" />
      )}
      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-ui text-[12px]">
        <span className="text-gn-cyan">{codex ? 'Mermaid' : '◇ mermaid'}</span>
        <button
          type="button"
          disabled={status.kind !== 'ready'}
          onClick={() => {
            void openImage()
          }}
          className="text-gn-blue hover:underline disabled:cursor-default disabled:opacity-40"
        >
          {codex ? '打开图片' : '[Open Image]'}
        </button>
        <button
          type="button"
          onClick={() => {
            void copySource()
          }}
          className="text-gn-blue hover:underline"
        >
          {codex ? '复制源码' : '[Copy Source]'}
        </button>
        {status.kind === 'rendering' && (
          <span className="text-gn-muted">{codex ? '正在渲染图表…' : 'rendering diagram…'}</span>
        )}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------------
 * Markdown body
 * ---------------------------------------------------------------------- */

const rowContainers = {
  ul: ({ children }: { children?: ReactNode }) => (
    <ul className="my-1.5 list-disc pl-5 marker:text-gn-muted">{children}</ul>
  ),
  ol: ({ children, start }: { children?: ReactNode; start?: number }) => (
    <ol start={start} className="my-1.5 list-decimal pl-5 marker:text-gn-muted">{children}</ol>
  ),
  table: ({ children }: { children?: ReactNode }) => (
    <div className="gn-md-table my-2 overflow-x-auto">
      <table className="w-full border-collapse text-[12.5px]">{children}</table>
    </div>
  ),
}

function Paragraph({ children }: { children?: ReactNode }) {
  return <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>
}

const baseComponents: Components = {
  ...rowContainers,
  h1: ({ children }) => (
    <h1 className="mt-3 mb-1.5 text-[1.15em] font-bold text-gn-teal first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-3 mb-1.5 text-[1.08em] font-bold text-gn-blue first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-2.5 mb-1 text-[1.02em] font-bold text-gn-purple first:mt-0">{children}</h3>
  ),
  h4: ({ children }) => (
    <h4 className="mt-2 mb-1 font-bold text-gn-gray first:mt-0">{children}</h4>
  ),
  h5: ({ children }) => (
    <h5 className="mt-2 mb-1 font-bold text-gn-muted first:mt-0">{children}</h5>
  ),
  h6: ({ children }) => (
    <h6 className="mt-2 mb-1 text-gn-gray-dim first:mt-0">{children}</h6>
  ),
  p: Paragraph,
  // TUI 状态栏 URL 预览的最低成本对齐：hover 时 title 显示完整链接地址
  // （TUI 把目标 URL 显示在状态栏，Web 里用原生 tooltip 承担同职）。
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      title={href}
      className="text-gn-link underline decoration-gn-link/40 underline-offset-2 hover:decoration-gn-link"
    >
      {children}
    </a>
  ),
  // Inline markdown images match the conversation's image entries: same
  // rounded/bordered chrome, and clicking opens the shared lightbox.
  img: ({ src, alt }) =>
    typeof src === 'string' ? (
      <ZoomableImage
        src={src}
        alt={alt || ''}
        className="my-1.5 max-w-full rounded border border-gn-prompt-border"
      />
    ) : null,
  strong: ({ children }) => <strong className="font-bold text-gn-fg">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  li: ({ children }) => <li className="my-0.5">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-2 border-l-2 border-gn-muted/50 pl-3 text-gn-muted">{children}</blockquote>
  ),
  hr: () => <hr className="my-3 border-gn-prompt-border" />,
  th: ({ children, style, align }) => (
    <th data-align={style?.textAlign ?? align} className="border border-gn-prompt-border bg-gn-bg-highlight px-2 py-1 text-left font-bold text-gn-blue">
      {children}
    </th>
  ),
  td: ({ children, style, align }) => (
    <td data-align={style?.textAlign ?? align} className="border border-gn-prompt-border px-2 py-1 text-gn-fg2">{children}</td>
  ),
}

type Props = {
  source: string
  workspaceFiles?: boolean
  actionCards?: boolean
  className?: string
  /** 流式输出期间只更新还可能被续写的 Markdown 块。 */
  streaming?: boolean
  /** 流式正文按帧平滑铺开（FE 偏好 streamTextSmooth；静态实例不涉及）。 */
  smoothStream?: boolean
}

// Only the assistant renderers handle local destinations, never as browser URLs.
function assistantUrl(url: string, key: string) {
  if (/^(?:file:|[a-z]:(?:\/|%5c))/i.test(url)) return url
  if (key === 'src' && /^data:image\/(png|jpeg|gif|webp|bmp);base64,/.test(url)) return url
  return defaultUrlTransform(url)
}

/** 解析按短时间窗口合并，文字淡入仍按动画帧推进。 */
const STREAM_INTERVAL_MS = 64
const BLOCKS_PER_BATCH = 8
const REMARK_PLAIN = [remarkGfm]
const REMARK_MATH = [remarkGfm, remarkMath]
// 引用定义也可以位于引用块或列表内。标签里可能有转义的 ]，由 Markdown 解析器判定。
const referenceDefinition = /^(?:[ \t>]|(?:[-+*]|\d{1,9}[.)])[ \t])*\[.+\]:/m

/**
 * Schedule work on an idle frame when available; fall back to rAF.
 * Returns a cancel function (idle id / raf id).
 */
function scheduleIdle(cb: () => void): () => void {
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
    cancelIdleCallback?: (id: number) => void
  }
  if (typeof w.requestIdleCallback === 'function') {
    const id = w.requestIdleCallback(cb, { timeout: 200 })
    return () => w.cancelIdleCallback?.(id)
  }
  const raf = requestAnimationFrame(cb)
  return () => cancelAnimationFrame(raf)
}

// 只有附件需要在收口时切换到预览。用 context 直接通知链接和图片，
// 已完成的文字、代码和公式可以一直复用到收口后。
const Streaming = createContext(false)

function FileLink(props: { href?: string; children?: ReactNode }) {
  return <AssistantFileLink {...props} deferVideo={useContext(Streaming)} />
}

function FileImage(props: { src?: string | Blob; alt?: string }) {
  return useContext(Streaming) ? props.alt : <AssistantImage {...props} />
}

const useKatex = createModuleHook(async () => {
  const [{ default: rehypeKatex }] = await Promise.all([import('rehype-katex'), import('katex/dist/katex.min.css')])
  return { plugin: rehypeKatex }
})

// rehype-highlight 在初始化时注册整套语言，所有块共享同一个转换器。
const useHighlight = createModuleHook(async () => {
  const { default: rehypeHighlight } = await import('rehype-highlight')
  const highlight = rehypeHighlight()
  return { plugin: () => highlight }
})

function FadingText({ children, node }: { children?: ReactNode } & ExtraProps) {
  return typeof children === 'string'
    ? <SmoothStreamText key={node?.position?.start.offset} text={children} enabled />
    : children
}

function unwrap({ children }: { children?: ReactNode }) {
  return children
}

// 每组拥有独立的解析上下文，最终共享同一个列表或表格容器。
const rowComponents = {
  thead: { table: unwrap },
  tbody: { table: unwrap, thead: () => null, tbody: unwrap },
  ul: {
    ul: ({ node, children }) => node?.position?.start.offset === 0
      ? children
      : <rowContainers.ul>{children}</rowContainers.ul>,
  },
  ol: {
    ol: ({ node, children, start }) => node?.position?.start.offset === 0
      ? children
      : <rowContainers.ol start={start}>{children}</rowContainers.ol>,
  },
} satisfies Record<string, Components>

type BlockProps = Pick<Props, 'source' | 'workspaceFiles' | 'actionCards' | 'smoothStream'> & {
  openFence?: boolean
}

type BodyProps = BlockProps & { rows?: keyof typeof rowComponents }

const MarkdownBody = memo(function MarkdownBody(props: BodyProps) {
  if (!props.rows && !props.smoothStream && isPlainParagraph(props.source)) {
    return <Paragraph>{props.source}</Paragraph>
  }
  return <RichMarkdownBody {...props} />
})

function RichMarkdownBody({
  source,
  workspaceFiles,
  actionCards,
  smoothStream,
  openFence,
  rows,
}: BodyProps) {
  // Delimiter normalization runs on the RAW source (before markdown
  // parsing) so `\(…\)` / `\[…\]` / `$$…$$` reach remark-math in canonical
  // `$` form. remark-math keeps math content raw, so backslashes survive
  // without escaping. Mermaid detection keeps using the raw source — the
  // normalizer copies fenced/inline code verbatim, so both views agree.
  const normalized = useMemo(
    () => (/[$\\]/.test(source) ? normalizeMathDelimiters(source) : source),
    [source],
  )
  const dollars = normalized.includes('$')
  const fenced = /```|~~~/.test(source)
  const [katex, loadKatex] = useKatex()
  const [syntax, loadSyntax] = useHighlight()
  const rehypePlugins = useMemo(
    () => [
      ...(smoothStream ? [markStreamTail] : []),
      ...(katex && (dollars || fenced) ? [katex.plugin] : []),
      ...(syntax && fenced && !openFence ? [syntax.plugin] : []),
    ],
    [smoothStream, katex, syntax, dollars, fenced, openFence],
  )
  // 同一篇正文的排版插件陆续就绪时，复用已有图表，避免重新挂载并绘制。
  const closedMermaid = useMemo(
    () => /mermaid/i.test(source) ? closedMermaidBodies(source) : undefined,
    [source],
  )
  const components = useMemo<Components>(() => ({
    ...baseComponents,
    ...(rows && rowComponents[rows]),
    a: workspaceFiles ? FileLink : baseComponents.a,
    img: workspaceFiles ? FileImage : baseComponents.img,
    mark: FadingText,
    code: ({ className, children }) => {
      const classes = className?.split(/\s+/)
      const language = classes?.find(token => token.startsWith('language-'))
      if (language) {
        if (closedMermaid && language.toLowerCase() === 'language-mermaid') {
          const text = nodeText(children)
          if (closedMermaid.has(normalizeSource(text))) return <MermaidDiagram source={text} />
        }
        // 由解析结果触发下载。行内代码和 shell 里的 $ 不会加载 KaTeX，
        // 未闭合的嵌套围栏仍然等到收口才高亮。加载失败时保留代码原文。
        const highlight = !openFence && !classes?.includes('hljs')
        const load = language === 'language-math' ? loadKatex : highlight ? loadSyntax : undefined
        return <code ref={load} className={`${className} text-gn-fg2`}>{children}</code>
      }
      return (
        <code className="rounded bg-gn-bg-code px-1 py-0.5 font-mono text-[12.5px] text-gn-teal">
          {children}
        </code>
      )
    },
    pre: ({ children }) => {
      // MermaidDiagram replaces the whole code box — don't wrap it in <pre>.
      if (isValidElement(children) && children.type === MermaidDiagram) {
        return children
      }
      const block = <pre className={codeClass}>{children}</pre>
      if (actionCards && isValidElement<{ className?: string; children: ReactNode }>(children) &&
        children.props.className?.toLowerCase().split(/\s+/).includes('language-action-card')) {
        return <AssistantActionCard source={nodeText(children.props.children)}>{block}</AssistantActionCard>
      }
      return block
    },
  }), [actionCards, closedMermaid, loadKatex, loadSyntax, openFence, rows, workspaceFiles])

  return (
    <ReactMarkdown
      urlTransform={workspaceFiles ? assistantUrl : undefined}
      remarkPlugins={dollars ? REMARK_MATH : REMARK_PLAIN}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {normalized}
    </ReactMarkdown>
  )
}

const StreamBlock = memo(function StreamBlock(props: BlockProps) {
  const rows = splitMarkdownRows(props.source)
  if (!rows) return <MarkdownBody {...props} />

  const Container = rowContainers[rows.kind]
  const groups = rows.groups.map((group, i) => (
    <MarkdownBody
      key={i}
      {...props}
      source={rows.header ? rows.header + '\n' + group : group}
      rows={rows.kind === 'table' ? 'tbody' : rows.kind}
      smoothStream={i === rows.groups.length - 1 && props.smoothStream}
    />
  ))
  return (
    <Container start={rows.start}>
      {rows.header ? (
        <>
          <MarkdownBody {...props} source={rows.header} rows="thead" smoothStream={false} />
          <tbody>{groups}</tbody>
        </>
      ) : groups}
    </Container>
  )
})

function useMarkdownStream(source: string, streaming: boolean): MarkdownStream {
  const [frame, setFrame] = useState(() => splitMarkdownStream(source))
  const latest = useRef(source)
  useLayoutEffect(() => {
    latest.current = source
  }, [source])

  // 定时期间只换最新正文，不因持续到达的 token 重置定时器。
  const pending = source !== frame.source
  useEffect(() => {
    if (!streaming || !pending) return
    const timer = window.setTimeout(() => {
      setFrame(splitMarkdownStream(latest.current, frame))
    }, STREAM_INTERVAL_MS)
    return () => window.clearTimeout(timer)
  }, [streaming, pending, frame])

  // 首包、收口（含中断）、正文被替换时同步切换，避免旧内容残留。
  if (pending && (!streaming || !frame.source || !source.startsWith(frame.source))) {
    const next = splitMarkdownStream(source, frame)
    setFrame(next)
    return next
  }
  return frame
}

function StreamingBody({ source, streaming = false, ...props }: Props) {
  const frame = useMarkdownStream(source, streaming)
  return <StreamBlocks frame={frame} streaming={streaming} {...props} />
}

const StreamBlocks = memo(function StreamBlocks({
  frame,
  streaming,
  smoothStream,
  workspaceFiles,
  actionCards,
}: Omit<Props, 'source'> & { frame: MarkdownStream }) {
  const chunks = useMemo(
    () => frame.tail ? [...frame.blocks, frame.tail] : frame.blocks,
    [frame],
  )
  // 重连或收口时可能一次补齐很多段。按空闲帧补排，剩余文字先完整可见。
  const [limit, setLimit] = useState(BLOCKS_PER_BATCH)
  const backlog = chunks.length >= limit
  useEffect(() => {
    if (backlog) return scheduleIdle(() => setLimit(n => n + BLOCKS_PER_BATCH))
  }, [backlog, limit])

  // 引用式链接和脚注的定义可以出现在任意后续段落，需要共享全文作用域。
  if (!streaming && referenceDefinition.test(frame.source)) {
    return <MarkdownBody source={frame.source} workspaceFiles={workspaceFiles} actionCards={actionCards} />
  }
  return (
    <>
      {chunks.slice(0, limit).map((chunk, i) => {
        if (!chunk.trim()) return null
        const active = streaming && i === frame.blocks.length
        if (active && frame.openCode != null) {
          return (
            <pre className={codeClass} key={i}>
              <code className="text-gn-fg2">
                {smoothStream ? <SmoothStreamText text={frame.openCode} enabled /> : frame.openCode}
              </code>
            </pre>
          )
        }
        // 闭合标记与其后的换行常分两包到达，避免同一段代码高亮两次。
        const fenced = chunk.startsWith('```') || chunk.startsWith('~~~')
        return (
          <StreamBlock
            key={i}
            source={fenced && i < frame.blocks.length ? chunk.replace(/\r?\n$/, '') : chunk}
            openFence={active && frame.openFence}
            workspaceFiles={workspaceFiles}
            actionCards={actionCards}
            smoothStream={active && !fenced && smoothStream}
          />
        )
      })}
      {chunks.length > limit && (
        <div className="whitespace-pre-wrap break-words">{chunks.slice(limit).join('')}</div>
      )}
    </>
  )
})

export const Markdown = memo(function Markdown({ className = '', ...props }: Props) {
  const streaming = !!props.streaming
  const wasStreaming = useRef(false)
  useEffect(() => {
    if (streaming) wasStreaming.current = true
  }, [streaming])

  // 直播和收口沿用同一棵树。历史记录、查看器等静态内容直接整篇渲染。
  return (
    <div className={`gn-md ${className}`}>
      <Streaming value={streaming}>
        {streaming || wasStreaming.current
          ? <StreamingBody {...props} />
          : <MarkdownBody source={props.source} workspaceFiles={props.workspaceFiles} actionCards={props.actionCards} />}
      </Streaming>
    </div>
  )
})
