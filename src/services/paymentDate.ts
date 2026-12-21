import { parsePaymentDateCorrection } from '../domain/paymentDate'
import { requestApi } from './apiRequest'
import { AdminAuthError } from './adminAuth'

export async function savePaymentDate(
  branchId: string,
  memberId: string,
  paymentId: string,
  input: ReturnType<typeof parsePaymentDateCorrection>,
  key: string,
  csrf: string,
  version: number,
  signal: AbortSignal,
) {
  const { response, body } = await requestApi(
    `/api/admin/dojos/${encodeURIComponent(branchId)}/members/${encodeURIComponent(memberId)}/payments/${encodeURIComponent(paymentId)}/date`,
    {
      method: 'POST',
      signal,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        'Content-Type': 'application/json',
        'X-Bjj-Request': '1',
        'X-Bjj-Admin-Version': String(version),
        'X-CSRF-Token': csrf,
        'Idempotency-Key': key,
      },
      body: JSON.stringify(parsePaymentDateCorrection(input)),
    },
  )
  if (!response.ok) {
    const code =
      body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
        ? body.code
        : 'PAYMENT_DATE_FAILED'
    throw new AdminAuthError(code, '결제일 정정 요청을 처리하지 못했습니다.', response.status)
  }
  if (
    !body ||
    typeof body !== 'object' ||
    !('branchId' in body) ||
    body.branchId !== branchId ||
    !('targetId' in body) ||
    body.targetId !== paymentId ||
    !('version' in body) ||
    body.version !== input.sequence + 1
  )
    throw new Error('결제일 정정 결과를 확인할 수 없습니다.')
}
