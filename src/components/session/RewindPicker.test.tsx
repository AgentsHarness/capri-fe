import { StrictMode } from 'react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { useChatStore } from '../../store/chat'
import { workspaceScope } from '../../store/chat/workspace'
import { useUiStore } from '../../store/ui'
import { RewindPicker } from './RewindPicker'

const points = [
  { index: 0, entryId: 'first', summary: '相同问题', hasFileChanges: false },
  { index: 1, entryId: 'second', summary: '相同问题', hasFileChanges: true },
]
const rewindPoints = vi.fn()
const rewindExecute = vi.fn()
const rewindPreview = vi.fn()
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.resetAllMocks()
  rewindPoints.mockResolvedValue(points)
  rewindExecute.mockResolvedValue({ targetPromptIndex: 0 })
  rewindPreview.mockResolvedValue({ previewId: 'revision', cleanFiles: ['one'], conflicts: [{ path: 'two', conflictType: 'modified_externally' }] })
  useChatStore.setState({
    hostId: 'device', runtimeHost: 'device', cwd: '/ws', sessionId: 'opaque', conn: 'ready',
    sessions: [{ sessionId: 'opaque', cwd: '/ws', runtimeId: 'other' }],
    runtimes: [{ id: 'other', name: 'other', available: true, capabilityVersion: 5,
      capabilities: { rewindConversation: true, rewindFiles: true, rewindAll: true } }],
    workspace: { version: 1, gitWrite: true }, rewindPoints, rewindExecute, rewindPreview,
  })
  useUiStore.setState({ overlay: { kind: 'rewind', scope: workspaceScope(useChatStore.getState()) } })
})

describe('RewindPicker', () => {
  it('busy blocks discovery and execution', () => {
    useChatStore.setState({ conn: 'busy' })
    render(<RewindPicker />)
    fireEvent.keyDown(window, { key: 'Enter' })
    expect(rewindPoints).not.toHaveBeenCalled()
    expect(rewindExecute).not.toHaveBeenCalled()
  })

  it('keyboard selection preserves the native identifier, Enter cannot skip confirmation', async () => {
    render(<StrictMode><RewindPicker /></StrictMode>)
    await screen.findAllByText('相同问题')
    expect(rewindPoints).toHaveBeenCalledTimes(1)
    for (const key of ['ArrowDown', 'Enter', 'Enter']) fireEvent.keyDown(window, { key })
    expect(screen.getAllByRole('radio')).toHaveLength(1)
    expect(rewindExecute).not.toHaveBeenCalled()
    click('确认回退')
    await waitFor(() => expect(useUiStore.getState().overlay).toBeNull())
    expect(rewindExecute).toHaveBeenCalledWith(points[0], 'conversation_only', undefined, false)
  })

  it('cancel after reading file conflicts never executes', async () => {
    render(<RewindPicker />)
    fireEvent.click((await screen.findAllByText('相同问题'))[0])
    fireEvent.click(screen.getByLabelText('对话和文件'))
    await screen.findByRole('checkbox')
    expect(rewindPreview).toHaveBeenCalledWith(points[1], 'all')
    expect(screen.getByRole('button', { name: '确认回退' })).toBeDisabled()
    click('取消')
    expect(useUiStore.getState().overlay).toBeNull()
    expect(rewindExecute).not.toHaveBeenCalled()
  })

  it('changing the mode clears conflict consent, then binds it to the selected preview', async () => {
    render(<RewindPicker />)
    fireEvent.click((await screen.findAllByText('相同问题'))[0])
    fireEvent.click(screen.getByLabelText('对话和文件'))
    fireEvent.click(await screen.findByRole('checkbox'))
    fireEvent.click(screen.getByLabelText('仅文件'))
    const confirm = await screen.findByRole('checkbox')
    expect(confirm).not.toBeChecked()
    fireEvent.click(confirm)
    click('确认回退')
    await waitFor(() => expect(rewindExecute).toHaveBeenCalledWith(points[1], 'files_only', 'revision', true))
  })

  it('revoking device write access drops an already confirmed file preview', async () => {
    render(<RewindPicker />)
    fireEvent.click((await screen.findAllByText('相同问题'))[0])
    fireEvent.click(screen.getByLabelText('仅文件'))
    fireEvent.click(await screen.findByRole('checkbox'))
    act(() => useChatStore.setState({ workspace: { version: 1, gitWrite: false } }))
    expect(screen.queryByRole('checkbox')).toBeNull()
    fireEvent.click((await screen.findAllByText('相同问题'))[0])
    expect(screen.getAllByRole('radio')).toHaveLength(1)
    expect(rewindExecute).not.toHaveBeenCalled()
  })

  it('a failed file preview can be changed to conversation-only without losing the point', async () => {
    rewindPreview.mockRejectedValueOnce(new Error('missing snapshot'))
    render(<RewindPicker />)
    fireEvent.click((await screen.findAllByText('相同问题'))[0])
    fireEvent.click(screen.getByLabelText('仅文件'))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByLabelText('仅对话'))
    click('确认回退')
    await waitFor(() => expect(rewindExecute).toHaveBeenCalledWith(points[1], 'conversation_only', undefined, false))
  })

  it('discards a picker after reconnecting to the same device and session', async () => {
    render(<RewindPicker />)
    fireEvent.click((await screen.findAllByText('相同问题'))[0])
    act(() => useChatStore.setState({ workspaceEpoch: 89 }))
    expect(useUiStore.getState().overlay).toBeNull()
    expect(rewindExecute).not.toHaveBeenCalled()
  })

  it('retains a native refusal until explicitly reloading and requires a new selection', async () => {
    rewindExecute.mockRejectedValueOnce(new Error('declined'))
    render(<RewindPicker />)
    fireEvent.click((await screen.findAllByText('相同问题'))[0])
    click('确认回退')
    await screen.findByRole('alert')
    expect(screen.getByRole('button', { name: '确认回退' })).toBeDisabled()
    expect(rewindPoints).toHaveBeenCalledTimes(1)
    click('重新读取')
    await screen.findAllByText('相同问题')
    expect(screen.queryAllByRole('radio')).toHaveLength(0)
    expect(rewindExecute).toHaveBeenCalledTimes(1)
  })
})
