import type { MembershipStatus } from '../domain/types'

export const statusLabels: Record<MembershipStatus, string> = {
  active: '이용 중',
  expired: '만료',
  paused: '휴회',
  upcoming: '이용 예정',
  none: '회원권 없음',
  refunded: '환불 · 이용 중지',
}
