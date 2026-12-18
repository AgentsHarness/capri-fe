// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { contentFromDraft, initialDrafts, parseElicitFields, safeHttpUrl } from './mcpElicit'

describe('mcp elicit schema', () => {
  it('retains typed values while checking provider limits and choice identities', () => {
    const fields = parseElicitFields({
      required: ['count', 'tags'],
      properties: {
        count: { type: 'integer', minimum: 0, maximum: 3 },
        value: { type: 'number', minimum: -1, maximum: 1 },
        tags: { type: 'array', minItems: 1, maxItems: 2, items: { anyOf: [{ const: 'a' }, { const: 'b' }] } },
        note: { type: 'string', minLength: 1, maxLength: 1 },
        ['__proto__']: { type: 'boolean', default: false },
      },
    })
    const draft = { ...initialDrafts(fields), count: '0', value: '-0.1', tags: [1], note: '🎧' }
    expect(contentFromDraft(fields, draft)).toEqual({
      ok: true, content: { count: 0, value: -0.1, tags: ['b'], note: '🎧', ['__proto__']: false },
    })
    for (const bad of [{ count: '4' }, { count: '1.5' }, { value: '-1.1' }, { tags: [0, 0] }, { tags: [3] }, { note: '🎧a' }]) {
      expect(contentFromDraft(fields, { ...draft, ...bad }).ok).toBe(false)
    }
  })

  it('parses string, enum, boolean and builds accept content', () => {
    const fields = parseElicitFields({
      type: 'object',
      required: ['email'],
      properties: {
        email: { type: 'string', title: '邮箱' },
        level: { type: 'string', enum: ['low', 'high'], enumNames: ['低', '高'], default: 'high' },
        agree: { type: 'boolean', default: true },
      },
    })
    expect(fields.map((f) => f.kind)).toEqual(['string', 'single', 'boolean'])
    const draft = initialDrafts(fields)
    draft.email = 'a@b.c'
    const built = contentFromDraft(fields, draft)
    expect(built).toEqual({
      ok: true,
      content: { email: 'a@b.c', level: 'high', agree: true },
    })
  })

  it('refuses a missing required field and a non-http url', () => {
    const fields = parseElicitFields({
      type: 'object',
      required: ['n'],
      properties: { n: { type: 'integer', title: '数量' } },
    })
    expect(contentFromDraft(fields, initialDrafts(fields)).ok).toBe(false)
    expect(safeHttpUrl('https://example.com/auth')).toMatch(/^https:/)
    expect(safeHttpUrl('javascript:alert(1)')).toBeNull()
    expect(safeHttpUrl('https://user:pw@example.com')).toBeNull()
  })
})
