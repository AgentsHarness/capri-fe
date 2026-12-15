import { newIdempotencyKey } from '../idempotency'
import type { TransportCore } from '../transport'
import { SESSION_PATH } from '../types/session.generated'
import type { DSHTeamChange, DSHTeamState, DSHTeamTask, Target } from '../types/session.payloads.generated'
import type { AgentSkill } from '../types/sessions'
import { isJsonObject, postResult } from './core'

function taskStrings(value: unknown, label: string): string[] | undefined {
  if (value == null) return
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new Error(label + '格式错误')
  }
  return value
}

// Never offer an edit unless the snapshot identifies a task and its exact revision.
function teamState(raw: unknown): DSHTeamState {
  if (!isJsonObject(raw) || typeof raw.enabled !== 'boolean' || !Array.isArray(raw.tasks)) {
    throw new Error('团队状态格式错误')
  }
  const ids = new Set<string>()
  const tasks = raw.tasks.map((row): DSHTeamTask => {
    if (!isJsonObject(row) || typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id) ||
      typeof row.subject !== 'string' || typeof row.status !== 'string' || typeof row.ready !== 'boolean' ||
      typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1) {
      throw new Error('团队任务格式错误')
    }
    ids.add(row.id)
    return {
      id: row.id, subject: row.subject, status: row.status, ready: row.ready, revision: row.revision,
      blockedBy: taskStrings(row.blockedBy, '任务依赖') ?? [],
      writeScopes: taskStrings(row.writeScopes, '写入范围'),
      writeScopeWarnings: taskStrings(row.writeScopeWarnings, '写入冲突提醒'),
      description: typeof row.description === 'string' ? row.description : '',
      ownerName: typeof row.ownerName === 'string' ? row.ownerName : undefined,
    }
  })
  return { enabled: raw.enabled, tasks }
}

export const dshRpc = {
  async team(this: TransportCore, target: Target): Promise<DSHTeamState> {
    return teamState(await postResult(this, SESSION_PATH.DSHTeam, { ...target, runtimeId: 'dsh' }))
  },

  async updateTeam(this: TransportCore, target: Target, change: DSHTeamChange, key?: string): Promise<DSHTeamState> {
    const result = await postResult(this, SESSION_PATH.DSHTeamUpdate, { ...change, ...target, runtimeId: 'dsh' }, {
      idempotencyKey: key ?? newIdempotencyKey(),
    })
    return teamState(result)
  },

  async skillsList(this: TransportCore, target: Target): Promise<AgentSkill[]> {
    const result = await postResult(this, SESSION_PATH.DSHSkills, { ...target, runtimeId: 'dsh' })
    if (!Array.isArray(result)) throw new Error('技能列表格式错误')
    return result.map((skill): AgentSkill => {
      if (!isJsonObject(skill) || typeof skill.name !== 'string' || !skill.name.trim()) throw new Error('技能格式错误')
      return {
        name: skill.name,
        qualifiedName: typeof skill.qualifiedName === 'string' ? skill.qualifiedName : undefined,
        scope: typeof skill.scope === 'string' ? skill.scope : undefined,
        enabled: typeof skill.enabled === 'boolean' ? skill.enabled : undefined,
        description: typeof skill.description === 'string' ? skill.description : undefined,
        argHint: typeof skill.argHint === 'string' ? skill.argHint : undefined,
        userInvocable: typeof skill.userInvocable === 'boolean' ? skill.userInvocable : undefined,
      }
    })
  },
}
