import { useEffect, useState } from 'react'
import { usePane } from '../../../hooks/usePane'
import { deferredPanel } from '../DeferredPanel'

const HostKeyModalDeferred = deferredPanel(() => import('./HostKeyModal'))

/** 提前订阅本机钥匙事件并排队，避免按需加载 HostKeyModal 时丢失首个 hostId。 */
export function HostKeyHost() {
  const { pushToast, transport, useChatStore } = usePane()
  const [queue, setQueue] = useState<string[]>([])

  useEffect(
    () =>
      transport.onHostKeyRequired((hostId) => {
        setQueue((q) => (q.includes(hostId) ? q : [...q, hostId]))
      }),
    [transport],
  )

  const hostId = queue[0]
  const label = useChatStore((s) => {
    if (!hostId) return ''
    return s.hosts.find((h) => h.hostId === hostId)?.hostName || hostId
  })

  if (!hostId) return null

  const settle = () => setQueue((q) => q.slice(1))
  const decline = () => {
    transport.declineHostKey(hostId)
    pushToast(`未输入 ${label} 的本机钥匙，这台改走 Hub 中继`)
    settle()
  }

  return (
    <HostKeyModalDeferred onClose={decline}>
      {({ HostKeyForm }) => (
        <HostKeyForm
          key={hostId}
          hostId={hostId}
          hostLabel={label}
          onSuccess={() => {
            pushToast(`本机直连已开启：${label}`)
            settle()
          }}
          onDecline={decline}
        />
      )}
    </HostKeyModalDeferred>
  )
}
