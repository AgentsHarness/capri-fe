import { SESSION_PATH } from '../../types/session.generated'
import { check, field, operation, optional, optionalCheck, select, type ActionSection, type StreamControls } from './forms'

const control = { write: true, live: true, transient: true }
const shell = { ...control, workspace: 'mkdir' } as const
const processList = operation('codex.processes', SESSION_PATH.CodexProcesses)
const launch = operation('codex.processes.manage', SESSION_PATH.CodexProcessesManage, shell)
const input = operation('codex.processes.manage', SESSION_PATH.CodexProcessInput, shell)
const files = operation('codex.files', SESSION_PATH.CodexFiles)
const edit = operation('codex.files.manage', SESSION_PATH.CodexFilesManage, { write: true, workspace: 'mkdir' })
const watch = operation('codex.files', SESSION_PATH.CodexProcessWatch, control)
const events = operation('codex.mcp.stream', SESSION_PATH.CodexMcpEvents)
const subscribe = operation('codex.mcp.stream', SESSION_PATH.CodexMcpStream, control)
const turns = operation('codex.turns', SESSION_PATH.CodexTurns)
const sample = operation('codex.turns.manage', SESSION_PATH.CodexSample, control)
const realtime = operation('codex.realtime', SESSION_PATH.CodexRealtime)
const speak = operation('codex.realtime.manage', SESSION_PATH.CodexRealtimeManage, control)
const id = field('streamId', '操作 ID')
const readOptions = [optional('streamId', '操作 ID（留空列出全部）'), optional('after', '事件起始序号', 'integer', { min: 0 })]
const size = [field('cols', '列数', 'integer', { min: 1, max: 65535, initial: '100' }), field('rows', '行数', 'integer', { min: 1, max: 65535, initial: '28' })]
const command = [field('command', '可执行文件和参数', 'array', { hint: '["git", "status"]' }),
  check('tty', '启用交互式终端'), optional('timeoutMs', '超时（毫秒）', 'integer', { min: 1 }),
  ...size, optional('env', '环境变量', 'object')]
const path = field('path', '路径')
const dir = field('path', '目录', 'text', { initial: '$cwd' })
const query = field('query', '文件名关键词')
const recursive = check('recursive', '递归处理')
const message = field('text', '内容', 'multiline')
const processes = processList('list', '查看进程和输出', readOptions)
const stdin = input('input', '向进程发送输入', [id, optional('text', '输入', 'multiline'), check('newline', '追加换行', true), check('closeStdin', '关闭标准输入')])
const kill = input('kill', '终止进程', [id], { confirm: '终止该进程。' })
const monitors = files('monitors', '查看监控和搜索结果', readOptions)
const stopWatch = watch('stop', '停止监控或搜索', [id])
const mcpEvents = events('events', '查看订阅与事件', readOptions)
const unsubscribe = subscribe('stop', '取消订阅', [id])
const samples = turns('samples', '采样记录', readOptions)
const cancel = sample('cancel', '取消采样', [id])
const conversations = realtime('streams', '实时会话与事件', readOptions)
const stop = speak('stop', '结束实时会话', [id])
const text = speak('text', '发送文字', [id, optional('role', '消息角色', 'text', { choices: ['user', 'developer', 'assistant'] }), message])
const audio = speak('audio', '发送音频片段', [id, field('audio', 'PCM 16 位音频', 'object', { hint: '{"data":"Base64", "numChannels":1, "sampleRate":24000}' })])

export const mcpSubscriptions = [
  mcpEvents,
  subscribe('start', '订阅 MCP 事件', [field('server', '服务名'), field('name', '事件流名称'), optional('arguments', '参数', 'object')],
    { description: 'Codex 仅支持订阅托管应用的事件。' }),
  unsubscribe,
]

