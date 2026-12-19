/** File type hints only. The Host determines the actual type after confirmation. */
export function fileAction(path: string) {
  if (/\.(?:zip|rar|7z|tar|gz|bz2|xz|dmg|exe|bin|apk|docx?|xlsx?|pptx?|mp[34]|mov|avi|wav|woff2?|ttf)$/i.test(path)) {
    return 'download'
  }
  if (/\.(?:png|jpe?g|gif|bmp|webp|svg|pdf|html?|txt|mdx?|csv|tsv|log|jsonl?|toml|ya?ml|xml|css|s[ac]ss|[cm]?[jt]sx?|vue|py|rs|go|java|c|cpp|h|sh|sql|swift|rb|php)$/i.test(path)) {
    return 'preview'
  }
  return 'unknown'
}

export type WorkspaceFileRequest = { hostId: string; cwd: string; sessionId: string; path: string; imageOnly?: boolean }

export type WorkspaceFileInfo = {
  path: string
  parent?: string
  directory: boolean
  total: number
  pageSize?: number
  entries?: { name: string; directory: boolean }[]
}

export function workspaceFileKey({ hostId, cwd, sessionId, path, imageOnly }: WorkspaceFileRequest) {
  return JSON.stringify([hostId, sessionId, cwd, path, !!imageOnly])
}

export type TransferProgress = { received: number; total?: number; percent?: number }

/** Fetch decodes compressed bodies. CORS can hide Content-Encoding even when length is exposed. */
export function withTransferProgress(response: Response, report?: (progress: TransferProgress) => void) {
  if (!report || !response.ok || !response.body || typeof TransformStream === 'undefined') return response
  const total = Number(response.headers.get('content-length'))
  const encoding = response.headers.get('content-encoding')
  const comparable = total > 0 && (!encoding || encoding === 'identity') && response.type !== 'cors'
  let received = 0
  let previous = -1
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength
      const percent = comparable && received <= total ? Math.floor(received / total * 100) : undefined
      // Report at most once per percentage point or 64 KiB of chunked data.
      const step = percent ?? Math.floor(received / 65536)
      if (step !== previous) {
        previous = step
        report({ received, percent })
      }
      controller.enqueue(chunk)
    },
  }))
  return new Response(body, { headers: response.headers })
}
