/** 11자리 전화번호를 화면에서 3-4-4로 표시하며 그 밖의 기존 값은 보존한다. */
export function formatPhoneNumber(phone: string): string {
  const groups = /^(\d{3})-?(\d{4})-?(\d{4})$/.exec(phone)
  if (!groups) return phone
  return `${groups[1]}-${groups[2]}-${groups[3]}`
}
