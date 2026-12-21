import type { AdjustmentDateField } from '../domain/membershipAdjustment'
import { AdminAuthError } from './adminAuth'

/** 권한과 기간을 검증한 응답의 날짜 거절을 일반 저장 충돌과 구분한다. */
export class MembershipDateRejection extends AdminAuthError {
  readonly field?: AdjustmentDateField

  constructor(code: string, message: string, status: number, field?: AdjustmentDateField) {
    super(code, message, status)
    this.field = field
  }
}

export function membershipDateRejection(body: unknown, status: number) {
  if (
    (status !== 409 && status !== 400) ||
    !body ||
    typeof body !== 'object' ||
    !('message' in body) ||
    typeof body.message !== 'string' ||
    !('code' in body) ||
    (body.code !== 'CONFLICT' && body.code !== 'INVALID_INPUT')
  )
    return undefined
  const { code, message } = body
  if ('field' in body && (body.field === 'startDate' || body.field === 'endDate'))
    return new MembershipDateRejection(code, message, status, body.field)
  if (
    /^기존 출석일 \d{4}-\d{2}-\d{2}이 이용기간을 벗어납니다\.$/.test(message) ||
    /^이미 등록된 휴회 \d{4}-\d{2}-\d{2}~\d{4}-\d{2}-\d{2}가 있습니다\.$/.test(message) ||
    message === '변경할 이용기간이 다른 회원권과 겹칩니다.' ||
    message === '정정한 이용기간이 다른 회원권과 겹칩니다.' ||
    message === '정정한 마지막 이용일은 오늘 또는 시작일보다 빠를 수 없습니다.' ||
    message === '오늘과 시작일을 기준으로 이용기간을 확인해주세요.' ||
    message === '횟수권은 마지막 이용일을 늦출 수만 있습니다.' ||
    /^마지막 이용일은 \d{4}-\d{2}-\d{2} 이후로 선택해주세요\.$/.test(message) ||
    message === '오늘과 시작일을 기준으로 마지막 이용일을 확인해주세요.' ||
    message === '변경할 마지막 이용일을 입력해주세요.' ||
    message === '지난 날짜부터 휴회를 등록할 수 없습니다.' ||
    message === '휴회 시작일과 종료일은 현재 이용기간 안에 있어야 합니다.' ||
    message === '휴회 시작일과 종료일은 현재 이용 중인 회원권 안에 있어야 합니다.'
  )
    return new MembershipDateRejection(code, message, status)
  return undefined
}
