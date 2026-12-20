/** wheel deltaY → 像素（Firefox 按行、按页上报时换算）。 */
export function wheelDeltaPx(e: WheelEvent, box: HTMLElement) {
  const d = e.deltaY
  if (e.deltaMode === 1) return d * 16
  if (e.deltaMode === 2) return d * (box.clientHeight || 400)
  return d
}
