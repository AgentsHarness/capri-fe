import type { StoreApi } from 'zustand'
import type { SettingsPatch, SettingsPayload } from '../../api/transport'
import { DEFAULT_QUESTION_TIMEOUT, usePins, type FePrefs } from '../historyPins'
import { entriesFromView } from '../prefsEntries'
import { toastFor } from '../toast'
import { feature, settingsView } from './extensions'
import type { ChatState } from './types'

// Managed queues receive behavior and question limits with the prompt. Grok's
// native queue and AskUserQuestion instead read their process configuration.
function nativeTarget(state: ChatState) {
  const runtime = state.runtimes?.find(item => item.available && item.capabilities.nativeFollowUpPreference)
  if (!runtime || !state.hostId || state.hostId !== state.runtimeHost) return
  const view = settingsView(state, runtime.id)
  const reader = feature(view, 'settings')
  const writer = feature(view, 'updateSettings')
  if (reader && writer) return { host: state.hostId, reader, writer }
}

function nativeValues(data: SettingsPayload) {
  const ask = data.toolset?.ask_user_question
  return {
    steerFollowUps: data.ui?.follow_up_behavior === 'steer',
    questionTimeoutEnabled: ask?.timeout_enabled !== false,
    questionTimeoutSecs: ask?.timeout_secs ?? DEFAULT_QUESTION_TIMEOUT,
  }
}

function changes(prefs: FePrefs, data: SettingsPayload): SettingsPatch {
  const native = nativeValues(data)
  const patch: SettingsPatch = {}
  if (prefs.steerFollowUps !== undefined && prefs.steerFollowUps !== native.steerFollowUps) {
    patch.follow_up_behavior = prefs.steerFollowUps ? 'steer' : 'queue'
  }
  const enabled = prefs.questionTimeoutEnabled ?? true
  const seconds = prefs.questionTimeoutSecs ?? DEFAULT_QUESTION_TIMEOUT
  if (enabled !== native.questionTimeoutEnabled || seconds !== native.questionTimeoutSecs) {
    patch.toolset = { ask_user_question: { timeout_enabled: enabled, timeout_secs: seconds } }
  }
  return patch
}

export function watchNativePreferences(api: StoreApi<ChatState>) {
  const { pushToast } = toastFor(api.getState)
  type Target = NonNullable<ReturnType<typeof nativeTarget>>
  let target: Target | undefined
  let snapshot: SettingsPayload | undefined
  let running = false
  let pending = false

  // Serialize writes, including a preference update received while the initial
  // read is in flight. Ignore responses after device or access changes.
  async function sync() {
    if (!target) return
    pending = true
    if (running) return
    running = true
    while (pending && target) {
      pending = false
      const current: Target = target
      try {
        const data = snapshot ?? await current.reader.read()
        if (current !== target) continue
        if (!snapshot) {
          // Treat migration like the legacy local cache. A delayed hub read or
          // a preference changed during this request must win over these seeds.
          const entries = entriesFromView({ fePrefs: nativeValues(data) }, 0, 'native')
          usePins.getState().absorb({ entries })
        }
        const patch = changes(usePins.getState().fePrefs, data)
        const result = Object.keys(patch).length ? await current.writer.write(patch) : data
        if (current === target) snapshot = result
      } catch (error) {
        if (current !== target) continue
        snapshot = undefined
        pushToast('Grok Build 会话偏好同步失败，' + (error instanceof Error ? error.message : String(error)))
      }
    }
    running = false
  }

  function connect(state: ChatState) {
    const next = nativeTarget(state)
    if (next?.host === target?.host && next?.writer === target?.writer) return
    target = next
    snapshot = undefined
    void sync()
  }
  const stopChat = api.subscribe((state, prev) => {
    if (state.runtimes !== prev.runtimes || state.runtimeHost !== prev.runtimeHost || state.hostId !== prev.hostId ||
        state.conn !== prev.conn || state.selectedHostId !== prev.selectedHostId || state.guestIdentity !== prev.guestIdentity) connect(state)
  })
  const stopPrefs = usePins.subscribe(({ fePrefs: next }, { fePrefs: prev }) => {
    if (next.steerFollowUps !== prev.steerFollowUps || next.questionTimeoutEnabled !== prev.questionTimeoutEnabled ||
        next.questionTimeoutSecs !== prev.questionTimeoutSecs) void sync()
  })
  connect(api.getState())
  return () => {
    target = undefined
    stopChat()
    stopPrefs()
  }
}
