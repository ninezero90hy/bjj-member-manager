/** 별칭이 있는 업무 SQL과 단일 행 인증이 동일한 자격 수명 조건을 사용한다. */
export function activeDeviceCredential(alias = '') {
  const prefix = alias ? `${alias}.` : ''
  return `${prefix}revoked_at IS NULL AND (${prefix}credential_no_expiry=1 OR ${prefix}credential_expires_at>?)`
}
