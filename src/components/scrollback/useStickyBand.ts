import { useCallback, useRef, useState } from 'react'
import { fallbackStickyBandH, pickStickyPin, type StickyUserPos } from '../../scrollback/stickyPin'

type Band = { el: HTMLDivElement; id: string }
type Geometry = { users: StickyUserPos[]; line: number }

function positionBand(band: Band | null, { users, line }: Geometry) {
  const height = band?.el.getBoundingClientRect().height || fallbackStickyBandH()
  const pick = pickStickyPin(users, line, height)
  if (band) {
    // Scroll runs before React commits the new prompt. Never reset the outgoing
    // band's translation to zero while its old text can still be painted.
    const style = band.el.style
    if (pick.id !== band.id) {
      style.visibility = 'hidden'
    } else {
      style.transform = pick.pushY ? `translateY(${pick.pushY}px)` : ''
      style.visibility = ''
    }
  }
  const offset = pick.id === null ? 0 : Math.max(0, height + pick.pushY)
  return { id: pick.id, offset }
}

/** Keep scroll translations off the React render path. Only the identity changes state. */
export function useStickyBand(onOffset?: (offset: number) => void) {
  const [pinnedId, setPinnedId] = useState<string | null>(null)
  const band = useRef<Band | null>(null)
  const geometry = useRef<Geometry>({ users: [], line: 0 })
  const onOffsetRef = useRef(onOffset)
  onOffsetRef.current = onOffset

  const updateBand = useCallback((users: StickyUserPos[], line: number) => {
    geometry.current = { users, line }
    const { id, offset } = positionBand(band.current, geometry.current)
    onOffsetRef.current?.(offset)
    setPinnedId(id)
    return id
  }, [])

  const bandRef = useCallback((el: HTMLDivElement | null) => {
    band.current = el && pinnedId !== null ? { el, id: pinnedId } : null
    // On reverse scroll the incoming band may be only partly visible. Measure
    // its own height before the first paint, even if scrolling stops here.
    if (band.current) {
      const { offset } = positionBand(band.current, geometry.current)
      onOffsetRef.current?.(offset)
    }
  }, [pinnedId])

  return { pinnedId, bandRef, updateBand }
}
