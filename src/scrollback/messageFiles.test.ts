import { expect, it } from 'vitest'
import type { ScrollEntry } from '../api/types/scroll'
import { messageFiles } from './messageFiles'

it('uses the tool call or turn anchor and skips ambiguous references across turns', () => {
  const entries: ScrollEntry[] = [
    { id: 'u1', kind: 'user', text: 'review' },
    { id: 'tool', kind: 'tool', toolCallId: 'present', title: 'present', verb: 'run' },
    { id: 'a1', kind: 'assistant', text: 'ready', branchEntryId: 'first' },
    { id: 'orphan', kind: 'tool', toolCallId: 'no-answer', title: 'present', verb: 'run' },
    { id: 'u2', kind: 'user', text: 'review' },
    { id: 'a2', kind: 'assistant', text: 'ready', branchEntryId: 'second' },
  ]
  const file = { path: '/repo/report.pdf' }
  const upload = { attachmentId: 'u', role: 'user' as const, branchEntryId: 'second', text: 'review' }
  const files = messageFiles(entries, [
    { callId: 'present', files: [file] },
    { callId: 'no-answer', files: [{ path: '/repo/other' }] },
  ], [upload, { attachmentId: 'ambiguous', role: 'assistant', text: 'ready' }])
  expect(files).toEqual(new Map<string, unknown>([['a1', [file]], ['u2', [upload]]]))
})
