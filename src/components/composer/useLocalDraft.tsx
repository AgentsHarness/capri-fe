import { useLayoutEffect, useRef, useState } from 'react'
import { usePane } from '../../hooks/usePane'
import { KEY } from '../../lib/keys'
import { hasPersistentStorage, loadJSON, removeKey, trySaveJSON } from '../../lib/storage'
import { draftTarget, targetKey, type PromptTarget } from '../../store/chat/localPrompts'
import type { ComposerDraft } from './useComposerDraft'
import type { PasteChip } from './pasteChips'

type SavedDraft = PromptTarget & {
  text: string
  chips: PasteChip[]
  picked: string[]
  shellMode: boolean
  missing?: string[]
  at: number
}

function validDraft(row: SavedDraft | null): row is SavedDraft {
  return !!row && typeof row.text === 'string' && Array.isArray(row.chips) && Array.isArray(row.picked) &&
    row.chips.every(chip => typeof chip?.label === 'string' && typeof chip.content === 'string' &&
      (!chip.image || typeof chip.image.data === 'string')) &&
    (!row.missing || Array.isArray(row.missing))
}

function retireDraft(key: string | undefined, version: number | undefined) {
  if (!key || version == null) return
  const stored = loadJSON<SavedDraft | null>(KEY.draft + key, null)
  if (stored?.at === version) removeKey(KEY.draft + key)
}

export function useLocalDraft(draft: ComposerDraft, picked: string[], setPicked: (paths: string[]) => void) {
  const { useChatStore } = usePane()
  const key = useChatStore(state => {
    const target = draftTarget(state)
    return target && targetKey(target)
  })
  const { text, chips, shellMode, setText, setChips, setShellMode } = draft
  const [missing, setMissing] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const active = useRef<string | undefined>(undefined)
  const lastSaved = useRef<number | undefined>(undefined)
  const hasContent = !!text || !!chips.length || !!missing.length
  const retire = (version: number | undefined) => retireDraft(key, version)

  useLayoutEffect(() => {
    const target = draftTarget(useChatStore.getState())
    const prior = active.current
    const priorVersion = lastSaved.current
    if (key !== active.current) {
      active.current = key
      const saved = key ? loadJSON<SavedDraft | null>(KEY.draft + key, null) : null
      lastSaved.current = undefined
      setFailed(!hasPersistentStorage())
      if (validDraft(saved) && targetKey(saved) === key) {
        setText(saved.text)
        setShellMode(!!saved.shellMode)
        setChips(saved.chips)
        setPicked(saved.picked)
        setMissing(saved.missing ?? [])
        lastSaved.current = saved.at
        return
      }
      // 首次选择目录或建会话/创建工作树过渡期把未归档的输入带过去，发送成功后才清空。
      const state = useChatStore.getState()
      const choosingDirectory = target?.cwd && !target.sessionId && prior === targetKey({ ...target, cwd: '' })
      if (prior && !choosingDirectory && !state.newSessionPending) {
        setText('')
        setShellMode(false)
        setChips([])
        setPicked([])
        setMissing([])
        return
      }
    }
    if (!key || !target || targetKey(target) !== key) return
    if (!hasContent) {
      retireDraft(key, lastSaved.current)
      lastSaved.current = undefined
      setFailed(false)
      return
    }
    const saved: SavedDraft = { ...target, text, chips, picked, shellMode, at: Date.now(), missing }
    lastSaved.current = saved.at
    if (trySaveJSON(KEY.draft + key, saved)) {
      if (prior !== key) retireDraft(prior, priorVersion)
      setFailed(!hasPersistentStorage())
      return
    }
    saved.missing = [...missing, ...chips.flatMap(chip => chip.image ? [chip.image.name] : [])]
    saved.chips = chips.filter(chip => !chip.image)
    setFailed(true)
    if (!trySaveJSON(KEY.draft + key, saved)) removeKey(KEY.draft + key)
  }, [key, text, chips, picked, shellMode, hasContent, missing, useChatStore, setText, setShellMode, setChips, setPicked])

  const warning = key && hasContent && (failed || missing.length > 0) && (
    <div role="alert" className="px-2 text-[11px] text-gn-orange">
      {failed && <div>无法完整保存，刷新可能丢失内容</div>}
      {missing.length > 0 && <div>
        请补选未保存的附件 {missing.join('、')}
        <button className="ml-2 min-h-8 text-gn-cyan" type="button" onClick={() => setMissing([])}>已处理</button>
      </div>}
    </div>
  )
  return { warning, retire, version: () => lastSaved.current, missing: missing.length > 0 }
}
