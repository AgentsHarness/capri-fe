import type { GuestSessionItem } from './session.hub.generated'

export type {
  GuestSessionItem,
  GuestTokenRecord,
  HubRelayStats,
  HubStats,
  SubscriberRow,
} from './session.hub.generated'

/** GET /api/access-role —— 当前凭据的角色。 */
export type AccessRole =
  | { role: 'admin' }
  | {
      role: 'user'
      user: { id: string; label: string }
    }
  | {
      role: 'guest'
      guest: { id: string; label: string; expiresAt: number }
      sessions: GuestSessionItem[]
    }

/** 访客壳需要的身份（accessRole 的 guest 分支 + sessions）。 */
export type GuestIdentity = Extract<AccessRole, { role: 'guest' }>
