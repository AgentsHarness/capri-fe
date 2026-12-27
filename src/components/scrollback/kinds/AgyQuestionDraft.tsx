import { useState, type ReactNode } from 'react'
import type { ScrollEntry } from '../../../api/types'
import { usePane } from '../../../hooks/usePane'
import { agyQuestions } from '../../../scrollback/agyQuestions'
import { hostDisconnected, viewRuntime } from '../../../store/chat/runtimes'
import { workspaceScope } from '../../../store/chat/workspace'

// Chat fallback for agy 1.6.3 failures and 1.6.4 waiting questions. Older
// Hosts replay the latter as completed. A live form owns its own reply.
export function AgyQuestionDraft({ entry, children }: {
  entry: Extract<ScrollEntry, { kind: 'tool' }>
  children?: ReactNode
}) {
  const { useChatStore } = usePane()
  const current = useChatStore(s => !!s.sessionId && !s.guestIdentity && viewRuntime(s) === 'agy' &&
    s.conn !== 'busy' && !s.xaiRequests.length &&
    s.entries.findLast(e => e.kind === 'user' || e.kind === 'tool' || e.kind === 'assistant')?.id === entry.id)
  const locked = useChatStore(s => hostDisconnected(s) || !!s.composerDraftLen)
  const [choices, setChoices] = useState<Record<number, string[]>>({})
  if (!current) return children
  const questions = agyQuestions(entry.raw)
  if (!questions.length) return children

  const draft = () => {
    const state = useChatStore.getState()
    if (state.composerDraftLen || state.guestIdentity || hostDisconnected(state)) return
    const text = questions.map((q, i) => '回答「' + q.question + '」：' + choices[i].join('、')).join('\n')
    useChatStore.setState({ branchDraft: { scope: workspaceScope(state), text } })
  }
  return (
    <div data-no-fold className="my-2 grid gap-3 pl-5 font-ui text-sm">
      {questions.map((q, i) => (
        <fieldset key={i} className="min-w-0">
          <legend className="mb-1 break-words">{q.question}</legend>
          <div className="flex flex-wrap gap-1.5">
            {q.options.map((option, index) => {
              const selected = choices[i] ?? []
              const checked = selected.includes(option)
              return <button type="button" key={index} aria-pressed={checked}
                className="min-h-8 max-w-full break-words rounded-lg border border-gn-prompt-border px-3 text-left hover:bg-gn-bg-highlight aria-pressed:border-gn-cyan aria-pressed:text-gn-cyan"
                onClick={() => {
                  const next = checked ? selected.filter(value => value !== option) : [...selected, option]
                  setChoices({ ...choices, [i]: q.multiple ? next : [option] })
                }}>{option}</button>
            })}
          </div>
        </fieldset>
      ))}
      <button type="button" onClick={draft} disabled={locked || questions.some((_, i) => !choices[i]?.length)}
        className="min-h-8 justify-self-start text-gn-cyan disabled:opacity-40">填入回复</button>
    </div>
  )
}
