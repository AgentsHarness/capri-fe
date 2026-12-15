import type { PendingReq } from './types/events'

// Only pre-v7 cards need a provider method to identify the view. A declared
// kind takes precedence even when the compatibility method suggests another.
const legacyKinds = new Map([
  ['session/request_permission', 'permission'], ['x.ai/ask_user_question', 'question'],
  ['x.ai/exit_plan_mode', 'plan'], ['x.ai/diff_review', 'diff_review'],
  ['x.ai/folder_trust/request', 'folder_trust'], ['x.ai/mcp/elicit', 'mcp_elicit'],
])

export function interactionKind(req: PendingReq): string | undefined {
  const kind = req.interactionKind ?? req.params?.interactionKind ?? legacyKinds.get(req.method)
  return typeof kind === 'string' ? kind : undefined
}

export function sameInteraction(row: PendingReq | undefined, req: PendingReq): boolean {
  return row?.requestId === req.requestId && row.sessionId === req.sessionId &&
    row.receivedAt === req.receivedAt && interactionKind(row) === interactionKind(req)
}

export function questionCard(req: PendingReq): boolean {
  switch (interactionKind(req)) {
    case 'permission': return !req.permissionMeta && (req.interactionKind != null || req.params?.interactionKind != null)
    case 'question': case 'questions': case 'input': case 'editor': return true
    default: return false
  }
}
