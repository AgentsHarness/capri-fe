// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export const ArchiveActionValues = ["archive","restore","delete","deleteDirect"] as const
export type ArchiveAction = typeof ArchiveActionValues[number]

export type ArchiveChange = {
  sessionId: string
  cwd?: string
  runtimeId: string
  action: ArchiveAction
}

export type NativeSearchRequest = {
  runtimeId: string
  query?: string
  limit?: number
}

export type NativeSearchResponse = {
  ok: boolean
  result: NativeSessionHit[]
  bootstrapping?: boolean
}

export type NativeSessionHit = {
  sessionId: string
  runtimeId: string
  cwd: string
  summary: string
  updatedAt: string
  snippet?: string
}
