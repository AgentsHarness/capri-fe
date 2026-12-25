/**
 * Parse ACP ToolCall rawInput / rawOutput / content into TUI-aligned expanded
 * detail fields (xai-grok-pager tracker + tool blocks).
 *
 * Wire shapes vary (Rust ToolOutput enum tagging, content blocks, plain text).
 * Extractors are defensive and try several common layouts.
 */

import type { ToolCall } from '../api/types'
import { isExecuteToolFunctionName, toolRawInput } from './toolInput'
import { agyReadImageMime, toolImages } from './toolImages'
import { dshQuestionAnswers, fileEditFallback, normalizeResult, resultEdits, resultFields } from './toolResult'
import { splitMcpToolName, uniqueDomains, workflowScriptName } from './toolPaths'

/** Truncation windows matching TUI defaults. */
export const READ_FIRST = 5
export const READ_LAST = 3
export const EXEC_FIRST = 2
export const EXEC_LAST = 3
export const INLINE_MAX = 10

export type DiffLine = {
  kind: 'equal' | 'insert' | 'delete' | 'header' | 'gap'
  oldNo?: number
  newNo?: number
  text: string
}

export type SearchMatch = {
  context?: boolean
  lineNumber: number
  content: string
}

export type SearchFile = {
  path: string
  matches: SearchMatch[]
}

export type KvPair = { key: string; value: string }

export type AskUserOption = {
  label: string
  description?: string
}

/** AskUserQuestion 的一组问答（包含题干、选项列表、用户选择、用户自定义输入等）。 */
export type AskUserQaPair = {
  question: string
  answer?: string
  selected?: string[]
  notes?: string
  preview?: string
  options?: AskUserOption[]
  multiSelect?: boolean
  cancelled?: boolean
}

/** One tool surfaced by `search_tool` (TUI DiscoveredTool). */
export type DiscoveredTool = {
  name: string
  server: string
  description: string
  score: number
}

export type ToolDetail =
  | {
      kind: 'read'
      path: string
      /** Skill name when the read targets `SKILL.md` (TUI skill reads render
       *  as "Skill {name}" instead of "Read {path}"). */
      skill?: string
      lineStart?: number
      lineEnd?: number
      totalLines?: number
      content?: string
      error?: string
      empty?: boolean
      media?: 'image' | 'pdf'
      workspacePath?: string
      /** Image read: wire mime (e.g. image/png) — used to wrap bare base64. */
      imageMime?: string
      /** Image read: wire uri (file path / object URL) — http(s) fallback src. */
      imageUri?: string
      /** PDF page count (TUI header suffix "(N pages)"). */
      pages?: number
    }
  | {
      kind: 'execute'
      command: string
      description?: string
      output?: string
      exitCode?: number
      signal?: string
      error?: string
    }
  | {
      kind: 'edit'
      path: string
      /** Creating / write tool */
      creating?: boolean
      /** Workflow script stem — TUI shows "Editing/Creating workflow {name}"
       *  instead of the `.rhai` path. */
      workflow?: string
      lines: DiffLine[]
      output?: string
      insertions: number
      deletions: number
      error?: string
    }
  | {
      kind: 'search'
      pattern: string
      path?: string
      glob?: string
      outputMode: 'content' | 'files' | 'count'
      caseInsensitive?: boolean
      fileType?: string
      multiline?: boolean
      matchCount: number
      /** 载荷里到底有没有 match_count —— 正文被裁时用来分辨「真 0」与「没给」。 */
      matchCountPresent: boolean
      fileMatches: SearchFile[]
      filePaths: string[]
      /** 命中文件数：file_matches 在时数它，被 lite 裁掉时用 host 折好的数。 */
      fileCount: number
      error?: string
    }
  | {
      kind: 'list_dir'
      path: string
      output?: string
      entryCount: number
      error?: string
    }
  | {
      kind: 'fetch'
      url: string
      statusCode?: number
      contentType?: string
      bytes?: number
      output?: string
      error?: string
    }
  | {
      kind: 'web_search'
      query: string
      content?: string
      citations: string[]
      /** Deduplicated citation domains (TUI "(N sites)" + Sources line). */
      sites: string[]
      error?: string
      label?: string
    }
  | {
      kind: 'search_tool'
      query: string
      limit?: number
      /** Wire `result_count` — TUI header suffix "(N results)". */
      resultCount: number
      results: DiscoveredTool[]
      error?: string
    }
  | {
      kind: 'use_tool'
      toolName: string
      /** MCP qualified name split + titleized: `linear__save_issue` →
       *  server "Linear", action "Save Issue" (TUI header_line). */
      server: string
      action: string
      args: KvPair[]
      output?: string
      error?: string
    }
  | {
      kind: 'generic'
      name: string
      summary?: string
      /** TUI OtherToolCallBlock header split: `Label: content` renders the
       *  part before the first ": " as the bold label. */
      label?: string
      content?: string
      output?: string
      error?: string
      /** Flattened rawInput fields when nothing better is available. */
      inputArgs: KvPair[]
      /** AskUserQuestion 结构化问答对（TUI other.rs parse_ask_user_qa_pairs），
       *  命中时正文渲染编号问答行、不再走 StdoutPanel。 */
      qaPairs?: AskUserQaPair[]
    }

// ── helpers ──────────────────────────────────────────────────────────

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

function asStr(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  return undefined
}

function rawField(ri: Record<string, unknown> | undefined, ...keys: string[]): string | undefined {
  if (!ri) return undefined
  for (const k of keys) {
    const v = ri[k]
    const s = asStr(v)
    if (s != null && s !== '') return s
    // nested sometimes
    if (isObj(v)) {
      const t = asStr(v.text) ?? asStr(v.value)
      if (t) return t
    }
  }
  return undefined
}

function readFilePath(tc: ToolCall): string | undefined {
  const location = Array.isArray(tc.locations) ? tc.locations[0] : undefined
  return rawField(toolRawInput(tc), 'file_path', 'target_file', 'path', 'filePath', 'targetFile', 'Path') ||
    (isObj(location) ? asStr(location.path) : undefined)
}

export function readPathOf(tc: ToolCall): string {
  return readFilePath(tc) || tc.title || ''
}

/**
 * Skill name when a read target is a skill definition (`SKILL.md`),
 * mirroring xai-grok-tools `skill_name_from_path`: the parent directory
 * name (`/skills/deploy/SKILL.md` → `deploy`). `undefined` for non-
 * SKILL.md paths or bare `SKILL.md` with no parent. TUI detection is
 * purely basename-based, so any `SKILL.md` read counts, not only skills
 * under a skills directory.
 */
export function skillNameFromPath(path: string): string | undefined {
  let p = path.trim()
  // Host tool_call_update title shape: "Read `/x/SKILL.md`".
  const wrapped = p.match(/^Read\s+`(.+)`$/)
  if (wrapped) p = wrapped[1]
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s !== '')
  if (parts.length < 2 || parts[parts.length - 1] !== 'SKILL.md') return undefined
  return parts[parts.length - 2]
}

