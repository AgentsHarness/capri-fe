import { paneService } from '../store/paneScope'
import { chatFor } from '../store/chat/store'
import { feature } from '../store/chat/extensions'
import { native } from '../api/rpc/native'
import { sideQuestionsFor } from '../store/chat/sideQuestion'
import { nativeScope } from '../store/chat/native'
import { uiFor } from '../store/ui'
import type { SlashCommand } from './registry'

export const dshCommandsFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)
  const { useUiStore } = uiFor(pane)
  const { askSideQuestion } = sideQuestionsFor(pane)

  const dshCommands: SlashCommand[] = [
    {
      name: 'loop', description: '为当前会话创建固定间隔的日程', argHint: '[间隔] [提示词]',
      extension: { key: 'dsh.schedule', manage: true, when: 'session' },
      run: args => {
        const text = args.trim()
        const scope = nativeScope(useChatStore.getState(), native.newSchedule)
        if (!scope) return
        const interval = /^(\d+)([smhd])(?:\s+|$)/.exec(text)
        const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }
        const seconds = interval ? Number(interval[1]) * units[interval[2]] : undefined
        const prompt = text.slice(interval?.[0].length ?? 0)
        useUiStore.getState().openOverlay({ kind: 'schedule', scope, seconds: seconds ?? 300, prompt })
      },
    },
    {
      name: 'btw', description: '单独提问，回答显示在当前消息流', argHint: '<问题>',
      extension: { key: 'dsh.sidechat', manage: true, when: 'session' },
      run: args => askSideQuestion(args.trim()),
    },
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

  return { dshCommands }
})

export const { dshCommands } = dshCommandsFor()
