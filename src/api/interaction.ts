import type { PendingReq } from './types/events'

export function validIdentity(req: Partial<PendingReq>): req is PendingReq {
  return typeof req.sessionId === 'string' && !!req.sessionId && typeof req.requestId === 'string' && !!req.requestId &&
    typeof req.interactionKind === 'string' && !!req.interactionKind && Number.isSafeInteger(req.receivedAt) && (req.receivedAt ?? 0) > 0
}

export function sameInteraction(row: PendingReq | undefined, req: PendingReq): boolean {
  return row?.requestId === req.requestId && row.sessionId === req.sessionId &&
    row.receivedAt === req.receivedAt && row.interactionKind === req.interactionKind
}

export function questionCard(req: PendingReq): boolean {
  switch (req.interactionKind) {
    case 'permission': return !req.permissionMeta
    case 'select': case 'question': case 'questions': case 'input': case 'editor': return true
    default: return false
  }
}