function rawBool(ri: Record<string, unknown> | undefined, ...keys: string[]): boolean {
  if (!ri) return false
  for (const k of keys) {
    const v = ri[k]
    if (typeof v === 'boolean') return v
    if (v === 'true' || v === 1) return true
  }
  return false
}

/**
 * host lite 投影留下的正文占位：`{"omitted": <字节>}`（契约 [C]1/2，形状
 * 固定为只有 omitted 一个键，避免把工具自己的 `omitted` 字段误判成占位）。
 */
export function liteOmittedBytes(v: unknown): number | undefined {
  if (!isObj(v)) return undefined
  const keys = Object.keys(v)
  if (keys.length !== 1 || keys[0] !== 'omitted') return undefined
  const n = (v as Record<string, unknown>).omitted
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined
}

/**
 * content 摘要块的形状：`{"omitted": n}` 之外还带着原块的 `type`
 * （host 用它画「省略了哪种块」），所以不能只认单键。其余键一律不算占位，
 * 免得把工具自己的 omitted 字段误判成占位。
 */
function contentStubBytes(v: unknown): number | undefined {
  if (!isObj(v)) return undefined
  const rec = v as Record<string, unknown>
  const keys = Object.keys(rec)
  if (!keys.includes('omitted')) return undefined
  if (!keys.every((k) => k === 'omitted' || k === 'type')) return undefined
  const n = rec.omitted
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined
}

/** 一个值本身是不是占位（两种形状之一）。 */
function stubBytesOf(v: unknown): number | undefined {
  return liteOmittedBytes(v) ?? contentStubBytes(v)
}

/**
 * 占位扫描的节点上限：host 裁过的 rawOutput 本来就 ≤2KB（[C]4 的预算），
 * 但 `toolBodyOmitted` 同样跑在未裁的大 payload 上（一次 Read 的整篇正文），
 * 所以给结构遍历设个封顶——超了就当没有占位，宁缺毋滥。
 */
const LITE_STUB_SCAN_NODES = 4096

function findLiteStub(v: unknown, budget: { left: number }): number | undefined {
  if (budget.left <= 0) return undefined
  budget.left -= 1
  const own = stubBytesOf(v)
  if (own != null) return own
  const children: unknown[] = isObj(v)
    ? Object.values(v as Record<string, unknown>)
    : Array.isArray(v)
      ? v
      : []
  for (const inner of children) {
    const n = findLiteStub(inner, budget)
    if (n != null) return n
  }
  return undefined
}

/**
 * 值本身或其子树里是不是留着 lite 占位。必须递归：host 的实际形状是
 * `{Bash: {output: {omitted}}}`、content 是 `[{omitted, type}]`，都隔着层容器
 * （`{ToolVariant:{字段:{omitted}}}` 这类只看一层会整个漏掉，只能退回
 * `_meta.lite` 标记判定）。
 */
function omittedUnder(v: unknown): number | undefined {
  return findLiteStub(v, { left: LITE_STUB_SCAN_NODES })
}

/** 正文占位的显示串：非空、一眼看不出内容，下游空态因此不会误报。 */
export const LITE_OMITTED_MARK = '…'

/** 取正文字符串：lite 占位 → 省略号，其余按原样。 */
function bodyStr(v: unknown): string | undefined {
  if (stubBytesOf(v) != null) return LITE_OMITTED_MARK
  return asStr(v)
}

/** host 的投影标记 `_meta.lite = {omitted, fields}`（注意它不止一个键）。 */
function liteMarkPresent(lite: unknown): boolean {
  if (!isObj(lite)) return false
  const { omitted } = lite
  return typeof omitted === 'number' && Number.isFinite(omitted) && omitted > 0
}

/** 值本身（含其子树）里是否还留着 lite 占位。 */
export function liteStubIn(v: unknown): boolean {
  return v != null && omittedUnder(v) != null
}

/** rawOutput / content 里是否还留着占位（不看 `_meta.lite` 标记）。 */
function bodyHasLiteStub(tc: ToolCall): boolean {
  return [tc.rawOutput, tc.content].some(liteStubIn)
}

/**
 * host 在裁正文前折好的折叠行行头数字（契约 lite-replay [C]7）：edit 的
 * 加减行数、grep 的命中文件数。全量补回来时 `_meta.lite` 会被整键抹掉，
 * 行头自动改回由真实正文计算。
 */
export type LiteFoldStats = { ins: number; del: number; files: number }

export function liteFoldStats(tc: ToolCall): Partial<LiteFoldStats> | undefined {
  const meta = (tc as { _meta?: unknown })._meta
  if (!isObj(meta)) return undefined
  const lite = (meta as Record<string, unknown>).lite
  if (!isObj(lite)) return undefined
  const num = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
  const out: Partial<LiteFoldStats> = {}
  const edits = lite.edits
  if (isObj(edits)) {
    const ins = num((edits as Record<string, unknown>).ins)
    const del = num((edits as Record<string, unknown>).del)
    if (ins != null) out.ins = ins
    if (del != null) out.del = del
  }
  const files = num(lite.files)
  if (files != null) out.files = files
  return Object.keys(out).length ? out : undefined
}

/**
 * 这行还欠不欠**可显示的**正文：rawOutput 有真实值就够了（execute / read /
 * grep 的正文都由它出，content 里的摘要块只是同一份输出的另一种形状）；
 * 没有 rawOutput 时才看 content（edit 的 Diff 块就走这条路）。
 * 与 toolBodyOmitted 的差别就在覆盖面：后者任一占位即算裁过（管空态措辞），
 * 这里回答「用户展开能不能看到正文」（管占位显示、以及补全还要不要跑）。
 */
export function toolBodyStillOwed(tc: ToolCall): boolean {
  const marked = toolBodyOmitted(tc)
  if (tc.rawOutput != null && !liteStubIn(tc.rawOutput)) {
    // 真正文（live 续写 / 未裁）。极致 lite 把占位键删光、只剩标量 + 标记
    // 时 content 也不在，仍欠可显示正文。
    if (marked && tc.content == null) return true
    return false
  }
  if (liteStubIn(tc.rawOutput) || liteStubIn(tc.content)) return true
  return marked && tc.rawOutput == null && tc.content == null
}

/**
 * 这条工具调用的正文有没有被 lite 裁掉：`_meta.lite` 标记（FE 补全后会抹
 * 掉）或 rawOutput / content 上的 `{"omitted": n}` 占位，任一命中即算被裁。
 * 只看正文两处——rawInput 被裁的参数由补全随正文一并合并回（historyFill
 * fillRaw），不在这里判「整行未填」。
 */
export function toolBodyOmitted(tc: ToolCall): boolean {
  const meta = (tc as { _meta?: unknown })._meta
  if (isObj(meta) && liteMarkPresent((meta as Record<string, unknown>).lite)) return true
  return bodyHasLiteStub(tc)
}

/**
 * 解析结果里「没有任何可看正文」。lite 裁过正文时这个判断不可信
 * （宿主只是没给，不是真的空），调用方必须改说「已省略」。
 */
