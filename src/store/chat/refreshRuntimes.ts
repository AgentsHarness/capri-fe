import { paneService } from '../paneScope'
import type { RuntimeStatus } from '../../api/hostSettings'
import { chatFor } from './store'
import { applyRuntimeCatalog } from './runtimes'

export const runtimeStatusFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)

  function applyRuntimeStatus(status: RuntimeStatus) {
    applyRuntimeCatalog(useChatStore.setState, useChatStore.getState, status)
  }

  return { applyRuntimeStatus }
})

export const { applyRuntimeStatus } = runtimeStatusFor()
