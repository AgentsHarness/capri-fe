// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KEY } from './keys'

const store = window.localStorage

describe('key 注册表命名约定', () => {
  it('全部 key 统一 capri-fe. 前缀', () => {
    const values: string[] = Object.values(KEY)
    for (const v of values) expect(v.startsWith('capri-fe.')).toBe(true)
    // 不许有重复名（两个语义抢同一个键 = 互相覆盖）
    expect(new Set(values).size).toBe(values.length)
  })

  it('不再有任何旧前缀的字面量', () => {
    for (const v of Object.values(KEY)) {
      expect(v).not.toMatch(/^acpfe[.-]/)
      expect(v).not.toMatch(/^acp-fe[.-]/)
      expect(v).not.toMatch(/^capri-fe-/)
    }
  })
})

describe('storage.ts 读写约定', () => {
  beforeEach(() => {
    store.clear()
    vi.resetModules()
  })

  it('写入走新名，不会产出旧前缀', async () => {
    const { saveStr } = await import('./storage')
    saveStr(KEY.defaultSelectedPermission, 'allow_once')
    expect(store.getItem('capri-fe.defaultSelectedPermission')).toBe('allow_once')
    expect(store.getItem('acpfe.defaultSelectedPermission')).toBeNull()
  })
})