export function detailIsEmpty(d: ToolDetail): boolean {
  switch (d.kind) {
    case 'read':
      return !d.content && !d.imageUri && !d.workspacePath && d.media !== 'pdf' && !d.error
    case 'execute':
      return !d.output && !d.error
    case 'edit':
      return !d.lines.length && !d.output && !d.error
    case 'search':
      return (
        !d.error &&
        d.matchCount === 0 &&
        d.fileMatches.length === 0 &&
        d.filePaths.length === 0
      )
    case 'list_dir':
      return !d.output && !d.error
    case 'fetch':
      return !d.output && !d.error
    case 'web_search':
      return !d.content && !d.citations.length && !d.error
    case 'search_tool':
      return !d.results.length && !d.error
    case 'use_tool':
      return !d.output && !d.args.length && !d.error
    case 'generic':
      return (
        !d.output &&
        !d.content &&
        !d.inputArgs.length &&
        !d.error &&
        !d.qaPairs?.length
      )
  }
}

/** Unwrap one level of Rust externally-tagged enum: { "Bash": {...} }. */
function unwrapTagged(raw: unknown): { tag: string; body: unknown } | null {
  if (!isObj(raw)) return null
  const keys = Object.keys(raw)
  if (keys.length === 1) {
    return { tag: keys[0], body: raw[keys[0]] }
  }
  // Internally tagged or flat
  if (typeof raw.type === 'string') return { tag: String(raw.type), body: raw }
  if (typeof raw.variant === 'string') return { tag: String(raw.variant), body: raw }
  return null
}

/** Recursively dig for a string field under common names. */
function digString(v: unknown, ...names: string[]): string | undefined {
  return digStringSeen(v, new WeakSet(), 0, names)
}

/**
 * Cycle-safe dig: the seen-set breaks self-referencing payloads and the
 * depth cap bounds pathological nesting — both previously overflowed the
 * stack (RangeError: Maximum call stack size exceeded).
 */
function digStringSeen(
  v: unknown,
  seen: WeakSet<object>,
  depth: number,
  names: string[],
): string | undefined {
  if (!v) return undefined
  if (typeof v === 'string') return v
  if (Array.isArray(v)) {
    // byte array → utf8
    if (v.every((x) => typeof x === 'number' && x >= 0 && x <= 255)) {
      try {
        return new TextDecoder().decode(Uint8Array.from(v as number[]))
      } catch {
        return undefined
      }
    }
    return undefined
  }
  if (!isObj(v)) return undefined
  if (seen.has(v) || depth >= 32) return undefined
  seen.add(v)
  for (const n of names) {
    if (n in v) {
      const got = digStringSeen(v[n], seen, depth + 1, names)
      if (got != null) return got
      const s = asStr(v[n])
      if (s != null) return s
    }
  }
  // one-level unwrap
  const u = unwrapTagged(v)
  if (u) return digStringSeen(u.body, seen, depth + 1, names)
  return undefined
}

/** Extract text from ACP tool call content blocks. */
export function contentText(tc: ToolCall): string {
  const c = tc.content
  if (!c) return ''
  if (typeof c === 'string') return c
  const blocks = Array.isArray(c) ? c : [c]
  const parts: string[] = []
  for (const b of blocks) {
    if (!b) continue
    if (typeof b === 'string') {
      parts.push(b)
      continue
    }
    if (!isObj(b)) continue
    // ToolCallContent::Content { content: ContentBlock::Text }
    if (b.type === 'content' || b.type === 'text' || !b.type) {
      const inner = b.content ?? b
      if (typeof inner === 'string') parts.push(inner)
      else if (isObj(inner)) {
        if (typeof inner.text === 'string') parts.push(inner.text)
        else if (isObj(inner.content) && typeof inner.content.text === 'string') {
          parts.push(inner.content.text)
        } else if (typeof (inner as { text?: string }).text === 'string') {
          parts.push(String((inner as { text: string }).text))
        }
      }
    }
  }
  return parts.join('\n')
}

function contentDiffs(tc: ToolCall): Array<{
  path?: string
  oldText: string
  newText: string
  newLine?: number
}> {
  const c = tc.content
  if (!c) return []
  const blocks = Array.isArray(c) ? c : [c]
  const out: Array<{ path?: string; oldText: string; newText: string; newLine?: number }> = []
  for (const b of blocks) {
    if (!isObj(b)) continue
    // lite 摘要块（`{"omitted": n, "type": "diff"}`）带着 diff 的 type，但
    // 没有任何文本：当 diff 解析会凭空画出一个 `@@ -1,1 +1,1 @@` 空 hunk，
    // 把「正文被裁过」这件事遮掉。整块跳过，由 toolBodyOmitted 报「已省略」。
    if (stubBytesOf(b) != null) continue
    const type = String(b.type || '').toLowerCase()
    const isDiff =
      type === 'diff' ||
      'oldText' in b ||
      'old_text' in b ||
      'newText' in b ||
      'new_text' in b
    if (!isDiff) continue
    const oldText = asStr(b.oldText) ?? asStr(b.old_text) ?? ''
    const newText = asStr(b.newText) ?? asStr(b.new_text) ?? ''
    const path = asStr(b.path) ?? asStr(b.filePath) ?? asStr(b.file_path)
    const meta = isObj(b.meta) ? b.meta : undefined
    const newLine =
      (meta && (asStr(meta.new_line) || asStr(meta.newLine))) ||
      asStr(b.new_line) ||
      asStr(b.newLine)
    out.push({
      path,
      oldText,
      newText,
      newLine: newLine != null ? Number(newLine) || 1 : undefined,
    })
  }
  return out
}

function bytesToText(v: unknown): string | undefined {
  if (typeof v === 'string') return v
  if (Array.isArray(v) && v.every((x) => typeof x === 'number')) {
    try {
      return new TextDecoder().decode(Uint8Array.from(v as number[]))
    } catch {
      return undefined
    }
  }
  return undefined
}

function flattenArgs(obj: Record<string, unknown> | undefined, skip: Set<string> = new Set()): KvPair[] {
  if (!obj) return []
  const out: KvPair[] = []
  for (const [k, v] of Object.entries(obj)) {
    if (skip.has(k)) continue
    let display: string
    // TUI tracker.rs Value::Null => "null"：null 参数也要显示（key: null）。
    if (v == null) display = 'null'
    else if (typeof v === 'string') display = v
    else if (typeof v === 'number' || typeof v === 'boolean') display = String(v)
    else {
      try {
        display = JSON.stringify(v)
      } catch {
        display = String(v)
      }
    }
    // Skip huge blobs in arg list
    if (display.length > 4000) display = display.slice(0, 4000) + '…'
    out.push({ key: k, value: display })
  }
  return out
}

function kindOf(tc: ToolCall, kindName?: string): string {
  return (asStr(kindName) || asStr(tc.kind) || 'other').toLowerCase()
}

function failed(tc: ToolCall): boolean {
  const s = (asStr(tc.status) || '').toLowerCase()
  return s === 'failed' || s === 'error'
}

// ── bash / execute ───────────────────────────────────────────────────

