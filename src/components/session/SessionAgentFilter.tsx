import { usePane } from '../../hooks/usePane'
import { type RefObject, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ListFilter } from 'lucide-react'
import { useCodexTheme } from '../../store/theme'
import { AgentIcon } from '../ui/AgentIcon'
import { menuRowClass } from '../ui/menuRow'
import { sessionMenuAnchor, sessionMenuWidth } from './sessionListShared'
import { useSessionMenuPosition, type MenuAnchor } from './useSessionListMenu'

type AgentOption = {
  // null 表示全部，空串是尚未确认归属的会话。
  id: string | null
  label: string
  total: number
}

/** 目录和标记共用的筛选器。菜单挂到 body，避免被侧栏或移动历史下拉裁切。 */
export function SessionAgentFilter({ options, selected, onSelect, listRootRef }: {
  listRootRef: RefObject<HTMLElement | null>
  options: AgentOption[]
  selected: AgentOption
  onSelect: (id: string | null) => void
}) {
  const { surface } = usePane()
  const id = useId()
  const codex = useCodexTheme()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null)
  const close = useCallback(() => {
    setAnchor(null)
    buttonRef.current?.focus({ preventScroll: true })
  }, [])
  const { menuPos, menuRef } = useSessionMenuPosition(anchor, close, listRootRef)
  const open = (trigger: HTMLButtonElement) => {
    setAnchor(sessionMenuAnchor(trigger, codex))
  }

  useLayoutEffect(() => {
    if (!anchor) return
    menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus()
  }, [anchor, selected.id, menuRef])

  useEffect(() => {
    if (!anchor) return
    const dismiss = (event: Event) => {
      const target = event.target
      if (!(target instanceof Node) || menuRef.current?.contains(target) || buttonRef.current?.contains(target)) return
      setAnchor(null)
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('focusin', dismiss, true)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('focusin', dismiss, true)
    }
  }, [anchor, menuRef])

  const active = selected.id !== null
  const label = `按 Agent 筛选（当前${selected.label}）`
  return (
    <>
      <button
        type="button"
        ref={buttonRef}
        title={label}
        aria-label={label}
        aria-expanded={!!anchor}
        aria-haspopup="menu"
        aria-controls={anchor ? id : undefined}
        onClick={e => anchor ? close() : open(e.currentTarget)}
        onKeyDown={e => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          e.stopPropagation()
          open(e.currentTarget)
        }}
        className={`inline-flex size-6 shrink-0 items-center justify-center rounded hover:bg-gn-bg-highlight hover:text-gn-fg lg:size-[19px] ${active || anchor ? 'bg-gn-bg-highlight text-gn-cyan' : 'text-gn-gutter'}`}
      >
        {selected.id ? <AgentIcon id={selected.id} />
          : <ListFilter size={13} strokeWidth={2.25} aria-hidden />}
      </button>
      {anchor && createPortal(
        <div
          ref={menuRef}
          id={id}
          role="menu"
          aria-label="按 Agent 筛选"
          className="gn-menu fixed z-50 max-w-[calc(100cqw-16px)]"
          style={{ left: menuPos?.x ?? anchor.x, top: menuPos?.y ?? anchor.y, width: sessionMenuWidth(codex) }}
          onKeyDown={e => {
            // 方向键和 Esc 只操作菜单，不能触发滚动区的导航或取消回合。
            e.stopPropagation()
            if (e.key === 'Tab') {
              close()
              return
            }
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
            const index = items.indexOf(e.target as HTMLButtonElement)
            let next: number
            switch (e.key) {
              case 'ArrowDown': next = (index + 1) % items.length; break
              case 'ArrowUp': next = (index + items.length - 1) % items.length; break
              case 'Home': next = 0; break
              case 'End': next = items.length - 1; break
              default: return
            }
            e.preventDefault()
            items[next]?.focus()
          }}
        >
          <div className="max-h-[55cqh] overflow-y-auto overscroll-contain py-0.5">
            {options.map(item => {
              const checked = selected.id === item.id
              return (
                <button
                  key={item.id === null ? 'all' : 'agent:' + item.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={checked}
                  tabIndex={-1}
                  title={item.label}
                  className={`${menuRowClass(checked)} min-h-9 gap-2 text-[12px] text-gn-fg2 focus-visible:bg-gn-bg-highlight lg:min-h-7`}
                  onClick={() => {
                    onSelect(item.id)
                    close()
                  }}
                >
                  <span className="w-3.5 shrink-0 text-gn-cyan">{checked && <Check size={14} aria-hidden />}</span>
                  {item.id && <AgentIcon id={item.id} />}
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  <span className="shrink-0 tabular-nums text-gn-muted">{item.total}</span>
                </button>
              )
            })}
          </div>
        </div>,
        surface.portal,
      )}
    </>
  )
}
