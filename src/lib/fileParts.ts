/** Store completed ranges as Blobs. An incomplete response never advances the checkpoint. */
export type FilePart = {
  offset: number
  size: number
  version: string
  blob: Blob
}

const day = 24 * 60 * 60 * 1000
let storage: Promise<IDBDatabase | undefined> | undefined
const fallback = new Map<string, FilePart[]>()

function database() {
  if (typeof indexedDB === 'undefined') return
  storage ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('capri-file-parts', 1)
    request.onupgradeneeded = () => {
      const parts = request.result.createObjectStore('parts')
      parts.createIndex('saved', 'saved')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => { db.close(); storage = undefined }
      // Expire abandoned transfers on the next visit, without reading their contents.
      const parts = db.transaction('parts', 'readwrite').objectStore('parts')
      const expired = parts.index('saved').openKeyCursor(IDBKeyRange.upperBound(Date.now() - day))
      expired.onsuccess = () => {
        const cursor = expired.result
        if (!cursor) return
        parts.delete(cursor.primaryKey)
        cursor.continue()
      }
      resolve(db)
    }
  }).catch(() => undefined)
  return storage
}

function range(key: string) {
  return IDBKeyRange.bound([key, 0], [key, Number.MAX_SAFE_INTEGER])
}

export async function savedParts(key: string, lastOnly = false): Promise<FilePart[]> {
  const cached = fallback.get(key)
  if (cached) return lastOnly ? cached.slice(-1) : cached.slice()
  const db = await database()
  if (!db) return []
  return new Promise(resolve => {
    const store = db.transaction('parts').objectStore('parts')
    if (lastOnly) {
      const cursor = store.openCursor(range(key), 'prev')
      cursor.onsuccess = () => resolve(cursor.result ? [cursor.result.value] : [])
      cursor.onerror = () => resolve([])
      return
    }
    const request = store.getAll(range(key))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve([])
  })
}

export async function saveParts(key: string, parts: FilePart[]) {
  const db = await database()
  const latest = parts.at(-1)
  if (!latest) fallback.delete(key)
  // Storage may be disabled or full. Keep the current tab resumable in that case.
  if (db && (!latest || !fallback.has(key))) {
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('parts', 'readwrite')
        const store = tx.objectStore('parts')
        if (!latest || latest.offset === 0) store.delete(range(key))
        if (latest) store.put({ ...latest, saved: Date.now() }, [key, latest.offset])
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
      })
      return
    } catch {
      // Continue with in-memory Blob references.
    }
  }
  if (latest) fallback.set(key, parts.slice())
}
