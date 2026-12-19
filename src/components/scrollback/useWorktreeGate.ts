import { usePane } from '../../hooks/usePane'
import { useEffect, useState } from 'react'
import { workspaceCan, workspaceScope } from '../../store/chat/workspace'

export type WorktreeGateState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'ready'; repoRoot: string }
  | { status: 'not-repo'; reason: string }

export const NOT_A_GIT_REPO_TEXT = '该目录不是 git 仓库'

async function probe(transport: import('../../api/client').Transport, cwd: string): Promise<WorktreeGateState> {
  try {
    const status = await transport.workspaceGitStatus({ cwd })
    if (status.subdirectory) return { status: 'not-repo', reason: '请先选择仓库根目录' }
    if (status.root && !status.commit) return { status: 'not-repo', reason: '请先创建初始提交' }
    if (status.root && status.commit) return { status: 'ready', repoRoot: status.root }
    return { status: 'not-repo', reason: NOT_A_GIT_REPO_TEXT }
  } catch (e) {
    return { status: 'not-repo', reason: `${NOT_A_GIT_REPO_TEXT}（探测失败：${e instanceof Error ? e.message : String(e)}）` }
  }
}

// Keep only this mounted view's result. A path may point to a different
// checkout after git init, checkout, a reconnect or a device switch.
export function useWorktreeGate(cwd?: string): WorktreeGateState {
  const { transport, useChatStore } = usePane()
  const scope = useChatStore(workspaceScope)
  const revision = useChatStore((s) => s.workspaceGitRevision)
  const available = useChatStore(s => workspaceCan(s, 'worktree') && workspaceCan(s, 'gitRead'))
  const [result, setResult] = useState<{ scope: string; state: WorktreeGateState }>()
  useEffect(() => {
    if (!cwd || !available) return
    let active = true
    let seq = 0
    const refresh = () => {
      const request = ++seq
      setResult(undefined)
      void probe(transport, cwd).then((state) => {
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
  }, [transport, scope, cwd, available, revision])
  if (!cwd || !available) return { status: 'idle' }
  return result?.scope === scope ? result.state : { status: 'checking' }
}
