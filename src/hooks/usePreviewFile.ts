import { useEffect, useRef, useState } from 'react'
import type { NativeFile } from '../lib/nativeMedia'

type ReadFile = (signal: AbortSignal) => Promise<NativeFile | undefined>

const loading = new Set<Promise<void>>()

export function usePreviewFile(read: ReadFile, immediate = false) {
  const placeholder = useRef<HTMLSpanElement>(null)
  const [file, setFile] = useState<NativeFile>()
  const [failed, setFailed] = useState(false)
  const [unsupported, setUnsupported] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function load() {
      while (loading.size >= 3 && !signal.aborted) await Promise.race(loading)
      if (signal.aborted) return
      const request = read(signal).then(result => {
        if (!signal.aborted) setFile(result)
      }).catch(error => {
        if (signal.aborted) return
        setUnsupported(error?.httpStatus === 422 && !placeholder.current?.closest('a'))
        setFailed(true)
      })
      loading.add(request)
      try {
        await request
      } finally {
        loading.delete(request)
      }
    }
    let observer: IntersectionObserver | undefined
    if (placeholder.current && typeof IntersectionObserver !== 'undefined' && !attempt && !immediate) {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        observer?.disconnect()
        void load()
      }, { rootMargin: '320px' })
      observer.observe(placeholder.current)
    } else {
      void load()
    }
    return () => {
      observer?.disconnect()
      controller.abort()
    }
  }, [read, attempt, immediate])

  function retry() {
    setFile(undefined)
    setFailed(false)
    setUnsupported(false)
    setAttempt(value => value + 1)
  }
  return { placeholder, file, failed, setFailed, unsupported, retry }
}
