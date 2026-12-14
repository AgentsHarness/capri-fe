import { useEffect, useState } from 'react'
import { transport } from '../../api/client'
import { findField } from '../../api/rpc/core'
import { useChatStore } from '../../store/chat'
import { workspaceMode, workspaceScope } from '../../store/chat/workspace'

export type WorktreeGateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ready'; repoRoot: string }
  | { status: 'not-repo'; reason: string }

export const NOT_A_GIT_REPO_TEXT = '该目录不是 git 仓库'

async function probe(cwd: string, local: boolean): Promise<WorktreeGateState> {
  try {
    if (local) {
      const status = await transport.workspaceGitStatus({ cwd })
      if (status.subdirectory) return { status: 'not-repo', reason: '请先选择仓库根目录' }
      if (status.root && !status.commit) return { status: 'not-repo', reason: '请先创建初始提交' }
      if (status.root && status.commit) return { status: 'ready', repoRoot: status.root }
    } else {
      const raw = await transport.gitRepoRoot({ cwd })
      const root = findField(raw, 'gitRoot') ?? findField(raw, 'git_root')
      if (typeof root === 'string' && root.trim()) return { status: 'ready', repoRoot: root }
    }
    return { status: 'not-repo', reason: NOT_A_GIT_REPO_TEXT }
  } catch (e) {
    return { status: 'not-repo', reason: `${NOT_A_GIT_REPO_TEXT}（探测失败：${e instanceof Error ? e.message : String(e)}）` }
  }
}

// Keep only this mounted view's result. A path may point to a different
// checkout after git init, checkout, a reconnect or a device switch.
export function useWorktreeGate(cwd?: string): WorktreeGateState {
  const scope = useChatStore(workspaceScope)
  const revision = useChatStore((s) => s.workspaceGitRevision)
  const local = useChatStore(workspaceMode) === 'host'
  const [result, setResult] = useState<{ scope: string; state: WorktreeGateState }>()
  useEffect(() => {
    if (!cwd) return
    let active = true
    let seq = 0
    const refresh = () => {
      const request = ++seq
      setResult(undefined)
      void probe(cwd, local).then((state) => {
        if (active && request === seq) setResult({ scope, state })
      })
    }
    refresh()
    window.addEventListener('focus', refresh)
    const off = transport.onEvent?.((event) => {
      if (event.type === 'git_head_changed') refresh()
    })
    return () => {
      active = false
      window.removeEventListener('focus', refresh)
      off?.()
    }
  }, [scope, cwd, local, revision])
  if (!cwd) return { status: 'idle' }
  return result?.scope === scope ? result.state : { status: 'checking' }
}
