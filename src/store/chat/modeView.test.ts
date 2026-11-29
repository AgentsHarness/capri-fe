import { describe, expect, it } from 'vitest'
import {
  inAlwaysApprove,
  inAuto,
  inPlan,
  normalizePermissionMode,
  permissionModeFromId,
  permissionModeId,
  permissionOf,
} from './modeView'

describe('normalizePermissionMode', () => {
  it('规范值原样返回，旧别名归一到同一维度', () => {
    expect(normalizePermissionMode('ask')).toBe('ask')
    expect(normalizePermissionMode('auto')).toBe('auto')
    expect(normalizePermissionMode('always-approve')).toBe('always-approve')
    expect(normalizePermissionMode('always_approve')).toBe('always-approve')
    expect(normalizePermissionMode('YOLO')).toBe('always-approve')
    expect(normalizePermissionMode('default')).toBe('ask')
    expect(normalizePermissionMode('normal')).toBe('ask')
  })

  it("plan 不是权限值；未知 / 非字符串按 ask", () => {
    expect(normalizePermissionMode('plan')).toBe('ask')
    expect(normalizePermissionMode('browser_use')).toBe('ask')
    expect(normalizePermissionMode(undefined)).toBe('ask')
    expect(normalizePermissionMode(null)).toBe('ask')
    expect(normalizePermissionMode(true)).toBe('ask')
  })
})

describe('permissionOf / inPlan', () => {
  it('permissionMode 是主来源，旧布尔作为只读兼容', () => {
    expect(permissionOf({})).toBe('ask')
    expect(permissionOf({ permissionMode: 'auto' })).toBe('auto')
    expect(permissionOf({ permissionMode: 'always_approve' })).toBe('always-approve')
    expect(permissionOf({ yoloMode: true })).toBe('always-approve')
    expect(permissionOf({ autoMode: true })).toBe('auto')
    // 旧快照里 yolo 优先于冲突的 permissionMode，与旧 badge 一致。
    expect(permissionOf({ permissionMode: 'ask', yoloMode: true })).toBe('always-approve')
    expect(inAlwaysApprove({ permissionMode: 'always-approve' })).toBe(true)
    expect(inAuto({ permissionMode: 'auto' })).toBe(true)
  })

  it('plan 独立于权限，permissionMode plan 只作 legacy plan 信号', () => {
    expect(inPlan({ planMode: true })).toBe(true)
    expect(inPlan({ planMode: true, permissionMode: 'auto' })).toBe(true)
    expect(inPlan({ permissionMode: 'plan' })).toBe(true)
    expect(inPlan({ permissionMode: 'always-approve' })).toBe(false)
  })
})

describe('permissionModeId / permissionModeFromId', () => {
  it('ask ↔ normal，其余同名', () => {
    expect(permissionModeId('ask')).toBe('normal')
    expect(permissionModeId('auto')).toBe('auto')
    expect(permissionModeId('always-approve')).toBe('always-approve')
    expect(permissionModeFromId('normal')).toBe('ask')
    expect(permissionModeFromId('auto')).toBe('auto')
    expect(permissionModeFromId('always-approve')).toBe('always-approve')
    expect(permissionModeFromId('bogus')).toBe('ask')
  })
})
