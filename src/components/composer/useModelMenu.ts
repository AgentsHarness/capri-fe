import { usePane } from '../../hooks/usePane'
import { useRef } from 'react'
import { useWorkspaceMenu } from './useWorkspaceMenu'
import { activeModel } from '../../store/chat/modelCatalog'
import { useAnchoredMenu } from '../../hooks/useAnchoredMenu'

export function useModelMenu() {
  const { useChatStore } = usePane()
  const modelName = useChatStore((s) => s.modelName)
  const reasoningEffort = useChatStore((s) => s.reasoningEffort)
  const activeId = useChatStore(state => state.currentModelId || (state.modelName && activeModel(state)?.modelId))
  const setModel = useChatStore((s) => s.setModel)

  const [modelOpen, setModelOpen] = useWorkspaceMenu()
  const modelRef = useRef<HTMLSpanElement>(null)
  const modelBtnRef = useRef<HTMLButtonElement>(null)

  // Fixed-position menu rect so the picker stays inside the viewport on
  // mobile (absolute + max-h-[320px] was clipped by body { overflow:hidden }
  // when the composer sat at the bottom edge).
  const modelMenuPos = useAnchoredMenu({
    open: modelOpen,
    anchorRef: modelBtnRef,
    menuRef: modelRef,
    setOpen: setModelOpen,
    minHeight: 120,
    maxHeight: 320,
    maxWidth: 288,
    gap: 6,
    pad: 8,
  })

  return {
    modelName,
    reasoningEffort,
    modelOpen,
    setModelOpen,
    modelRef,
    modelBtnRef,
    modelMenuPos,
    activeId,
    switchModel: setModel,
  }
}
