import type { ScrollEntry } from '../api/types/scroll'

export type Attachment = {
  attachmentId: string; name?: string; mediaType?: string; branchEntryId?: string
  role?: 'user' | 'assistant'; callId?: string; text?: string
}
export type Delivery = { callId: string; files: { path: string; title?: string }[] }
export type MessageFile = { path: string; title?: string } | Attachment

// A tool result belongs to the reply following that tool in the same turn.
// Never attach an unidentifiable artifact to the newest message by default.
export function messageFiles(entries: ScrollEntry[], deliveries: Delivery[], attachments: Attachment[]) {
  const files = new Map<string, MessageFile[]>()
  function add(id: string | undefined, file: MessageFile) {
    if (!id) return
    const list = files.get(id) ?? []
    list.push(file)
    files.set(id, list)
  }
  const replies = new Map<string, string>()
  let reply: string | undefined
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (entry.kind === 'user' && !entry.isInterjection) reply = undefined
    if (entry.kind === 'assistant') reply = entry.id
    if (reply && entry.kind === 'tool' && entry.toolCallId) replies.set(entry.toolCallId, reply)
  }
  for (const item of deliveries) {
    for (const file of item.files ?? []) if (file.path) add(replies.get(item.callId), file)
  }
  for (const ref of attachments) {
    if (ref.callId) {
      add(replies.get(ref.callId), ref)
      continue
    }
    if (!ref.role) continue
    const end = ref.branchEntryId ? entries.findIndex(e => e.kind === 'assistant' && e.branchEntryId === ref.branchEntryId) : -1
    let candidates = entries
    if (end >= 0) {
      let start = end
      while (start > 0) {
        const entry = entries[start]
        if (entry.kind === 'user' && !entry.isInterjection) break
        start--
      }
      candidates = entries.slice(start, end + 1)
    } else if (!ref.text) continue
    const matching = candidates.filter(e => e.kind === ref.role && (e.kind === 'user' || e.kind === 'assistant') && (!ref.text || e.text.includes(ref.text)))
    if (matching.length === 1) add(matching[0].id, ref)
  }
  return files
}
