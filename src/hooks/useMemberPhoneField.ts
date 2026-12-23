import { useState } from 'react'
import { mobilePhoneFieldError, splitSavedPhone } from '../domain/phone'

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
  const error = unchanged ? undefined : mobilePhoneFieldError(parts)

  return {
    parts,
    setParts,
    legacyPrefix,
    error: checked ? error : undefined,
    validate() {
      setChecked(true)
      if (error) return undefined
      return unchanged ? savedPhone : joined
    },
  }
}
