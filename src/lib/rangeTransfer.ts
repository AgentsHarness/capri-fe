import { savedParts, saveParts, type FilePart } from './fileParts'
import { withTransferProgress, type TransferProgress } from './fileTransfer'

export const chunkSize = 2 * 1024 * 1024
export class FileChanged extends Error {}

type ReadPart = (offset: number, version: string, report: (value: TransferProgress) => void) => Promise<FilePart>

function progress(received: number, size: number): TransferProgress {
  return { received, total: size, percent: size ? Math.floor(received / size * 100) : 100 }
}

export async function resumePoint(key: string) {
  const parts = await savedParts(key, true)
  const last = parts.at(-1)
  if (last) return progress(last.offset + last.blob.size, last.size)
}

/** Only use saved data after the origin validates the version on the next range. */
export async function transferFile(
  key: string, signal: AbortSignal, read: ReadPart, report?: (value: TransferProgress) => void,
): Promise<Blob> {
  const parts = await savedParts(key)
  let offset = 0
  let version = parts[0]?.version ?? ''
  let size = parts[0]?.size ?? 0
  for (const part of parts) {
    if (!version || part.offset !== offset || part.version !== version || part.size !== size || part.blob.size <= 0 || offset + part.blob.size >= size) {
      await saveParts(key, [])
      throw new FileChanged()
    }
    offset += part.blob.size
  }
  if (offset) report?.(progress(offset, size))
  try {
    do {
      signal.throwIfAborted()
      const part = await read(offset, version, value => {
        if (!offset) report?.(value)
        else if (value.received < size - offset) report?.(progress(offset + value.received, size))
      })
      signal.throwIfAborted()
      if (part.offset !== offset || (offset && (version !== part.version || size !== part.size))) throw new FileChanged()
      size = part.size
      version = part.version
      const next = offset + part.blob.size
      if (!Number.isSafeInteger(size) || next > size || (next < size && (!version || !part.blob.size))) {
        throw new Error('文件分段不完整')
      }
      parts.push(part)
      offset = next
      if (offset < size) await saveParts(key, parts)
      signal.throwIfAborted()
      report?.(progress(offset, size))
    } while (offset < size)
    const blob = new Blob(parts.map(part => part.blob), { type: parts[0].blob.type })
    if (parts.length > 1) await saveParts(key, [])
    return blob
  } catch (error) {
    if (error instanceof FileChanged) await saveParts(key, [])
    throw error
  }
}

export function downloadWebFile(url: URL, signal: AbortSignal, report: (value: TransferProgress) => void) {
  return transferFile(url.href, signal, async (offset, version, update) => {
    const headers = new Headers({ Range: 'bytes=' + offset + '-' + (offset + chunkSize - 1) })
    // Cross-origin sites often allow Range, but not the If-Range preflight.
    // Compare the returned validator on every part in either case.
    if (version && url.origin === globalThis.location?.origin) headers.set('If-Range', version)
    const options: RequestInit = { signal, credentials: 'omit', referrerPolicy: 'no-referrer' }
    let response = await fetch(url, { ...options, headers })
    if (offset && [200, 412, 416].includes(response.status)) {
      await response.body?.cancel()
      throw new FileChanged()
    }
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') ?? '')
    const etag = response.headers.get('etag')
    const validator = etag?.startsWith('"') ? etag : response.headers.get('last-modified')
    if (response.status === 206 && match && validator && !response.headers.has('content-encoding')) {
      const blob = await withTransferProgress(response, value => update(progress(value.received, Number(match[3])))).blob()
      if (blob.size !== Number(match[2]) - Number(match[1]) + 1) throw new Error('文件分段不完整')
      return { offset: Number(match[1]), size: Number(match[3]), version: validator, blob }
    }
    // Some servers ignore Range or hide Content-Range behind CORS.
    if ([206, 400, 416].includes(response.status)) {
      await response.body?.cancel()
      if (offset) throw new FileChanged()
      response = await fetch(url, options)
    }
    if (response.status !== 200) throw new Error('下载失败')
    const blob = await withTransferProgress(response, update).blob()
    return { offset: 0, size: blob.size, version: '', blob }
  }, report)
}
