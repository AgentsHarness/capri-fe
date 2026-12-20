import { useLayoutEffect, useRef, useState } from 'react'
import { usePane } from '../../hooks/usePane'
import { KEY } from '../../lib/keys'
import { hasPersistentStorage, loadJSON, removeKey, trySaveJSON } from '../../lib/storage'
import { currentTargetKey, localItems, promptTarget, targetKey, type PromptTarget } from '../../store/chat/localPrompts'
import { chooseRuntime, hostDisconnected } from '../../store/chat/runtimes'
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

function draftLabel(target: PromptTarget) {
  return [target.runtimeId, target.cwd, target.sessionId.slice(0, 10) || '新会话'].join(' · ')
}

export function useLocalDraft(draft: ComposerDraft, picked: string[], setPicked: (paths: string[]) => void) {
  const { useChatStore, pushToast } = usePane()
  const key = useChatStore(currentTargetKey)
  const hostId = useChatStore(state => state.hostId)
  const hostName = useChatStore(state => state.hostName)
  const disconnected = useChatStore(hostDisconnected)
  const guest = useChatStore(state => !!state.guestIdentity)
  const { text, chips, shellMode, setText, setChips, setShellMode } = draft
  const [restored, setRestored] = useState(false)
  const [missing, setMissing] = useState<string[]>([])
  const [failed, setFailed] = useState(false)
  const [others, setOthers] = useState<SavedDraft[]>([])
  const [open, setOpen] = useState(false)
  const active = useRef<string | undefined>(undefined)
  const lastSaved = useRef<number | undefined>(undefined)
  const hasContent = !!text || !!chips.length || !!missing.length
  const clear = () => {
    setText('')
    setChips([])
    setShellMode(false)
    setPicked([])
    setMissing([])
  }
  const retire = (version: number | undefined) => {
    if (!key || version == null) return
    const stored = loadJSON<SavedDraft | null>(KEY.draft + key, null)
    if (stored?.at !== version) return
    removeKey(KEY.draft + key)
    setOthers(rows => rows.filter(row => targetKey(row) !== key))
  }

  useLayoutEffect(() => {
    const state = useChatStore.getState()
    setOthers(localItems<SavedDraft>(KEY.draft, state)
      .filter(row => validDraft(row) && targetKey(row) !== key).sort((left, right) => right.at - left.at))
    setOpen(false)
  }, [useChatStore, key, hostId, guest])

  useLayoutEffect(() => {
    const target = promptTarget(useChatStore.getState())
    if (key !== active.current) {
      const prior = active.current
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
        setRestored(true)
        return
      }
      setRestored(false)
      if (prior) {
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
      if (lastSaved.current != null) {
        const saved = loadJSON<SavedDraft | null>(KEY.draft + key, null)
        if (saved?.at === lastSaved.current) removeKey(KEY.draft + key)
      }
      lastSaved.current = undefined
      setRestored(false)
      setFailed(false)
      return
    }
    if (disconnected) setRestored(true)
    const saved: SavedDraft = { ...target, text, chips, picked, shellMode, at: Date.now(), missing }
    lastSaved.current = saved.at
    if (trySaveJSON(KEY.draft + key, saved)) {
      setFailed(!hasPersistentStorage())
      return
    }
    saved.missing = [...missing, ...chips.flatMap(chip => chip.image ? [chip.image.name] : [])]
    saved.chips = chips.filter(chip => !chip.image)
    setFailed(true)
    if (!trySaveJSON(KEY.draft + key, saved)) removeKey(KEY.draft + key)
  }, [key, text, chips, picked, shellMode, disconnected, hasContent, missing, useChatStore, setText, setShellMode, setChips, setPicked])

  function restore(row: SavedDraft) {
    const state = useChatStore.getState()
    if (state.hostId !== row.hostId || state.guestIdentity || hostDisconnected(state)) return
    if (!state.runtimes?.some(runtime => runtime.id === row.runtimeId)) return pushToast('原 Agent 当前不可用')
    if (row.sessionId) void state.continueSession(row.sessionId, row.cwd)
    else {
      state.resetToEmpty(row.cwd)
      useChatStore.setState(current => chooseRuntime(current, row.runtimeId))
    }
    setOpen(false)
  }

  const target = promptTarget(useChatStore.getState())
  const notice = !guest && (
    <div className="text-[11px] text-gn-muted">
      {((hasContent && (disconnected || restored || failed)) || others.length > 0) && (
        <div className="flex min-h-8 items-center gap-2 px-2">
          {hasContent && target && (
            <>
              <span className="min-w-0 flex-1 truncate" title={draftLabel(target)}>
                {failed ? '无法完整保存，刷新可能丢失内容' : disconnected ? '本机草稿' : '确认发送到'} · {hostName} · {draftLabel(target)}
              </span>
              <button type="button" className="min-h-8 shrink-0 text-gn-muted hover:text-gn-red" onClick={clear}>删除草稿</button>
            </>
          )}
          {others.length > 0 && <button type="button" className="min-h-8 shrink-0 text-gn-cyan"
            aria-expanded={open} onClick={() => setOpen(!open)}>其他草稿 · {others.length}</button>}
        </div>
      )}
      {missing.length > 0 && <div role="alert" className="px-2 text-gn-orange">
        请补选未保存的附件 {missing.join('、')}
        <button className="ml-2 min-h-8 text-gn-cyan" type="button" onClick={() => setMissing([])}>已处理</button>
      </div>}
      {open && <div className="max-h-36 overflow-y-auto">
        {others.map(row => (
          <div key={targetKey(row)} className="flex items-center gap-2 border-t border-gn-prompt-border px-2">
            <button type="button" className="min-w-0 flex-1 py-1 text-left" disabled={disconnected} onClick={() => restore(row)}>
              <span className="block truncate text-gn-fg">{row.text || '图片草稿'}</span>
              <span className="block truncate">{draftLabel(row)}</span>
            </button>
            <button type="button" className="min-h-8 text-gn-muted hover:text-gn-red" onClick={() => {
              removeKey(KEY.draft + targetKey(row))
              setOthers(rows => rows.filter(item => item !== row))
            }}>删除</button>
          </div>
        ))}
      </div>}
    </div>
  )
  return { notice, retire, version: () => lastSaved.current, missing: missing.length > 0 }
}
