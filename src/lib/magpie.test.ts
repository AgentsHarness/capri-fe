import { describe, expect, it } from 'vitest'
import { quotaWindow } from './magpie'

describe('Magpie 额度窗口', () => {
  it('区分百分比、积分消耗和未给出的用量', () => {
    const credits = quotaWindow({ name: 'C', limit: 800, amount: 100, remaining: 87.5, unit: 'credits' })
    expect(credits.detail).toContain('700 / 800')
    expect(quotaWindow({ name: 'new', limit: 500, used: 0 }).detail).toContain('500 / 500')
    expect(quotaWindow({ name: 'no data', limit: 500 }).available).toBeUndefined()
    expect(quotaWindow({ name: 'amount', amount: 60, limit: 80 }).available).toBe(25)
    expect(quotaWindow({ name: 'unlimited', amount: 1, limit: 0 }).available).toBeUndefined()
    expect(quotaWindow({ name: 'empty', remaining: 0, used: 0 }).available).toBe(0)
    expect(quotaWindow({ name: 'over', used: 110 }).available).toBe(0)
  })
})
