import { ChevronRight } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { usePane } from '../../hooks/usePane'
import type { PatchFile } from '../../scrollback/patchEdits'
import { makeRelativePath } from '../../scrollback/toolPaths'
import { AssistantLink } from '../ui/AssistantLink'

export function EditFile({ file, children }: { file: PatchFile; children: ReactNode }) {
  const { useChatStore } = usePane()
  const cwd = useChatStore(s => s.historyCwd ?? s.cwd)
  const [open, setOpen] = useState(true)
  const path = makeRelativePath(file.path, cwd)
  const deleted = file.changeType === 'delete'
  return (
    <section>
      <div className="flex min-w-0 items-center gap-1.5 py-1 font-mono text-[12px]">
        {file.lines.length > 0 && (
          <button
            type="button"
            className="shrink-0 rounded p-1 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
            aria-label={`${open ? '折叠' : '展开'} ${path}`}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <ChevronRight size={14} className={open ? 'rotate-90' : ''} />
          </button>
        )}
        <span className="min-w-0 break-all">
          {file.oldPath && <span className="text-gn-muted">{makeRelativePath(file.oldPath, cwd)} → </span>}
          {deleted ? <s>{path}</s> : <AssistantLink href={encodeURIComponent(file.path)}>{path}</AssistantLink>}
        </span>
        <span className="ml-auto shrink-0 tabular-nums text-gn-diff-ins-fg">+{file.insertions}</span>
        <span className="shrink-0 tabular-nums text-gn-diff-del-fg">−{file.deletions}</span>
      </div>
      {open && file.lines.length > 0 && children}
    </section>
  )
}
