// @vitest-environment node
import { expect, it } from 'vitest'
import { nativeSections } from '../providers'
import { actionBody, initialDraft, type NativeAction } from './forms'
import { streamControls } from './codexStreams'
import { panelControls, terminalControls } from './dsh'
import { grokTerminalControls } from './grok'

const target = { sessionId: 'owned', cwd: '/work/tree' }

it('imports Grok history into a fresh UUID while keeping the request bound to the active session', () => {
  const item = nativeSections.grok.flatMap(s => s.actions).find(a => a.path.endsWith('/session-import'))!
  const first = initialDraft(item, target)
  const next = initialDraft(item, target)
  expect(first.newSessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  expect(first.newSessionId).not.toEqual(next.newSessionId)
  expect(() => actionBody(item, first, target, 'grok')).toThrow()
  const state = { summary: { title: 'Restored' } }
  const request = actionBody(item, { ...first, state: JSON.stringify(state) }, target, 'grok')
  expect(request).toEqual({ ...target, runtimeId: 'grok', newSessionId: first.newSessionId, state })
})

it('keeps every panel group, action and field reachable, without overriding session identity', () => {
  for (const [runtime, sections] of Object.entries(nativeSections)) {
    const groups = sections.map(s => s.name)
    expect(new Set(groups).size, runtime).toBe(groups.length)
    for (const group of sections) {
      const titles = group.actions.map(a => a.title)
      expect(new Set(titles).size, group.name).toBe(titles.length)
      for (const action of group.actions) {
        const fields = action.fields ?? []
        const names = fields.map(f => f.name)
        const id = `${runtime}/${group.name}/${action.title}`
        expect(new Set(names).size, id).toBe(names.length)
        expect(names.filter(name => ['action', 'runtimeId', 'sessionId', 'cwd'].includes(name)), id).toEqual([])
        const initial = initialDraft(action, target)
        for (const f of fields) {
          if (f.choices && !f.optional) expect(f.choices, id).toContain(initial[f.name])
          if (!f.when) continue
          const controller = fields.slice(0, fields.indexOf(f)).find(other => other.name === f.when?.key)
          expect(controller, id).toBeDefined()
          for (const value of f.when.values) expect(controller?.choices ?? [true, false], id).toContain(value)
        }
      }
    }
  }
})

it('only submits active form values, including a switch away from a previous invalid JSON draft', () => {
  const batch = nativeSections.grok.flatMap(s => s.actions).find(a => a.key === 'grok.batch')!
  const draft = { ...initialDraft(batch, target), prompt: 'old', promptFile: '/project/prompt', blocks: 'not json',
    system: 'old', useSystemFile: true, systemFile: '/project/config', inputType: '文件', deltas: true,
    turns: '2', runtimeId: 'other', sessionId: 'elsewhere', cwd: '/root' }
  const body = actionBody(batch, draft, target, 'grok')
  expect(body).toMatchObject({ ...target, runtimeId: 'grok', turns: 2, systemFile: '/project/config', promptFile: '/project/prompt' })
  for (const field of ['prompt', 'blocks', 'inputType', 'useSystemFile', 'system', 'deltas']) expect(body).not.toHaveProperty(field)
  expect(() => actionBody(batch, { ...draft, inputType: '内容块' }, target, 'grok')).toThrow()
  expect(() => actionBody(batch, { ...draft, turns: '1.1' }, target, 'grok')).toThrow()
})

it('excludes the previous model when switching back to file-only completion', () => {
  const action = nativeSections.grok.flatMap(s => s.actions).find(item => item.action === 'suggest')!
  const draft = { ...initialDraft(action, target), text: 'src/', includeAi: true, model: 'custom' }
  expect(actionBody(action, draft, target, 'grok')).toMatchObject({ includeAi: true, model: 'custom' })
  const body = actionBody(action, { ...draft, tokenOnly: true }, target, 'grok')
  expect(body).not.toHaveProperty('model')
  expect(body).not.toHaveProperty('includeAi')
})

it('serializes stream inputs exactly and allows polling through the registered action objects', () => {
  for (const [provider, controls] of [['dsh', [terminalControls, panelControls]], ['codex', Object.values(streamControls)],
    ['grok', Object.values(grokTerminalControls)]] as const) {
    const registered: NativeAction[] = nativeSections[provider].flatMap(s => s.actions)
    for (const control of controls) {
      for (const action of Object.values(control)) expect(registered.some(a => a === action)).toBe(true)
      const draft = { streamId: 'selected', text: '  \n ', newline: true, after: '10' }
      const read = actionBody(control.read, draft, target, provider)
      expect(read).toMatchObject({ streamId: 'selected', ...target })
      if (provider === 'codex') expect(read).toHaveProperty('after', 10)
      if (control.input) expect(actionBody(control.input, draft, target, provider)).toMatchObject({ text: '  \n ', streamId: 'selected' })
    }
  }
})
