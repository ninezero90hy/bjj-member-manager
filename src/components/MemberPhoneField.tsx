import { useId, type ClipboardEvent } from 'react'
import { MOBILE_PHONE_PREFIXES, parseMobilePhoneParts } from '../domain/phone'
import type { useMemberPhoneField } from '../hooks/useMemberPhoneField'
import { Input } from './ui/input'
import { NativeSelect } from './ui/native-select'

export function MemberPhoneField({
  field,
  onEdit,
  serverError,
}: {
  field: ReturnType<typeof useMemberPhoneField>
  onEdit: () => void
  serverError?: string
}) {
  const labelId = useId()
  const errorId = useId()
  const { parts, legacyPrefix } = field
  const error = serverError ?? field.error?.message
  function validation(segment: keyof typeof parts) {
    const invalid = Boolean(serverError) || field.error?.field === segment
    return {
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? errorId : undefined,
    }
  }

  function update(next: typeof parts) {
    field.setParts(next)
    onEdit()
  }

  function pastePhone(event: ClipboardEvent<HTMLInputElement>) {
    const pasted = parseMobilePhoneParts(event.clipboardData.getData('text').trim())
    if (!pasted) return
    event.preventDefault()
    update(pasted)
  }

  return (
    <div
      role="group"
      className="member-phone-field"
      aria-labelledby={labelId}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) field.validate()
      }}
    >
      <span id={labelId}>전화번호</span>
      <div className="member-phone-inputs">
        <NativeSelect
          aria-label="전화번호 앞번호"
          {...validation('prefix')}
          value={parts.prefix}
          onChange={(event) => update({ ...parts, prefix: event.target.value })}
        >
          {legacyPrefix !== undefined &&
            MOBILE_PHONE_PREFIXES.every((option) => option !== legacyPrefix) && (
              <option value={legacyPrefix} disabled>
                {legacyPrefix || '—'}
              </option>
            )}
          {MOBILE_PHONE_PREFIXES.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </NativeSelect>
        <span aria-hidden="true">-</span>
        <Input
          aria-label="전화번호 가운데"
          {...validation('middle')}
          placeholder={parts.prefix === '010' ? '4자리' : '3~4자리'}
          type="tel"
          inputMode="numeric"
          autoComplete="off"
          value={parts.middle}
          onPaste={pastePhone}
          onChange={(event) => update({ ...parts, middle: event.target.value })}
        />
        <span aria-hidden="true">-</span>
        <Input
          aria-label="전화번호 마지막"
          {...validation('last')}
          placeholder="4자리"
          type="tel"
          inputMode="numeric"
          autoComplete="off"
          value={parts.last}
          onPaste={pastePhone}
          onChange={(event) => update({ ...parts, last: event.target.value })}
        />
      </div>
      {error && (
        <p className="form-error" id={errorId} role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
