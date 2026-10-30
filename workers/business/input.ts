import { AuthError, isRecord, readAuthBody } from '../auth/http.ts'

/** 인증·CSRF 확인 뒤 구 금전 입력을 거절하고 이전 화면의 미확정 요청 잠금을 유지한다. */
export async function readCurrentBusinessInput(request: Request): Promise<unknown> {
  const input = await readAuthBody(request)
  if (isRecord(input) && ['price', 'amount'].some((field) => field in input))
    throw new AuthError(
      'REQUEST_CONTRACT_CHANGED',
      '업무 입력 방식이 변경됐습니다. 이전 저장 결과를 확인한 뒤 최신 화면을 이용해주세요.',
      422,
    )
  return input
}
