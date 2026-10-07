import {
  AuthError,
  authJson,
  credentialHash,
  equalCredentialHashes,
  readAuthCookie,
  type AuthConfiguration,
} from './http.ts'
import type { createAdminSessionStore } from './sessions.ts'

export const SESSION_COOKIE = 'bjj_admin'
export type AdminSessionStore = ReturnType<typeof createAdminSessionStore>
export type CurrentAdminSession = NonNullable<Awaited<ReturnType<AdminSessionStore['read']>>>

/** 세션 쿠키와 현재 D1 계정 상태를 확인한다. 화면의 역할·지점 주장은 사용하지 않는다. */
export async function requireAdminSession(
  request: Request,
  configuration: AuthConfiguration,
  sessions: AdminSessionStore,
  now: string,
) {
  const credential = readAuthCookie(request, SESSION_COOKIE, configuration)
  if (!credential) throw new AuthError('AUTH_REQUIRED', '관리자 로그인이 필요합니다.', 401)
  const session = await sessions.read(credential, now)
  if (!session)
    throw new AuthError(
      'SESSION_EXPIRED',
      '로그인이 만료되었거나 권한이 해제되었습니다. 다시 로그인해주세요.',
      401,
    )
  return { credential, session }
}

/** HttpOnly 세션 원문을 노출하지 않고 동일 출처 화면에서 사용할 CSRF 값을 파생한다. */
export async function sessionCsrf(credential: string) {
  return credentialHash(`bjj-admin-csrf:${credential}`)
}

/** 상태 변경 요청은 서버 쿠키에 묶인 CSRF 헤더까지 검증한다. */
export async function assertSessionCsrf(request: Request, credential: string) {
  const supplied = request.headers.get('X-CSRF-Token')
  if (
    !supplied ||
    !/^[a-f0-9]{64}$/.test(supplied) ||
    !(await equalCredentialHashes(await sessionCsrf(credential), supplied))
  )
    throw new AuthError('INVALID_CSRF', '화면을 새로고침한 뒤 다시 요청해주세요.', 403)
}

/** 관리자 화면에 필요한 정보만 반환하며 Google sub·세션 해시·원문은 제외한다. */
export async function adminSessionResponse(
  session: CurrentAdminSession,
  credential: string,
  headers: Record<string, string> | Headers = {},
) {
  const { id, name, email, role, version } = session.admin
  return authJson(
    {
      admin: { id, name, email, role, version },
      dojos: session.dojos,
      expiresAt: session.expiresAt,
      csrfToken: await sessionCsrf(credential),
    },
    200,
    headers,
  )
}
