import { useChatStore } from '../store/chat'
import { feature } from '../store/chat/extensions'
import { useUiStore } from '../store/ui'
import type { SlashCommand } from './registry'

export const dshCommands: SlashCommand[] = [
  {
    name: 'team',
    extension: { key: 'dsh.team', when: 'session' },
    description: '打开团队任务面板',
    run: () => {
      if (feature(useChatStore.getState(), 'team')) useUiStore.getState().openOverlay({ kind: 'dsh-team' })
    },
  },
  {
    name: 'skills',
    extension: { key: 'dsh.skills', when: 'session' },
    description: '浏览和调用当前会话的技能',
    run: () => useChatStore.getState().openExtensions('skills'),
  },
]
