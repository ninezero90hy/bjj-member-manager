const REDIRECT_LIFETIME_MS = 10_000
let pending: { token: string; target: string; epoch: number; expiresAt: number } | undefined

/** 관리자 진입에서 첫 지점으로 이어지는 내부 이동에만 확인 결과를 연결한다. */
export function createAdminLandingRedirect(target: string, epoch: number) {
  const token = crypto.randomUUID()
  pending = { token, target, epoch, expiresAt: Date.now() + REDIRECT_LIFETIME_MS }
  return { adminLandingToken: token }
}

/** 내부 이동의 일회용 표식은 대상과 세션이 일치할 때만 소비한다. */
export function consumeAdminLandingRedirect(
  target: string,
  epoch: number,
  state: unknown,
): boolean {
  if (!pending || !state || typeof state !== 'object' || !('adminLandingToken' in state))
    return false
  if (state.adminLandingToken !== pending.token) return false
  const current = pending
  pending = undefined
  return current.target === target && current.epoch === epoch && Date.now() <= current.expiresAt
}
