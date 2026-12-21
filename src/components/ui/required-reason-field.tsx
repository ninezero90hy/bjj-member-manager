import { useId, useImperativeHandle, useState, type Ref } from 'react'
import { NoteInput } from './input'

export type RequiredReasonFieldHandle = { revealError: () => void }

/** 필수 사유의 표시와 검증 상태를 유지하며 확인란에서도 오류를 표시할 수 있다. */
export function RequiredReasonField({
  ref,
  label,
  value,
  maxLength = 2000,
  onChange,
}: {
  ref?: Ref<RequiredReasonFieldHandle>
  label: string
  value: string
  maxLength?: number
  onChange: (value: string) => void
}) {
  const id = useId()
  const errorId = `${id}-error`
  const [errorRevealed, setErrorRevealed] = useState(false)
  const missing = !value.trim()
  const invalid = errorRevealed && missing
  function revealError() {
    if (missing) setErrorRevealed(true)
  }
  useImperativeHandle(ref, () => ({ revealError }))

  return (
    <div className="form-field-wide tw:grid tw:gap-2">
      <div className="tw:flex tw:flex-wrap tw:items-baseline tw:gap-2">
        <label htmlFor={id}>{label}</label>
        <span className="tw:text-xs tw:font-semibold tw:text-muted-foreground" aria-hidden="true">
          필수
        </span>
      </div>
      <NoteInput
        id={id}
        required
        maxLength={maxLength}
        value={value}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onBlur={revealError}
        onChange={(event) => onChange(event.target.value)}
      />
      <div className="form-error" aria-live="polite" id={errorId}>
        <span className={invalid ? undefined : 'tw:invisible'} aria-hidden={!invalid || undefined}>
          {label}를 입력해 주세요.
        </span>
      </div>
    </div>
  )
}