function extractBash(raw: unknown): {
  output?: string
  exitCode?: number
  signal?: string
} | null {
  if (!raw) return null
  // { Bash: { output, exit_code, signal } }
  const tagged = unwrapTagged(raw)
  const body =
    tagged && /bash|execute|shell|command/i.test(tagged.tag) ? tagged.body : isObj(raw) ? raw : null
  if (!body || !isObj(body)) {
    // ToolOutput sometimes nests further
    if (tagged) {
      const inner = unwrapTagged(tagged.body)
      if (inner && isObj(inner.body)) {
        return extractBash({ [inner.tag]: inner.body })
      }
    }
    return null
  }
  // Detect bash-like shape. Live `!` completions send `output` as a JSON
  // byte array; `output_for_prompt` is the UTF-8 fallback.
  const output =
    bytesToText(body.output) ??
    bytesToText(body.stdout) ??
    bodyStr(body.output) ??
    bodyStr(body.stdout) ??
    bodyStr(body.output_for_prompt) ??
    bodyStr(body.outputForPrompt)
  const exitCode =
    typeof body.exit_code === 'number'
      ? body.exit_code
      : typeof body.exitCode === 'number'
        ? body.exitCode
        : undefined
  const signal = asStr(body.signal)
  if (output == null && exitCode == null && !signal) {
    // Not bash — maybe flat ToolOutput without tag
    if ('output' in body || 'exit_code' in body || 'exitCode' in body) {
      return { output: output ?? undefined, exitCode, signal }
    }
    return null
  }
  return { output: output ?? undefined, exitCode, signal }
}

// ── read ─────────────────────────────────────────────────────────────

function extractReadFile(raw: unknown): {
  content?: string
  totalLines?: number
  offset?: number
  limit?: number
  error?: string
  media?: 'image' | 'pdf'
  imageMime?: string
  imageUri?: string
  pages?: number
} | null {
  if (!raw) return null
  // serde internally-tagged newtype: {"type":"ReadFile","FileContent":{…}}
  // unwrapTagged 的 type 分支把 tag 定为 "ReadFile" 而 body 仍是整包,
  // payload 键(FileContent / ImageContent / 错误变体)不会出现在 tag 里
  // ——先剥掉 type 键,让 payload 键名成为 outer tag,与 externally-
  // tagged {"Read":{…}} 汇流到同一解析路径。
  let body: unknown = raw
  if (isObj(raw) && typeof raw.type === 'string' && !/^image$/i.test(raw.type)) {
    const { type: _type, ...rest } = raw as Record<string, unknown>
    if (Object.keys(rest).length === 1) body = rest
  }
  const tagged = unwrapTagged(body)
  if (tagged && /read/i.test(tagged.tag)) body = tagged.body
  // Nested FileContent / error variants
  const nested = unwrapTagged(body)
  if (nested) {
    const tag = nested.tag
    // PdfPageImages 必须先判：它的 tag 含 "image" 子串，先判 image 会把
    // PDF 误判成图片（TUI 的两个变体是 ImageContent / PdfPageImages）。
    if (/Pdf/i.test(tag)) {
      const b = isObj(nested.body) ? nested.body : undefined
      const pages =
        b && typeof b.total_pages === 'number'
          ? b.total_pages
          : b && typeof b.totalPages === 'number'
            ? b.totalPages
            : undefined
      return { media: 'pdf', pages }
    }
    if (/^Image(Content)?$/i.test(tag)) {
      // Wire carries the payload itself (base64 `data`, `mime_type`, optional
      // `uri`) — keep it so ReadBody can render the real image instead of
      // falling back to the "(image)" placeholder.
      const b = isObj(nested.body) ? nested.body : undefined
      return {
        media: 'image',
        content: b
          ? asStr(b.data) ?? asStr(b.content) ?? asStr(b.raw_output)
          : undefined,
        imageMime: b
          ? asStr(b.mime_type) ?? asStr(b.mimeType) ?? asStr(b.mime)
          : undefined,
        imageUri: b ? asStr(b.uri) : undefined,
      }
    }
    if (/^file$|content/i.test(tag) && isObj(nested.body)) body = nested.body
    if (
      /NotFound|Directory|Permission|TooLarge|Error|Denied/i.test(tag) &&
      (typeof nested.body === 'string' || isObj(nested.body))
    ) {
      const msg =
        typeof nested.body === 'string'
          ? nested.body
          : asStr((nested.body as Record<string, unknown>).message) ??
            digString(nested.body, 'message', 'error') ??
            tag
      return { error: msg }
    }
  }
  if (!isObj(body)) return null
  const total = body.total_lines ?? body.totalLines
  return {
    content: bodyStr(body.raw_output) ?? bodyStr(body.rawOutput) ?? bodyStr(body.content) ?? bodyStr(body.text),
    totalLines: typeof total === 'number' ? total : undefined,
    offset: typeof body.offset === 'number' ? body.offset : undefined,
    limit: typeof body.limit === 'number' ? body.limit : undefined,
  }
}

function resultText(raw: unknown): string | undefined {
  if (typeof raw === 'string') return raw
  if (Array.isArray(raw)) return contentText({ content: raw }) || undefined
  if (!isObj(raw)) return
  return rawField(raw, 'content', 'text', 'output', 'body') || contentText({ content: raw.content }) || undefined
}

// ── search / grep ────────────────────────────────────────────────────

function extractGrep(raw: unknown): {
  matchCount: number
  hasMatchCount: boolean
  fileMatches: SearchFile[]
  filePaths: string[]
} | null {
  if (!raw) return null
  const tagged = unwrapTagged(raw)
  let body: unknown = raw
  if (tagged && /grep|search/i.test(tagged.tag)) body = tagged.body
  if (!isObj(body)) return null
  if (!('match_count' in body || 'matchCount' in body || 'file_matches' in body || 'fileMatches' in body)) {
    // try nested once
    const n = unwrapTagged(body)
    if (n && isObj(n.body)) body = n.body
    else return null
  }
  if (!isObj(body)) return null
  const matchCount =
    typeof body.match_count === 'number'
      ? body.match_count
      : typeof body.matchCount === 'number'
        ? body.matchCount
        : 0
  const fmRaw = (body.file_matches ?? body.fileMatches) as unknown
  const fileMatches: SearchFile[] = []
  if (Array.isArray(fmRaw)) {
    for (const fm of fmRaw) {
      if (!isObj(fm)) continue
      const path = asStr(fm.path) ?? ''
      const matches: SearchMatch[] = []
      const ms = fm.matches
      if (Array.isArray(ms)) {
        for (const m of ms) {
          if (!isObj(m)) continue
          matches.push({
            lineNumber:
              typeof m.line_number === 'number'
                ? m.line_number
                : typeof m.lineNumber === 'number'
                  ? m.lineNumber
                  : 0,
            content: bodyStr(m.content) ?? bodyStr(m.text) ?? '',
            ...(m.context === true ? { context: true } : {}),
          })
        }
      }
      fileMatches.push({ path, matches })
    }
  }
  let filePaths: string[] = []
  if (Array.isArray(body.file_paths)) {
    filePaths = body.file_paths.map(String)
  } else if (Array.isArray(body.filePaths)) {
    filePaths = body.filePaths.map(String)
  } else if (fileMatches.length === 0 && matchCount > 0) {
    const stdout = bytesToText(body.stdout) ?? asStr(body.stdout) ?? ''
    filePaths = stdout
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('<') && !l.startsWith('Found '))
  }
  return {
    matchCount,
    hasMatchCount: typeof body.match_count === 'number' || typeof body.matchCount === 'number',
    fileMatches,
    filePaths,
  }
}

