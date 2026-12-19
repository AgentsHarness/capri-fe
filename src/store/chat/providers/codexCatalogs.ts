import type { Transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'
import { sessionMcp } from './mcp'

export function codexCatalogs(transport: Transport): RuntimeFeatures {
  const rpc = () => transport.providers.codex

  return {
    ...sessionMcp(transport, 'codex'),
    manageHooks: { key: 'codex.hooks', session: true, manage: true, change: (id, hook) => rpc().changeHook(id, hook) },
    skills: {
      key: 'codex.skills', session: true,
      load: (sessionId, cwd) => rpc().skillsList({ sessionId, cwd }),
    },
    skillInput: {
      key: 'codex.skills', session: true,
      blocks: (skill, args) => [
        { type: 'text', text: ['$' + skill.name, args].filter(Boolean).join(' ') },
        { type: 'skill', name: skill.name, id: skill.id },
      ],
    },
    manageSkills: {
      key: 'codex.skills', session: true, manage: true, idle: true,
      toggle: params => rpc().toggleSkill(params),
    },
    plugins: {
      key: 'codex.plugins', session: true,
      load: (sessionId, cwd) => rpc().pluginsList({ sessionId, cwd }),
    },
    hooks: {
      key: 'codex.hooks', session: true,
      load: (sessionId, cwd) => rpc().hooksList({ sessionId, cwd }),
    },
  }
}
