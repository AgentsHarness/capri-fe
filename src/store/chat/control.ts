import { turnIsLive } from './turnStatus'
import { usePromptQueue } from '../promptQueue'
import type { ChatState, SetState } from './types'

// While busy the queue strip tracks acceptance and the selected behavior.
export function sendControlPrompt(
  get: () => ChatState,
  set: SetState,
  text: string,
  feedback: string,
): void {
  const st = get()
  if (turnIsLive(st)) {
    if (!st.sessionId) return
    usePromptQueue.getState().enqueue(
      {
        text,
        blocks: [{ type: 'text', text }],
      },
      st.sessionId,
    )
    return
  }
  void st.send(text)
  set({ statusText: feedback })
}
