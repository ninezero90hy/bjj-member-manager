import { useState } from 'react'
import { INVALID_MEMBER_PHONE, parseMobilePhoneParts, splitSavedPhone } from '../domain/phone'

export function useMemberPhoneField(savedPhone?: string) {
  const [parts, setParts] = useState(() =>
    savedPhone === undefined
      ? { prefix: '010', middle: '', last: '' }
      : splitSavedPhone(savedPhone),
  )
  const [checked, setChecked] = useState(false)
  const joined = parts.prefix + parts.middle + parts.last
  const unchanged = savedPhone !== undefined && joined === savedPhone.replace(/\D/g, '')
  const legacyPrefix = savedPhone === undefined ? undefined : splitSavedPhone(savedPhone).prefix
  const valid =
    unchanged || Boolean(parseMobilePhoneParts(`${parts.prefix}-${parts.middle}-${parts.last}`))

  return {
    parts,
    setParts,
    legacyPrefix,
    error: checked && !valid ? INVALID_MEMBER_PHONE.message : undefined,
    validate() {
      setChecked(true)
      if (!valid) return undefined
      return unchanged ? savedPhone : joined
    },
  }
}
