// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  rowMatchesQuery,
  rowStatus,
  toolCountOf,
  type McpRow,
} from './mcpPanel'

it('只计算启用的工具，目录缺失时使用运行时计数', () => {
  const row = { name: 'fs', tools: [{ name: 'read' }, { name: 'write', enabled: false }], toolCount: 2 }
  expect(toolCountOf(row)).toBe(1)
  expect(toolCountOf({ ...row, enabled: false })).toBe(0)
  expect(toolCountOf({ ...row, tools: undefined })).toBe(2)
  expect(toolCountOf({ name: 'unknown' })).toBeUndefined()
  expect(toolCountOf({ name: 'empty', tools: [] })).toBe(0)
})

describe('rowStatus', () => {
  const base: McpRow = { name: 's' }

  it('事件流状态优先于列表侧标记', () => {
    expect(rowStatus({ ...base, status: 'connected', authRequired: true })).toBe('connected')
  })

  it('无状态时按 setupRequired / authRequired 推导', () => {
    expect(rowStatus({ ...base, setupRequired: true })).toBe('setup_required')
    expect(rowStatus({ ...base, authRequired: true })).toBe('needs_auth')
    expect(rowStatus(base)).toBeUndefined()
  })
})

describe('rowMatchesQuery', () => {
  const base: McpRow = { name: 'Files' }

  it('命中名称、来源、工具展示名和描述', () => {
    expect(rowMatchesQuery(base, 'files')).toBe(true)
    expect(rowMatchesQuery({ ...base, sourceLabel: 'plugin: local' }, 'local')).toBe(true)
    expect(rowMatchesQuery({ ...base, tools: [{ name: 'read', description: 'Open File' }] }, 'open')).toBe(true)
    expect(
      rowMatchesQuery(
        { ...base, tools: [{ name: 'read', displayName: 'Read File' }] },
        'file',
      ),
    ).toBe(true)
  })

  it('无命中返回 false', () => {
    expect(rowMatchesQuery({ ...base, tools: [{ name: 'read' }] }, 'write')).toBe(false)
    expect(rowMatchesQuery(base, 'other')).toBe(false)
  })
})
