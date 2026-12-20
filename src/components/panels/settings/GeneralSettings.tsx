import { useState } from 'react'
import { usePane } from '../../../hooks/usePane'
import { TOOL_CALL_DENSITY_CHOICES } from '../../../api/transport'
import { DEFAULT_QUESTION_TIMEOUT, useFePrefs, usePins, writeHubPreferences } from '../../../store/historyPins'
import { reuseLastSelection, reuseLastSelectionKey } from '../../../store/prefsEntries'
import { densityForRank, toolCallDensityRank } from '../../../store/settings'
import { ChoiceTabs, SettingRow, SettingsGroup, ToggleTabs } from './SettingsRows'

const followUpChoices = [
  { id: 'queue', label: '排队' },
  { id: 'steer', label: '引导' },
] as const

export function GeneralSettings() {
  const { useChatStore } = usePane()
  const hub = useChatStore(state => state.mode === 'hub' && !state.guestIdentity)
  const reuse = usePins(state => reuseLastSelection(state.entries))
  const sync = usePins(state => state.defaultsSync)
  const prefs = useFePrefs(s => s.fePrefs)
  const setFePrefs = useFePrefs(s => s.setFePrefs)
  const density = densityForRank(prefs.toolDensityRank)
  const pageFlip = prefs.pageFlipOnSend !== false
  const timeout = prefs.questionTimeoutEnabled !== false
  const [draft, setDraft] = useState<string>()

  function commitTimeout() {
    const seconds = Number(draft)
    setDraft(undefined)
    if (Number.isInteger(seconds) && seconds >= 1 && seconds <= 86400) {
      setFePrefs({ questionTimeoutSecs: seconds })
    }
  }

  return (
    <section>
      <SettingsGroup title="会话行为">
        <SettingRow label="忙时处理" hint="引导会在当前回合补充指令。不支持引导时自动排队。" stackOnMobile>
          <ChoiceTabs
            ariaLabel="忙时处理"
            choices={followUpChoices}
            value={prefs.steerFollowUps ? 'steer' : 'queue'}
            onPick={value => setFePrefs({ steerFollowUps: value === 'steer' })}
          />
        </SettingRow>
        <SettingRow label="发送后翻页" hint="发送后将新消息移到滚动区顶部。">
          <ToggleTabs on={pageFlip} title="发送后翻页" onClick={() => setFePrefs({ pageFlipOnSend: !pageFlip })} />
        </SettingRow>
        <SettingRow label="移动端实例悬浮按钮" hint="拖动调整位置，轻点切换最多 4 个实例。各实例在后台持续接收回复。">
          <ToggleTabs
            on={!!prefs.mobilePaneSwitcher}
            title="移动端实例悬浮按钮"
            onClick={() => setFePrefs({ mobilePaneSwitcher: !prefs.mobilePaneSwitcher })}
          />
        </SettingRow>
        <SettingRow label="新对话自动待办" code="auto_todo_new_session" hint="自动将新建的对话加入待办列表。">
          <ToggleTabs
            on={prefs.autoTodoNewSession}
            title="发起新对话时自动将其设为待办，改动即时生效"
            onClick={() => setFePrefs({ autoTodoNewSession: !prefs.autoTodoNewSession })}
          />
        </SettingRow>
        {hub && (
          <SettingRow label="新对话沿用上次选择"
            hint={sync === 'retry' ? '尚未保存到 Hub，正在重试' : 'Hub 按 Host 和 Agent 记住上次选择的权限、模型和思考强度。'}>
            <ToggleTabs on={reuse} title="新对话沿用上次选择"
              onClick={() => writeHubPreferences({ [reuseLastSelectionKey]: String(!reuse) })} />
          </SettingRow>
        )}
      </SettingsGroup>
      <SettingsGroup title="滚动区">
        <SettingRow label="工具调用密度" hint={TOOL_CALL_DENSITY_CHOICES[toolCallDensityRank(density)].desc} stackOnMobile>
          <ChoiceTabs
            ariaLabel="工具调用密度"
            choices={TOOL_CALL_DENSITY_CHOICES}
            value={density}
            onPick={value => setFePrefs({ toolDensityRank: toolCallDensityRank(value) })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="提问卡片">
        <SettingRow label="提问超时" hint="超时后跳过问题。下个回合生效，Grok Build 需新建会话。">
          <ToggleTabs on={timeout} title="提问超时" onClick={() => setFePrefs({ questionTimeoutEnabled: !timeout })} />
        </SettingRow>
        <SettingRow label="超时秒数" hint="1–86400 秒，默认 1800 秒。">
          <input
            aria-label="超时秒数"
            type="number"
            inputMode="numeric"
            min={1}
            max={86400}
            disabled={!timeout}
            value={draft ?? prefs.questionTimeoutSecs ?? DEFAULT_QUESTION_TIMEOUT}
            onChange={event => setDraft(event.target.value)}
            onBlur={commitTimeout}
            onKeyDown={event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitTimeout()
              }
            }}
            className="w-28 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1 text-[12px] text-gn-fg outline-none focus:border-gn-magenta/50 disabled:opacity-50"
          />
        </SettingRow>
      </SettingsGroup>
    </section>
  )
}
