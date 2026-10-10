const DEFAULT_E2E_PORT = '5174'
const MIN_TCP_PORT = 1
const MAX_TCP_PORT = 65_535

/** 기존 서버를 건드리지 않고 별도 E2E 포트를 지정하며 잘못된 환경 값은 시작 전에 거절한다. */
export function readE2EPort(value: string | undefined): string {
  if (value === undefined) return DEFAULT_E2E_PORT
  if (!/^\d+$/.test(value)) throw new Error('BJJ_E2E_PORT는 유효한 TCP 포트여야 합니다.')
  const port = Number(value)
  if (!Number.isSafeInteger(port) || port < MIN_TCP_PORT || port > MAX_TCP_PORT)
    throw new Error('BJJ_E2E_PORT는 1부터 65535 사이의 정수여야 합니다.')
  return String(port)
}
