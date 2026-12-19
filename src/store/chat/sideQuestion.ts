import { paneService } from '../paneScope'
import { native } from '../../api/rpc/native'
import type { ScrollEntry } from '../../api/types/scroll'
import { chatFor } from './store'
import { toastFor } from '../toast'
import { nid } from './ids'
import { nativeScope, nativeFor } from './native'

export type SideQuestion = Extract<ScrollEntry, { kind: 'btw' }>
type Message = { content?: { type: string; text?: string }[] }
type Event = { type: string; data: Message & { message?: Message; source?: { kind: string }; reason?: { kind: string } } }
export type SideReply = { status: string; items: Event[]; total: number }

export function sideText(events: Event[]) {
  const text = (event: Event) => (event.data.message ?? event.data).content?.filter(c => c.type === 'text').map(c => c.text).join('\n')
  const messages = events.filter(event => event.type === 'assistant/message' ||
    (event.type === 'user/message' && event.data.source?.kind === 'user')).reverse()
  const first = messages.find(item => item.type === 'user/message')
  const question = first && text(first)
  const answer = messages.filter(item => item !== first)
    .map(item => item.type === 'user/message' ? '**/btw** ' + text(item) : text(item)).filter(Boolean).join('\n\n')
  const stopped = events.some(event => event.type === 'turn/end' && event.data.reason?.kind === 'aborted')
  return { question, answer: answer || (stopped ? '已停止' : '') }
}

export const sideQuestionsFor = paneService((pane) => {
  const { pushToast } = toastFor(pane)
  const { useChatStore } = chatFor(pane)
  const { runNative } = nativeFor(pane)

  function patchSide(id: string, change: Partial<SideQuestion>) {
    useChatStore.setState(s => {
      const index = s.entries.findIndex(e => e.id === id)
      const entry = s.entries[index]
      if (entry?.kind !== 'btw') return s
      const entries = [...s.entries]
      entries[index] = { ...entry, ...change }
      return { entries }
    })
  }

  async function askSideQuestion(question: string) {
    const scope = nativeScope(useChatStore.getState(), native.askSide)
    if (!scope) return
    if (!question) {
      pushToast('请在 /btw 后输入问题')
      return
    }
    const id = nid()
    useChatStore.setState(s => ({ entries: [...s.entries, { id, kind: 'btw', question, open: true, streaming: true }] }))
    try {
      const side = await runNative(scope, native.askSide, { text: question }) as { id: string; error?: string }
      patchSide(id, { sideId: side.id, streaming: !side.error, error: side.error })
    } catch (error) {
      if (scope === nativeScope(useChatStore.getState(), native.askSide)) patchSide(id, { error: String(error), streaming: false })
    }
  }

  return { patchSide, askSideQuestion }
})

export const { patchSide, askSideQuestion } = sideQuestionsFor()