export const codexStreams: ActionSection[] = [
  { name: '进程与终端', actions: [
    processes,
    launch('command', '执行沙箱命令', command, { description: '使用当前会话的沙箱策略。工作目录为当前项目。', confirm: '在当前项目运行上述命令。' }),
    launch('process', '启动独立进程', command, { description: '直接在 Host 上运行，拥有 Host 用户的系统权限。', confirm: '此进程在 Codex 沙箱外运行，确定启动？' }),
    stdin, input('resize', '调整终端尺寸', [id, ...size]), kill,
  ] },
  { name: '文件', actions: [
    files('list', '浏览目录', [dir]), files('read', '读取文件', [path]), files('stat', '文件属性', [path]),
    files('search', '搜索项目文件', [query]),
    edit('mkdir', '新建目录', [path, recursive]),
    edit('unique', '创建不重名目录', [path, optional('subdirectories', '子目录', 'lines')]),
    edit('write', '写入文本文件', [path, optional('content', '内容', 'multiline'), check('empty', '允许写入空文件')], { confirm: '写入该文件并覆盖已有内容。' }),
    edit('copy', '复制文件或目录', [path, field('destinationPath', '目标路径'), recursive], { confirm: '复制到指定位置，已有文件可能会被覆盖。' }),
    edit('remove', '删除文件或目录', [path, recursive, check('force', '强制删除')], { confirm: '永久删除该路径下的内容。' }),
    watch('watch', '监控文件变化', [dir]),
    watch('query', '启动或更新持续搜索', [query, optional('streamId', '已有搜索 ID')]), monitors, stopWatch,
  ] },
  { name: '对话采样', actions: [
    sample('start', '开始采样', [field('prompt', '采样提示', 'multiline'), optional('expectedTurnId', '回合 ID（默认最新）'),
      optional('model', '模型'), optional('effort', '推理强度'), check('disableMcp', '禁用 MCP'),
      check('allowInProgressTurn', '允许在当前回合中采样'), check('interruptOnCancel', '取消时中断回合')]),
    samples, cancel,
  ] },
  { name: '实时对话', actions: [
    speak('start', '开始实时会话', [select('outputModality', '输出方式', ['audio', 'text']), optional('model', '模型'),
      optional('version', '协议版本', 'text', { choices: ['v1', 'v2', 'v3'] }), check('includeStartupContext', '包含启动上下文', true),
      optional('prompt', '提示', 'multiline'), optional('realtimeStartInstructions', '开始指令', 'multiline'), optional('realtimeEndInstructions', '结束指令', 'multiline'),
      { ...check('advanced', '高级选项'), local: true },
      ...[
        optional('realtimeSessionId', '实时会话 ID'), optional('voiceSessionId', '语音会话 ID'),
        optional('initialItems', '初始消息', 'array', { hint: '[{"role":"user","text":"你好"}]' }),
        optionalCheck('backendReasoningStatus', '转发推理摘要'), optionalCheck('clientManagedHandoffs', '手动转交回复'),
        optional('codexResponseHandoffMode', '回复转交模式', 'text', { choices: ['thinking', 'commentary', 'bemTags'] }),
        optionalCheck('delegationAckFiller', '委派时发送确认语'), optionalCheck('codexResponsesAsItems', '将回复作为会话条目'),
        optional('codexResponseItemPrefix', '回复条目前缀'), optionalCheck('flushTranscriptTailOnSessionEnd', '结束时提交剩余转录'),
        optional('codexResponseHandoffChannelPrefixes', '回复通道前缀', 'object'),
      ].map(spec => ({ ...spec, when: { key: 'advanced', values: [true] } })),
    ]),
    conversations, text, speak('speech', '发送朗读文本', [id, message]), audio, stop,
    realtime('voices', '可用音色'),
    realtime('history', '实时会话历史', [optional('realtimeSessionId', '实时会话 ID'), select('order', '排序', ['observedAt', 'position']),
      optional('limit', '每页条数', 'integer', { min: 1 }), optional('cursor', '下一页游标'), optional('eventId', '事件 ID'),
      optional('afterPosition', '起始位置', 'integer', { min: 0 }), optional('snapshotEnd', '快照结束位置', 'integer', { min: 0 }),
      optional('requiredThroughPosition', '需已提交至位置', 'integer', { min: 0 }),
      optional('fromObservedAtMs', '开始时间（时间戳毫秒）', 'integer'), optional('toObservedAtMs', '结束时间（时间戳毫秒）', 'integer')]),
  ] },
]

export const streamControls: Record<string, StreamControls> = {
  process: { read: processes, stop: kill, input: stdin }, command: { read: processes, stop: kill, input: stdin },
  watch: { read: monitors, stop: stopWatch }, fuzzy: { read: monitors, stop: stopWatch },
  mcp: { read: mcpEvents, stop: unsubscribe }, sample: { read: samples, stop: cancel },
  realtime: { read: conversations, stop, input: text, audio },
}