// ── list dir ─────────────────────────────────────────────────────────

function extractListDir(raw: unknown): string | null {
  if (!raw) return null
  const tagged = unwrapTagged(raw)
  let body: unknown = raw
  if (tagged && /list|dir/i.test(tagged.tag)) body = tagged.body
  const nested = unwrapTagged(body)
  if (nested && isObj(nested.body)) {
    const c = asStr(nested.body.content) ?? asStr(nested.body.output)
    if (c != null) return c
  }
  if (isObj(body)) {
    return asStr(body.content) ?? asStr(body.output) ?? null
  }
  if (typeof body === 'string') return body
  return null
}

// ── edit / diff ──────────────────────────────────────────────────────

const DIFF_CONTEXT_LINES = 3
const MYERS_MAX_D = 2000

function simpleDiffLines(oldText: string, newText: string, startLine = 1): DiffLine[] {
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

/**
 * 两个 hunk 之间的分隔行文案（TUI edit.rs hunk_separator + hunk_gap_lines）：
 * 被跳过的不变行数可算时显示 `… N unchanged lines`（单数 `… 1 unchanged line`），
 * 否则退回裸 `…`。行数用新文件行号（Equal/Insert 的 newNo）计算——上一 hunk
 * 最后一个非删除行到下一 hunk 第一个非删除行之间；后一个 hunk 没有新文件行、
 * 或行号非单调（合并多调用时后一次编辑落在前面）都退回裸 `…`。
 */
export function hunkGapSeparator(prevLines: DiffLine[], nextLines: DiffLine[]): string {
  const prevLast = [...prevLines].reverse().find((l) => l.newNo != null)?.newNo
  const nextFirst = nextLines.find((l) => l.newNo != null)?.newNo
  if (prevLast != null && nextFirst != null) {
    const gap = nextFirst - prevLast - 1
    if (gap > 0) return gap === 1 ? '… 1 unchanged line' : `… ${gap} unchanged lines`
  }
  return '…'
}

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

function extractEditHunks(tc: ToolCall): { lines: DiffLine[]; ins: number; del: number; output?: string } {
  const edits = resultEdits(tc, contentText)
  if (edits) return edits
  const raw = tc.rawOutput ?? tc.raw_output
  const lines: DiffLine[] = []
  let ins = 0
  let del = 0
  const append = (before: string, after: string, start: number) => {
    const hunk = simpleDiffLines(before, after, start)
    if (lines.length) lines.push({ kind: 'gap', text: hunkGapSeparator(lines, hunk) })
    for (const line of hunk) {
      if (line.kind === 'insert') ins++
      if (line.kind === 'delete') del++
      lines.push(line)
    }
  }
  // Structured SearchReplace edits take precedence over ACP diff blocks.
  const tagged = unwrapTagged(raw)
  let body = tagged && /search|replace|edit/i.test(tagged.tag) ? tagged.body : raw
  const nested = unwrapTagged(body)
  if (nested && /EditsApplied|applied/i.test(nested.tag)) body = nested.body
  if (isObj(body)) {
    const details = (isObj(body.edits) ? body.edits.details : undefined) ?? body.details
    if (Array.isArray(details)) {
      for (const d of details) {
        if (!isObj(d)) continue
        const start = [d.start_line, d.line, d.new_line].find((n) => typeof n === 'number')
        append(
          asStr(d.old_string) ?? asStr(d.oldString) ?? asStr(d.old_text) ?? '',
          asStr(d.new_string) ?? asStr(d.newString) ?? asStr(d.new_text) ?? '',
          start ?? 1,
        )
      }
    }
  }
  if (!lines.length) {
    for (const d of contentDiffs(tc)) append(d.oldText, d.newText, d.newLine ?? 1)
  }
  const fallback = !lines.length && fileEditFallback(tc, contentText, simpleDiffLines)
  if (fallback) return fallback
  const fields = resultFields(tc)
  return { lines, ins: fields.insertions ?? ins, del: fields.deletions ?? del }
}

// ── search tool discovery (MCP) ──────────────────────────────────────

/** TUI `parse_search_tool_results`: grouped `{results:[{server,tools:[…]}]}`.
 *  The legacy flat per-tool shape yields no rows, same as the TUI. */
function parseSearchToolResults(content: string): DiscoveredTool[] {
  let val: unknown
  try {
    val = JSON.parse(content)
  } catch {
    return []
  }
  if (!isObj(val) || !Array.isArray(val.results)) return []
  const out: DiscoveredTool[] = []
  for (const group of val.results) {
    if (!isObj(group)) continue
    const server = typeof group.server === 'string' ? group.server : ''
    const tools = group.tools
    if (!Array.isArray(tools)) continue
    for (const t of tools) {
      if (!isObj(t) || typeof t.tool_name !== 'string') continue
      out.push({
        name: t.tool_name,
        server,
        description: typeof t.description === 'string' ? t.description : '',
        score: typeof t.score === 'number' ? t.score : 0,
      })
    }
  }
  return out
}

function extractSearchTool(raw: unknown): {
  resultCount: number
  results: DiscoveredTool[]
} {
  const tagged = unwrapTagged(raw)
  let body: unknown = tagged && /search/i.test(tagged.tag) ? tagged.body : raw
  if (!isObj(body)) return { resultCount: 0, results: [] }
  const resultCount =
    typeof body.result_count === 'number'
      ? body.result_count
      : typeof body.resultCount === 'number'
        ? body.resultCount
        : 0
  const content = typeof body.content === 'string' ? body.content : undefined
  return { resultCount, results: content ? parseSearchToolResults(content) : [] }
}

/** TUI `discovered_tool_action`: drop the trusted `server__` prefix. */
export function discoveredToolAction(tool: DiscoveredTool): string {
  if (tool.server && tool.name.startsWith(tool.server)) {
    const rest = tool.name.slice(tool.server.length)
    if (rest.startsWith('__')) return rest.slice(2)
  }
  return tool.name
}

// ── use tool ─────────────────────────────────────────────────────────

function extractUseToolArgs(ri: Record<string, unknown> | undefined): KvPair[] {
  if (!ri) return []
  const ti = ri.tool_input ?? ri.toolInput ?? ri.input
  if (isObj(ti)) return flattenArgs(ti)
  // whole rawInput as args, skip meta keys
  return flattenArgs(ri, new Set(['variant', 'tool_name', 'toolName', 'name']))
}

function extractUseToolOutput(raw: unknown): string | undefined {
  if (!raw) return undefined
  if (typeof raw === 'string') return maybePretty(raw)
  const tagged = unwrapTagged(raw)
  if (tagged) {
    if (/MCP|mcp/i.test(tagged.tag)) {
      const b = tagged.body
      if (typeof b === 'string') return maybePretty(b)
      if (isObj(b)) {
        // OkayOutput / Error variants
        const n = unwrapTagged(b)
        if (n && typeof n.body === 'string') return maybePretty(n.body)
        return (
          digString(b, 'output', 'text', 'content', 'message', 'result') ??
          maybePretty(safeJson(b))
        )
      }
    }
    if (/Text/i.test(tagged.tag) && isObj(tagged.body)) {
      return asStr(tagged.body.text) ?? digString(tagged.body, 'text')
    }
    if (/Dynamic/i.test(tagged.tag)) {
      try {
        return JSON.stringify(tagged.body, null, 2)
      } catch {
        return String(tagged.body)
      }
    }
  }
  if (isObj(raw)) {
    return (
      digString(raw, 'output', 'text', 'content', 'result', 'message') ??
      maybePretty(safeJson(raw))
    )
  }
  return undefined
}

function maybePretty(s: string): string {
  try {
    const v = JSON.parse(s)
    return JSON.stringify(v, null, 2)
  } catch {
    return s
  }
}

function isAskUserMeta(meta: unknown): boolean {
  if (!meta || typeof meta !== 'object') return false
  const m = meta as Record<string, any>
  const toolObj = m['x.ai/tool']
  if (!toolObj || typeof toolObj !== 'object') return false
  return String(toolObj.name || '').toLowerCase() === 'ask_user_question'
}

// ── ask user (AskUserQuestion) ───────────────────────────────────────

/**
 * AskUserQuestion 输出 → 问答对（TUI other.rs parse_ask_user_qa_pairs）。
 *
 * 识别 TUI 接受的几种输出形态：
 * **Path A：** `User has answered your questions: "Q1"="A1", "Q2"="A2". You can now…`
 * **Path D（取消）：** `User declined to answer…` → 无问答对
 * **Paths B/C（plan mode）：** `- "Q1"\n  Answer: A1\n- "Q2"\n  (No answer provided)`
 *
 * 返回空数组表示不是可识别的问答格式，调用方保持 generic 兜底。
 * 引号值按 TUI 的宽松扫描处理（`"="` 定界、`, "` 分隔），转义引号不做反转义。
 */
export function parseAskUserQaPairs(output: string): AskUserQaPair[] {
  // Path A: "User has answered your questions: "Q"="A", "Q"="A". You can now..."
  const pathAPrefix = 'User has answered your questions: '
  if (output.startsWith(pathAPrefix)) {
    let remaining = output.slice(pathAPrefix.length)
    // Strip the trailing ". You can now continue with the user's answers in mind."
    const pathASuffix = ". You can now continue with the user's answers in mind."
    if (remaining.endsWith(pathASuffix)) {
      remaining = remaining.slice(0, -pathASuffix.length)
    }
    const pairs: AskUserQaPair[] = []
    while (remaining.length > 0) {
      // Expect: "question"="answer" [optional annotations...]
      if (!remaining.startsWith('"')) break
      remaining = remaining.slice(1)
      const qEnd = remaining.indexOf('"="')
      if (qEnd < 0) break
      const question = remaining.slice(0, qEnd)
      remaining = remaining.slice(qEnd + 3)
      // 答案直到下一个 `", "`（下一对）或串尾
      const sep = remaining.indexOf(', "')
      const answerEnd = sep < 0 ? remaining.length : sep
      let rawEntry = remaining.slice(0, answerEnd)

      // 解析 label 与 optional notes / preview
      let notes: string | undefined
      let preview: string | undefined

      const notesIdx = rawEntry.indexOf(' user notes:')
      if (notesIdx >= 0) {
        notes = rawEntry.slice(notesIdx + ' user notes:'.length).trim()
        if (notes.endsWith('"')) notes = notes.slice(0, -1).trim()
        if (notes.startsWith('"')) notes = notes.slice(1).trim()
        rawEntry = rawEntry.slice(0, notesIdx)
      }
      const previewIdx = rawEntry.indexOf(' selected preview:')
      if (previewIdx >= 0) {
        preview = rawEntry.slice(previewIdx + ' selected preview:'.length).trim()
        if (preview.endsWith('"')) preview = preview.slice(0, -1).trim()
        if (preview.startsWith('"')) preview = preview.slice(1).trim()
        rawEntry = rawEntry.slice(0, previewIdx)
      }
      let answerText = rawEntry.trim()
      if (answerText.endsWith('"')) answerText = answerText.slice(0, -1)
      if (answerText.startsWith('"')) answerText = answerText.slice(1)

      pairs.push({
        question,
        answer: answerText,
        ...(notes ? { notes } : {}),
        ...(preview ? { preview } : {}),
      })
      remaining = remaining.slice(answerEnd)
      if (remaining.startsWith(', ')) remaining = remaining.slice(2)
    }
    return pairs
  }

  // Path D: cancelled —— 无问答对
  if (output.startsWith('User declined to answer')) return []

  // Paths B/C: plan mode —— bullet 格式
  // - "Q1"\n  Answer: A1\n- "Q2"\n  (No answer provided)
  if (output.includes('Questions asked') && output.includes('- "')) {
    const pairs: AskUserQaPair[] = []
    const lines = output.split('\n')
    let i = 0
    while (i < lines.length) {
      const line = lines[i].replace(/^[\s-]+/, '').trim()
      if (line.startsWith('"') && line.endsWith('"')) {
        let answer = ''
        if (i + 1 < lines.length) {
          const next = lines[i + 1].trim()
          if (next.startsWith('Answer: ')) {
            answer = next.slice('Answer: '.length)
            i += 1
          } else if (next === '(No answer provided)') {
            answer = ''
            i += 1
          }
        }
        pairs.push({ question: line.slice(1, -1), answer })
      }
      i += 1
    }
    if (pairs.length > 0) return pairs
  }

  return []
}

// ── public API ───────────────────────────────────────────────────────

/**
 * Build expanded detail for a tool call, aligned with TUI tool blocks.
 */
export function extractToolDetail(tc: ToolCall, kindName?: string): ToolDetail {
  const kind = kindOf(tc, kindName)
  const fields = resultFields(tc)
  tc = normalizeResult(tc, contentText)
  const ri = toolRawInput(tc)
  const raw = tc.rawOutput ?? (tc as { raw_output?: unknown }).raw_output
  const title = asStr(tc.title) || ''
  const isFail = failed(tc)
  const variant = rawField(ri, 'variant')

  // ── execute / bash / shell ──
  if (
    kind === 'execute' ||
    kind === 'bash' ||
    kind === 'shell' ||
    kind === 'run' ||
    kind === 'command' ||
    (kind === 'other' && isExecuteToolFunctionName(title) && rawField(ri, 'command', 'cmd'))
  ) {
    const command =
      rawField(ri, 'command', 'cmd') ||
      (title.startsWith('$') ? title.slice(1).trim() : title) ||
      ''
    const description = rawField(ri, 'description')
    const bash = extractBash(raw)
    // Legacy command results were plain strings. Prefer structured or live text.
    const output = bash?.output ?? (contentText(tc) || (typeof raw === 'string' ? raw : undefined))
    let error = fields.interrupted ?? bash?.signal
    if (!error && bash?.exitCode != null && bash.exitCode !== 0) error = `exit code ${bash.exitCode}`
    if (!error && isFail) error = (!bash && contentText(tc)) || 'Command failed'
    return {
      kind: 'execute',
      command,
      description: description && description !== command ? description : undefined,
      output,
      exitCode: bash?.exitCode,
      signal: bash?.signal,
      error,
    }
  }

  // ── read ──
  if (kind === 'read' || kind === 'file') {
    const filePath = readFilePath(tc)
    const path = filePath || title
    const rf = extractReadFile(raw)
    let lineStart: number | undefined
    let lineEnd: number | undefined
    if (rf?.offset != null || rf?.limit != null) {
      const off = rf.offset ?? 0
      lineStart = off + 1
      lineEnd = rf.limit != null ? off + rf.limit : rf.totalLines
      if (rf.totalLines != null && lineEnd != null) lineEnd = Math.min(lineEnd, rf.totalLines)
    }
    // rawInput offset/limit
    if (lineStart == null) {
      const off = ri && typeof ri.offset === 'number' ? ri.offset : undefined
      const lim = ri && typeof ri.limit === 'number' ? ri.limit : undefined
      if (off != null || lim != null) {
        const o = off ?? 0
        lineStart = o + 1
        if (lim != null) lineEnd = o + lim
      }
    }
    const error = fields.interrupted ?? rf?.error ??
      (isFail ? contentText(tc) || resultText(raw) || 'Read failed' : undefined)
    let content = rf?.content
    if (content == null && !error && !rf?.media && tc.toolFormat == null) content = contentText(tc) || resultText(raw)
    const source = rf?.imageUri || filePath
    const localSource = source && !/^(?:https?:|data:|\/\/)/i.test(source) ? source : undefined
    const imageNotice = !error && !rf?.media ? agyReadImageMime(tc, content) : undefined
    if (imageNotice && (toolImages(tc).length > 0 || (tc.status === 'completed' && localSource))) content = undefined
    const missingBody = content == null && !error && rf?.media !== 'pdf'
    const image = missingBody ? toolImages(tc)[0] : undefined
    let workspacePath: string | undefined
    let media = rf?.media ?? (image ? 'image' : undefined)
    if (missingBody && !image && tc.status === 'completed' && !toolBodyOmitted(tc) && localSource) {
      workspacePath = localSource
      if (imageNotice || title === 'imageView' || /\.(?:png|jpe?g|gif|bmp|webp|svg)$/i.test(localSource)) media = 'image'
    }
    return {
      kind: 'read',
      path,
      skill: skillNameFromPath(path),
      lineStart,
      lineEnd,
      totalLines: rf?.totalLines,
      content: content ?? image?.data,
      error,
      empty: content === '',
      media,
      workspacePath,
      imageMime: image?.mimeType ?? rf?.imageMime ?? imageNotice,
      imageUri: rf?.imageUri,
      pages: rf?.pages,
    }
  }

  // ── edit / write / create ──
  if (kind === 'edit' || kind === 'write' || kind === 'create' || kind === 'delete' || kind === 'move') {
    const path = readFilePath(tc) || title
    const creating =
      kind === 'write' ||
      kind === 'create' ||
      /creat|write|new file/i.test(title)
    const workflow = workflowScriptName(path)
    if (isFail) {
      return {
        kind: 'edit',
        path,
        creating,
        workflow,
        lines: [],
        insertions: 0,
        deletions: 0,
        error: fields.interrupted || contentText(tc) || 'Edit failed',
      }
    }
    const hunk = extractEditHunks(tc)
    // 正文被 lite 裁掉时 diff 原文不在，行头的 (+N/−M) 用 host 折进标记的
    // 数字兜底；补全回来后标记消失，改回真实 hunk。
    const fold = hunk.lines.length || hunk.ins || hunk.del ? undefined : liteFoldStats(tc)
    return {
      kind: 'edit',
      path,
      creating,
      workflow,
      lines: hunk.lines,
      output: hunk.output,
      insertions: fold?.ins ?? hunk.ins,
      deletions: fold?.del ?? hunk.del,
    }
  }

  // ── search_tool (MCP tool discovery) ──
  if (
    variant === 'SearchTool' ||
    kind === 'search_tool' ||
    kind === 'integration_search'
  ) {
    const query =
      rawField(ri, 'query') || title.replace(/^Search tools:\s*/i, '').replace(/^"|"$/g, '')
    const st = extractSearchTool(raw)
    return {
      kind: 'search_tool',
      query,
      limit: ri && typeof ri.limit === 'number' ? ri.limit : undefined,
      resultCount: st.resultCount,
      results: st.results,
      error: isFail ? 'Search failed' : undefined,
    }
  }

  // ── search / grep / glob ──
  if (kind === 'search' || kind === 'grep' || kind === 'glob') {
    // Web / X search variant
    if (
      variant === 'WebSearch' ||
      variant === 'XSearch' ||
      title.startsWith('Web search:') ||
      title.startsWith('X search:')
    ) {
      const query =
        rawField(ri, 'query') ||
        title.replace(/^Web search:\s*/i, '').replace(/^X search:\s*/i, '').replace(/^"|"$/g, '') ||
        ''
      let content: string | undefined
      let citations: string[] = []
      if (raw) {
        const tagged = unwrapTagged(raw)
        const body = tagged && /web|search/i.test(tagged.tag) ? tagged.body : raw
        content = resultText(body)
        if (isObj(body) && Array.isArray(body.citations)) citations = body.citations.map(String)
      }
      content ||= contentText(tc) || undefined
      return {
        kind: 'web_search',
        query,
        content,
        citations,
        sites: uniqueDomains(citations),
        error: isFail ? 'Web search failed' : undefined,
        label: variant === 'XSearch' ? 'X Search' : undefined,
      }
    }

    const pattern = rawField(ri, 'pattern', 'glob_pattern', 'globPattern', 'query') || title
    const grep = extractGrep(raw)
    const outputModeStr = rawField(ri, 'output_mode', 'outputMode')
    const outputMode =
      outputModeStr === 'files_with_matches'
        ? 'files'
        : outputModeStr === 'count'
          ? 'count'
          : 'content'
    return {
      kind: 'search',
      pattern,
      path: rawField(ri, 'path', 'target_directory'),
      glob: rawField(ri, 'glob'),
      outputMode,
      caseInsensitive: rawBool(ri, '-i', 'case_insensitive', 'caseInsensitive'),
      fileType: rawField(ri, 'type', 'file_type'),
      multiline: rawBool(ri, 'multiline'),
      matchCount: grep?.matchCount ?? 0,
      matchCountPresent: grep?.hasMatchCount ?? false,
      fileMatches: grep?.fileMatches ?? [],
      filePaths: grep?.filePaths ?? [],
      // file_matches 被 lite 裁掉时，用 host 折在标记里的文件数兜底。
      fileCount:
        (grep?.fileMatches.length ?? 0) ||
        (grep?.filePaths.length ?? 0) ||
        fields.fileCount ||
        (liteFoldStats(tc)?.files ?? 0),
      error: isFail ? (fields.preserveOutput && contentText(tc)) || 'Search failed' : undefined,
    }
  }

  // ── list_dir ──
  if (
    kind === 'list_dir' ||
    kind === 'listdir' ||
    kind === 'ls' ||
    rawField(ri, 'target_directory') != null
  ) {
    const path =
      rawField(ri, 'target_directory', 'path', 'directory') || title
    const output = extractListDir(raw) ?? (contentText(tc) || undefined)
    const entryCount = output
      ? output.split('\n').filter((l) => l.trim()).length
      : 0
    return {
      kind: 'list_dir',
      path,
      output,
      entryCount: fields.entryCount ?? entryCount,
      error: isFail ? (fields.preserveOutput && contentText(tc)) || 'List directory failed' : undefined,
    }
  }

  // ── fetch ──
  if (kind === 'fetch' || kind === 'webfetch') {
    const url = rawField(ri, 'url') || title.replace(/^Fetch:\s*/i, '')
    let statusCode: number | undefined
    let contentType: string | undefined
    let bytes: number | undefined
    let output = contentText(tc)
    if (raw) {
      const tagged = unwrapTagged(raw)
      let body: unknown = tagged && /fetch|web/i.test(tagged.tag) ? tagged.body : raw
      const n = unwrapTagged(body)
      if (n && (isObj(n.body) || /^(ok|okayoutput)$/i.test(n.tag))) body = n.body
      output ||= resultText(body) ?? ''
      if (isObj(body)) {
        statusCode =
          typeof body.status_code === 'number'
            ? body.status_code
            : typeof body.statusCode === 'number'
              ? body.statusCode
              : undefined
        contentType = asStr(body.content_type) ?? asStr(body.contentType)
        bytes = typeof body.bytes === 'number' ? body.bytes : undefined
      }
    }
    return {
      kind: 'fetch',
      url,
      statusCode,
      contentType,
      bytes,
      output: output || undefined,
      error: isFail ? 'Fetch failed' : undefined,
    }
  }

  // ── use_tool / mcp ──
  if (kind === 'mcp' || kind === 'use_tool' || variant === 'UseTool') {
    const toolName =
      rawField(ri, 'tool_name', 'toolName', 'name') || title
    const { server, action } = splitMcpToolName(toolName)
    const args = extractUseToolArgs(ri)
    const output =
      contentText(tc) || extractUseToolOutput(raw) || undefined
    // TUI tracker.rs（UseTool 失败分支）：error = output.take()
    //   .unwrap_or("Tool call failed") ——原始输出文本直接当 error 展示（红），
    // 正文不再重复显示 output；成功路径不受影响。
    const error = isFail ? output || 'Tool call failed' : undefined
    return {
      kind: 'use_tool',
      toolName,
      server,
      action,
      args,
      output: isFail ? undefined : output,
      error,
    }
  }

  // ── generic fallback ──
  const output =
    contentText(tc) ||
    extractUseToolOutput(raw) ||
    (typeof raw === 'string' ? raw : raw != null ? safeJson(raw) : undefined)
  const name = title || kind
  const colon = name.indexOf(': ')

  // AskUserQuestion 结构化问答输出（按输出文本、工具名、title 或 rawInput.questions 识别；
  // TUI other.rs 对所有 Other 块的 output 都先试 parse_ask_user_qa_pairs）。
  // 命中时不把 questions 当裸 JSON 打印，正文改由 GenericBody 渲染结构化问答卡片。
  const qaPairs = output ? parseAskUserQaPairs(output) : []
  const isAskUser =
    qaPairs.length > 0 ||
    kind === 'ask_user' ||
    name.toLowerCase() === 'ask_user_question' ||
    name.toLowerCase().startsWith('ask:') ||
    isAskUserMeta(tc._meta) ||
    Boolean(ri && (ri.variant === 'AskUserQuestion' || Array.isArray(ri.questions)))

  if (isAskUser) {
    const rawQuestions = Array.isArray(ri?.questions) ? ri.questions : []
    const answers = dshQuestionAnswers(tc, output)
    const isCancelled = output?.startsWith('User declined to answer')
    const inputQuestions: AskUserQaPair[] = []
    for (const qItem of rawQuestions) {
      if (!isObj(qItem)) continue
      const qText = asStr(qItem.question) || ''
      const rawOptions = Array.isArray(qItem.options) ? qItem.options : []
      const options: AskUserOption[] = []
      for (const opt of rawOptions) {
        if (typeof opt === 'string') {
          options.push({ label: opt })
        } else if (isObj(opt)) {
          options.push({
            label: asStr(opt.label) || '',
            description: asStr(opt.description) || undefined,
          })
        }
      }
      const multiSelect = Boolean(qItem.multi_select ?? qItem.multiSelect)
      const matched = qaPairs.find(pair => pair.question === qText) ?? qaPairs[inputQuestions.length]
      const answer = typeof qItem.id === 'string' ? answers?.get(qItem.id) : undefined
      inputQuestions.push({
        question: qText,
        options: options.length > 0 ? options : undefined,
        multiSelect: multiSelect ? true : undefined,
        answer: answer?.answer ?? matched?.answer,
        selected: answer?.selected,
        notes: answer?.notes ?? matched?.notes,
        preview: matched?.preview,
        cancelled: isCancelled || undefined,
      })
    }

    const finalPairs = inputQuestions.length > 0 ? inputQuestions : qaPairs
    if (finalPairs.length > 0) {
      return {
        kind: 'generic',
        name,
        summary: title,
        label: colon > 0 ? name.slice(0, colon) : undefined,
        content: colon > 0 ? name.slice(colon + 2) : undefined,
        error: isFail ? contentText(tc) || 'Failed' : undefined,
        // 排除 questions 字段，避免在详情中展开巨幅未经格式化的原始 JSON
        inputArgs: flattenArgs(ri, new Set(['variant', 'questions'])),
        qaPairs: finalPairs,
      }
    }
  }
  return {
    kind: 'generic',
    name,
    summary: title,
    label: colon > 0 ? name.slice(0, colon) : undefined,
    content: colon > 0 ? name.slice(colon + 2) : undefined,
    output,
    error: isFail ? contentText(tc) || 'Failed' : undefined,
    inputArgs: flattenArgs(ri, new Set(['variant'])),
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}

/**
 * Truncate lines: first N + ellipsis + last M (TUI execute/read truncated mode).
 */
export function truncateLines(
  lines: string[],
  first: number,
  last: number,
): { lines: string[]; hidden: number } {
  const total = lines.length
  const threshold = first + last
  if (total <= threshold) return { lines, hidden: 0 }
  const head = lines.slice(0, first)
  const tail = lines.slice(total - last)
  const hidden = total - threshold
  return {
    lines: [...head, `… +${hidden} lines`, ...tail],
    hidden,
  }
}
