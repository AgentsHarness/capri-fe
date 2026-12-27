import { describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { openAgentsModal } from '../../commands/catalogs'
import { RuntimePanels } from './RuntimePanels'

const transportMock = vi.hoisted(() => ({
  agentsList: vi.fn(async () => []),
  personasList: vi.fn(async () => []),
}))

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: () => () => {},
    providers: {
      grok: { personasList: transportMock.personasList },
      catalog: { agentsList: transportMock.agentsList },
    },
  },
}))

vi.mock('../../store/chat/store', async () => {
  const { connectedRuntime } = await import('../../test/runtime')
  const state = {
    ...connectedRuntime('grok', {
      catalogRuntimeScoped: true,
      'catalog.agents': true,
      'catalog.agents.manage': true,
      'grok.personas': true,
      'grok.personas.manage': true,
    }),
    cwd: '/ws',
    emptyCwd: '/ws',
    conn: 'ready',
  }
  const service = {
    useChatStore: Object.assign((sel: (s: typeof state) => unknown) => sel(state), {
      getState: () => state,
    }),
  }
  return { ...service, chatFor: () => service }
})

describe('RuntimePanels AgentsHost', () => {
  it('关闭 AgentsModal 后再次调用 /agents 仍能重新打开', async () => {
    render(<RuntimePanels mcpOpen={false} closeMcp={() => {}} />)

    act(() => openAgentsModal('agents'))
    expect(await screen.findByTestId('agents-modal')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('关闭弹窗'))
    expect(screen.queryByTestId('agents-modal')).toBeNull()

    act(() => openAgentsModal('personas'))
    expect(await screen.findByTestId('agents-modal')).toBeInTheDocument()
  })
})
