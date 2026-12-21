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
  const [visited, setVisited] = useState(false)
  const invalid = visited && !value.trim()
  useImperativeHandle(ref, () => ({ revealError: () => setVisited(true) }), [])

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
        onBlur={() => setVisited(true)}
        onChange={(event) => onChange(event.target.value)}
      />
      {invalid && (
        <span className="form-error" role="status" id={errorId}>
          {label}를 입력해 주세요.
        </span>
      )}
    </div>
  )
}
