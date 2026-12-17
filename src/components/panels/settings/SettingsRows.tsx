import type { ReactNode } from 'react'
import { useCodexTheme } from '../../../store/theme'
import { Spinner } from '../../ui/Spinner'

/** 分类内的小节标题 + 行组。 */
export function SettingsGroup({
  title,
  hint,
  children,
}: {
  title: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="gn-settings-group border-b border-gn-prompt-border/50 py-1 last:border-b-0">
      <div className="flex items-baseline gap-1.5 border-b border-gn-prompt-border/30 bg-gn-bg-base px-3 pt-2 pb-1.5 sm:border-0 sm:bg-transparent sm:px-4 sm:pt-1.5 sm:pb-0.5">
        <span className="text-[11px] font-medium tracking-wide text-gn-fg2 sm:text-[10.5px]">
          {title}
        </span>
        {hint ? (
          <span className="text-[10.5px] text-gn-gutter sm:text-[10px]">{hint}</span>
        ) : null}
      </div>
      {children}
    </div>
  )
}

/**
 * One settings row: key + hint on the left, control on the right. Narrow
 * panes (and mobile) stack the control under the label for multi-item choices,
 * while keeping single toggles / inputs inline for a clean mobile settings layout.
 */
export function SettingRow({
  label,
  hint,
  code,
  stackOnMobile = false,
  children,
}: {
  label: string
  hint?: string
  /** 配置键名，悬停可见，界面不直接展示。 */
  code?: string
  /** 移动端多选项（如 ChoiceTabs）强制换行堆叠，默认单控件左右同行。 */
  stackOnMobile?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={`gn-setting-row border-b border-gn-prompt-border/40 px-3 py-3 last:border-b-0 sm:px-4 sm:py-2.5 ${
        stackOnMobile
          ? 'flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6'
          : 'flex items-start justify-between gap-3 sm:gap-6'
      }`}
    >
      <div className="min-w-0 flex-1">
        <div
          className="text-[13px] leading-snug text-gn-fg sm:text-[12px]"
          title={code ?? label}
        >
          {label}
        </div>
        {hint ? (
          <div className="mt-1 text-[11.5px] leading-relaxed text-gn-fg2 sm:mt-0.5 sm:text-[10.5px] sm:leading-snug">
            {hint}
          </div>
        ) : null}
      </div>
      <div
        className={`flex min-w-0 flex-wrap items-center gap-1.5 sm:max-w-[58%] sm:justify-end sm:gap-1 ${
          stackOnMobile
            ? 'w-full justify-end self-start sm:w-auto sm:self-center'
            : 'max-w-[52%] shrink-0 justify-end self-center'
        }`}
      >
        {children}
      </div>
    </div>
  )
}

/** 互斥的设置选项。 */
export function ChoiceTabs<T extends string>({
  choices,
  value,
  disabled,
  busyId,
  ariaLabel,
  onPick,
}: {
  choices: readonly { id: T; label: string }[]
  value: T
  disabled?: boolean
  /** 正在提交的那一档：给它转圈，其余档位一起禁用。 */
  busyId?: T
  ariaLabel?: string
  onPick: (id: T) => void
}) {
  const codex = useCodexTheme()
  if (codex && choices.length > 2) {
    return (
      <select
        aria-label={ariaLabel}
        className={settingSelectClass}
        value={value}
        disabled={disabled || busyId != null}
        onChange={(event) => {
          const choice = choices.find((item) => item.id === event.target.value)
          if (choice && choice.id !== value) onPick(choice.id)
        }}
      >
        {choices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
      </select>
    )
  }
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className="flex max-w-full flex-wrap items-center justify-end gap-x-1.5 gap-y-2 sm:inline-flex sm:gap-x-1 sm:gap-y-1.5"
    >
      {choices.map((c) => {
        const on = value === c.id
        const busy = busyId === c.id
        return (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            title={on ? `当前：${c.label}` : `切到 ${c.label}`}
            onClick={() => {
              if (on) return
              onPick(c.id)
            }}
            className={`inline-flex min-h-8 shrink-0 items-center justify-center gap-1 rounded-md border px-2.5 py-1 text-[11.5px] leading-none transition-colors disabled:cursor-not-allowed sm:min-h-0 sm:px-3 sm:py-1 sm:text-[11px] ${
              on
                ? 'border-gn-green/50 bg-gn-bg-highlight font-medium text-gn-green cursor-default'
                : 'border-gn-prompt-border/60 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg'
            } disabled:opacity-50`}
          >
            {busy ? <Spinner size={10} /> : null}
            {c.label}
          </button>
        )
      })}
    </div>
  )
}

const ON_OFF_CHOICES: readonly { id: 'on' | 'off'; label: string }[] = [
  { id: 'on', label: 'on' },
  { id: 'off', label: 'off' },
]

export function ToggleTabs({
  on,
  busy,
  disabled,
  title,
  onClick,
}: {
  on: boolean
  busy?: boolean
  disabled?: boolean
  title: string
  onClick: () => void
}) {
  const codex = useCodexTheme()
  if (codex) {
    return (
      <button
        type="button"
        className="gn-setting-switch"
        role="switch"
        aria-label={title}
        aria-checked={on}
        aria-busy={busy}
        disabled={disabled || busy}
        title={title}
        onClick={onClick}
      >
        <span>{busy && <Spinner size={12} />}</span>
      </button>
    )
  }
  return (
    <ChoiceTabs
      choices={ON_OFF_CHOICES}
      value={on ? 'on' : 'off'}
      ariaLabel={title}
      disabled={disabled}
      busyId={busy ? (on ? 'on' : 'off') : undefined}
      onPick={(id) => {
        if ((id === 'on') !== on) onClick()
      }}
    />
  )
}

export const settingSelectClass = 'min-h-8 max-w-full rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1 text-[12px] text-gn-fg outline-none sm:min-h-0'

const FOLLOW_UP_CHOICES: { id: 'queue' | 'steer'; label: string }[] = [
  { id: 'queue', label: '排队' },
  { id: 'steer', label: '引导' },
]

export function FollowUpRow({
  value,
  disabled,
  busy,
  onPick,
}: {
  value: 'queue' | 'steer'
  disabled?: boolean
  busy?: boolean
  onPick: (value: 'queue' | 'steer') => void
}) {
  return (
    <SettingsGroup title="会话行为">
      <SettingRow
        label="忙时处理"
        code="follow_up_behavior"
        hint="排队会等当前回合结束后发送，引导会在当前回合中补充指令。"
        stackOnMobile
      >
        <ChoiceTabs
          choices={FOLLOW_UP_CHOICES}
          value={value}
          disabled={disabled}
          busyId={busy ? value : undefined}
          onPick={onPick}
        />
      </SettingRow>
    </SettingsGroup>
  )
}
