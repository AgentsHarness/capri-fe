import { transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'

const rpc = () => transport.providers.codex

export const codexCatalogs: RuntimeFeatures = {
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
  mcp: {
    key: 'codex.mcp', session: true,
    list: (sessionId, cwd) => rpc().mcpList({ sessionId: sessionId!, cwd }),
  },
  mcpResource: { key: 'codex.mcp', session: true, read: params => rpc().mcpRead(params) },
  mcpCall: { key: 'codex.mcp.call', session: true, idle: true, call: params => rpc().mcpCall(params) },
}
