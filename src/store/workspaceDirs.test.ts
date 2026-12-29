// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { recentWorkspaceDirs } from './workspaceDirs'

const group = (cwd: string, sessions: Array<{ sessionId: string; updatedAt?: string }> = []) => ({
  cwd,
  label: cwd,
  sessions: sessions.map((s) => ({ ...s, cwd })),
})

describe('recentWorkspaceDirs', () => {
  it('按目录里最近一条会话的时间从新到旧排，时间相同保持原顺序', () => {
    const dirs = recentWorkspaceDirs(
      [
        group('/repo/old', [{ sessionId: 's1', updatedAt: '2026-01-01T00:00:00Z' }]),
        group('/repo/new', [{ sessionId: 's2', updatedAt: '2026-03-01T00:00:00Z' }]),
        group('/repo/mid', [
          { sessionId: 's3', updatedAt: '2026-01-01T00:00:00Z' },
          { sessionId: 's4', updatedAt: '2026-02-01T00:00:00Z' },
        ]),
        group('/repo/tie', [{ sessionId: 's5', updatedAt: '2026-03-01T00:00:00Z' }]),
      ],
      [],
    )
    expect(dirs).toEqual(['/repo/new', '/repo/tie', '/repo/mid', '/repo/old'])
  })

  it('补上 live 会话里没成组的目录，并按它的时间参与排序', () => {
    const dirs = recentWorkspaceDirs(
      [group('/repo/a', [{ sessionId: 's1', updatedAt: '2026-01-01T00:00:00Z' }])],
      [{ sessionId: 's2', cwd: '/repo/c', updatedAt: '2026-03-01T00:00:00Z' }],
    )
    expect(dirs).toEqual(['/repo/c', '/repo/a'])
  })

  it('live 的 status.lastActiveAt 也作为时间来源', () => {
    const dirs = recentWorkspaceDirs(
      [],
      [{ sessionId: 's1', cwd: '/repo/a', status: { state: 'idle', lastActiveAt: 2000 } }],
    )
    expect(dirs).toEqual(['/repo/a'])
  })

  it('跳过空 cwd、去重并按 limit 截断', () => {
    const dirs = recentWorkspaceDirs(
      [group(''), group('/repo/a', [{ sessionId: 's1', updatedAt: '2026-01-01T00:00:00Z' }]), group('/repo/a')],
      [{ sessionId: 's2' }, { sessionId: 's3', cwd: '  ' }],
      1,
    )
    expect(dirs).toEqual(['/repo/a'])
  })

  it('没有任何目录 → 空数组', () => {
    expect(recentWorkspaceDirs([], [])).toEqual([])
  })

  it('Windows 路径去除 \\\\?\\ 前缀并按盘符/大小写不敏感去重，保留最新拼写', () => {
    const dirs = recentWorkspaceDirs(
      [
        group('\\\\?\\D:\\aiwork', [{ sessionId: 's1', updatedAt: '2026-01-01T00:00:00Z' }]),
        group('d:\\aiwork\\', [{ sessionId: 's2', updatedAt: '2026-02-01T00:00:00Z' }]),
        group('D:\\program\\aipaste', [{ sessionId: 's3', updatedAt: '2026-01-10T00:00:00Z' }]),
        group('D:\\Program\\aipaste', [{ sessionId: 's4', updatedAt: '2026-03-01T00:00:00Z' }]),
        group('\\\\?\\UNC\\srv\\share\\dir', [{ sessionId: 's5', updatedAt: '2026-01-05T00:00:00Z' }]),
      ],
      [],
    )
    expect(dirs).toEqual(['D:\\Program\\aipaste', 'D:\\aiwork', '\\\\srv\\share\\dir'])
  })
})
