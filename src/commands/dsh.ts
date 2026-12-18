import { useChatStore } from '../store/chat'
import { feature } from '../store/chat/extensions'
import { openNative } from '../store/chat/native'
import { useUiStore } from '../store/ui'
import type { SlashCommand } from './registry'

export const dshCommands: SlashCommand[] = [
  {
    name: 'loop', description: '查看或创建 DSH 日程', argHint: '[间隔] [提示词]',
    extension: { key: 'dsh.schedule', when: 'session' },
    run: args => {
      const text = args.trim()
      if (!text) return openNative('日程')
      const interval = /^([1-9]\d*)([smhd])(?:\s+|$)/.exec(text)
      const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }
      const seconds = interval ? Number(interval[1]) * units[interval[2]] : undefined
      const prompt = text.slice(interval?.[0].length ?? 0)
      openNative('日程', { action: 'create', draft: {
        kind: 'every', seconds: Number.isSafeInteger(seconds) ? String(seconds) : '', prompt, title: Array.from(prompt).slice(0, 40).join(''),
      } })
    },
  },
  {
    name: 'btw', description: '查看或分出 DSH 旁路对话', argHint: '[问题]',
    extension: { key: 'dsh.sidechat', when: 'session' },
    run: args => openNative('旁路对话', args.trim() ? { action: 'create', draft: { text: args.trim() } } : undefined),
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
