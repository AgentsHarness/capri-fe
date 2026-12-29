import type { GitLogEntry as WireGitLogEntry } from './session.payloads.generated'
import type { BashCommandScope, ToolCall as WireToolCall } from './session.extensions.generated'

export type {
  GitBranch,
  GitBranchesData,
  GitDiffsData,
  GitFileChange,
  GitFileChangeType,
  GitReadFile,
  GitReadFilesData,
  GitRepoState as GitRepoStateData,
  GitStashItem,
  GitStatusData,
} from './session.git.generated'

export type { BashCommandScope } from './session.extensions.generated'

export type ToolCall = WireToolCall & {
  [k: string]: unknown
}

/**
 * TUI `McpScopeSelection` (xai-grok-workspace permission/prompter.rs,
 * serde tag = "kind", snake_case variants) — the response `_meta` the TUI
 * attaches when the user picks "always allow" on an MCP prompt:
 *   {"kind": "tool",   "tool_name": "<server>__<tool>"}  → exact tool
 *   {"kind": "server", "server": "<server>"}             → whole server
 * The host checks the selection against the tool and server in the card.
 */
export type McpScopeSelection =
  | { kind: 'tool'; tool_name: string }
  | { kind: 'server'; server: string }

/** Structured "always allow" scope — bash or MCP encoding. */
export type PermissionScope = BashCommandScope | McpScopeSelection

/** Git commit log entry (/api/git/log). */
export type GitLogEntry = Omit<WireGitLogEntry, 'parents'> & Partial<Pick<WireGitLogEntry, 'parents'>>

/** Public metadata shared by direct reads and live advertisements. */
export type { Command as AgentCommand } from './session.payloads.generated'
