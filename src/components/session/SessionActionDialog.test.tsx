import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { slashCommands } from '../../commands/registry'
import { useChatStore } from '../../store/chat'
import { useThemeStore } from '../../store/theme'
import { useUiStore } from '../../store/ui'
import { connectedRuntime } from '../../test/runtime'
import { SessionActionDialog } from './SessionActionDialog'

const run = (name: string) => slashCommands.find(cmd => cmd.name === name)!.run('')
const remove = vi.fn()
const rename = vi.fn()

beforeEach(() => {
  // jsdom doesn't implement the native top layer.
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  useThemeStore.setState({ preference: 'codex' })
  useChatStore.setState({ ...connectedRuntime('grok', { nativeDirectDelete: true }), sessionId: 'one', cwd: '/project', deleteSession: remove, renameSession: rename })
})

afterEach(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  useUiStore.setState({ overlay: null })
  useChatStore.setState(useChatStore.getInitialState(), true)
  useThemeStore.setState(useThemeStore.getInitialState(), true)
  vi.clearAllMocks()
})

it('discards a pending deletion when the host changes, even for the same session id', () => {
  run('delete')
  render(<SessionActionDialog />)
  expect(screen.getByRole('dialog')).toBeVisible()
  act(() => useChatStore.setState({ hostId: 'other' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(remove).not.toHaveBeenCalled()
})

it('only deletes after confirmation and uses the original workspace', () => {
  run('delete')
  render(<SessionActionDialog />)
  fireEvent.click(screen.getByRole('button', { name: '取消' }))
  expect(remove).not.toHaveBeenCalled()
  act(() => { run('delete') })
  fireEvent.click(screen.getByRole('button', { name: '永久删除' }))
  expect(remove).toHaveBeenCalledExactlyOnceWith('one', '/project')
})

it('ignores blank titles and IME composition before accepting Enter', () => {
  run('rename')
  render(<SessionActionDialog />)
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: '  ' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  fireEvent.change(input, { target: { value: ' 新标题 ' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(rename).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(rename).toHaveBeenCalledExactlyOnceWith('新标题')
})
