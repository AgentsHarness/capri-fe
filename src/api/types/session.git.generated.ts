// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export const GitFileChangeTypeValues = ["create","edit","delete","rename","copy","typechange","untracked"] as const
export type GitFileChangeType = typeof GitFileChangeTypeValues[number]

export type GitBranch = {
  name: string
  current?: boolean
  upstream?: string
  commit?: string
}

export type GitBranchesData = {
  branches: GitBranch[]
  repoRoot?: string
}

export type GitDiffsData = {
  files: GitFileChange[]
}

export type GitFileChange = {
  path: string
  oldPath?: string
  "type": GitFileChangeType
  staged?: boolean
  additions: number
  deletions: number
  patch?: string
  patchBytes?: number
  patchLines?: number
  oldText?: string
  newText?: string
}

export type GitReadFile = {
  path: string
  version: string
  content: string
  isBinary?: boolean
}

export type GitReadFilesData = {
  files: GitReadFile[]
  errors?: unknown[]
}

export type GitRepoState = {
  mergeInProgress: boolean
  rebaseInProgress: boolean
  cherryPickInProgress: boolean
  conflicts: string[]
  conflictCount: number
}

export type GitStashItem = {
  index: number
  ref: string
  hash: string
  date: string
  message: string
}

export type GitStatusData = {
  root?: string
  mainRoot?: string
  isWorktree?: boolean
  branch?: string
  commit?: string
  upstream?: string
  remoteUrl?: string
  ahead?: number
  behind?: number
  staged: GitFileChange[]
  unstaged: GitFileChange[]
}
