import { FileText } from 'lucide-react'
import { Fragment, useLayoutEffect, useRef, type RefObject } from 'react'
import { fileReferences } from '../../lib/atToken'

/** In the textarea backdrop every character must occupy the same space as
 * the native editor. In messages the full reference remains selectable. */
export function FileReferences({ text, paths, backdrop = false }: {
  text: string
  paths?: string[]
  backdrop?: boolean
}) {
  const refs = fileReferences(text, paths)
  if (!refs.length) return text
  return (
    <>
      {refs.map(({ start, end, path }, i) => (
        <Fragment key={start}>
          {text.slice(refs[i - 1]?.end ?? 0, start)}
          <span className="gn-file-ref" title={path}>
            {!backdrop && <FileText size={14} aria-hidden />}
            {text.slice(start, end)}
          </span>
        </Fragment>
      ))}
      {text.slice(refs.at(-1)!.end)}
    </>
  )
}

/** Mirror only the native textarea's scroll offset. Its value and all
 * editing, selection and composition events stay on the textarea. */
export function FileBackdrop({ editor, text, paths }: {
  editor: RefObject<HTMLTextAreaElement | null>
  text: string
  paths?: string[]
}) {
  const backdrop = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const input = editor.current
    const layer = backdrop.current
    if (!input || !layer) return
    const sync = () => { layer.scrollTop = input.scrollTop }
    sync()
    input.addEventListener('scroll', sync)
    return () => input.removeEventListener('scroll', sync)
  }, [editor, text])
  return (
    <div ref={backdrop} className="gn-file-backdrop" aria-hidden>
      <FileReferences text={text} paths={paths} backdrop />
    </div>
  )
}
