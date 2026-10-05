import { createAdminSessionStore } from './sessions.ts'
import {
  SESSION_COOKIE,
  requireAdminSession,
  assertSessionCsrf,
  adminSessionResponse,
} from './access.ts'
import { createAdminAccountStore } from './accounts.ts'
import { createGoogleVerifier, GoogleVerificationError } from './google.ts'
import {
  AuthError,
  assertRequestOrigin,
  authConfiguration,
  authCookie,
  authJson,
  credentialHash,
  equalSecret,
  randomCredential,
  readAuthBody,
  readAuthCookie,
  type AuthEnvironment,
} from './http.ts'

const LOGIN_CHALLENGE_SECONDS = 300
const LOGIN_COOKIE = 'bjj_login'
const AUTH_ROUTES = new Map([
  ['/api/admin/auth/config', 'GET'],
  ['/api/admin/auth/challenge', 'GET'],
  ['/api/admin/auth/google', 'POST'],
  ['/api/admin/me', 'GET'],
  ['/api/admin/auth/logout', 'POST'],
])
const verifyGoogle = createGoogleVerifier()
export type AuthDependencies = {
  accounts?: ReturnType<typeof createAdminAccountStore>
  sessions?: ReturnType<typeof createAdminSessionStore>
  verifyGoogle?: ReturnType<typeof createGoogleVerifier>
  now?: () => Date
}

/** Google 검증과 승인 계정 연결을 처리한다. 테스트 의존성은 코드에서만 주입한다. */
export async function adminAuthResponse(
  request: Request,
  environment: AuthEnvironment,
  dependencies: AuthDependencies = {},
): Promise<Response> {
  const path = new URL(request.url).pathname
  try {
    const method = AUTH_ROUTES.get(path)
    if (!method) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (request.method !== method)
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: method,
      })
    if (path === '/api/admin/auth/config' && request.method === 'GET') {
      const previewEnabled =
        (environment.APP_ENV === 'development' || environment.APP_ENV === 'test') &&
        environment.PREVIEW_ENABLED === 'true'

      if (environment.AUTH_ENABLED !== 'true')
        return authJson({ enabled: false, configured: false, previewEnabled })
      try {
        const configuration = authConfiguration(environment)
        return authJson({
          enabled: true,
          previewEnabled: false,
          configured: Boolean(environment.DB),
          clientId: configuration.clientId,
        })
      } catch {
        return authJson({ enabled: true, configured: false, previewEnabled: false })
      }
    }
    const configuration = authConfiguration(environment)
    if (!environment.DB && !dependencies.accounts)
      throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 데이터베이스 설정을 확인해주세요.', 503)
    const accounts =
      dependencies.accounts ??
      (environment.DB ? createAdminAccountStore(environment.DB) : undefined)
    if (!accounts)
      throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 데이터베이스 설정을 확인해주세요.', 503)
    assertRequestOrigin(request, configuration)
    const now = (dependencies.now ?? (() => new Date()))()
    const sessions =
      dependencies.sessions ??
      (environment.DB ? createAdminSessionStore(environment.DB) : undefined)
    if (path === '/api/admin/me') {
      if (!sessions)
        throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 세션 설정을 확인해주세요.', 503)
      const current = await requireAdminSession(request, configuration, sessions, now.toISOString())
      return adminSessionResponse(current.session, current.credential)
    }
    if (path === '/api/admin/auth/logout') {
      if (!sessions)
        throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 세션 설정을 확인해주세요.', 503)
      const credential = readAuthCookie(request, SESSION_COOKIE, configuration)
      if (credential) {
        await assertSessionCsrf(request, credential)
        await sessions.revoke(credential, now.toISOString())
      }
      return new Response(null, {
        status: 204,
        headers: {
          'Cache-Control': 'no-store',
          'Set-Cookie': authCookie(SESSION_COOKIE, '', configuration, 0),
        },
      })
    }
    if (path === '/api/admin/auth/challenge' && request.method === 'GET') {
      const credential = randomCredential()
      const nonce = randomCredential()
      await accounts.createChallenge(
        await credentialHash(credential),
        await credentialHash(nonce),
        new Date(now.getTime() + LOGIN_CHALLENGE_SECONDS * 1000).toISOString(),
        now.toISOString(),
      )
      return authJson({ nonce, clientId: configuration.clientId }, 200, {
        'Set-Cookie': authCookie(LOGIN_COOKIE, credential, configuration, LOGIN_CHALLENGE_SECONDS),
      })
    }
    if (path === '/api/admin/auth/google' && request.method === 'POST') {
      const body = await readAuthBody(request)
      if (
        typeof body.credential !== 'string' ||
        typeof body.nonce !== 'string' ||
        !/^[A-Za-z0-9_-]{43}$/.test(body.nonce)
      )
        throw new AuthError('INVALID_INPUT', 'Google 로그인 응답을 확인해주세요.')
      const cookie = readAuthCookie(request, LOGIN_COOKIE, configuration)
      if (!cookie)
        throw new AuthError('INVALID_LOGIN_CHALLENGE', '로그인을 새로 시작해주세요.', 401)
      const nonceHash = await accounts.consumeChallenge(
        await credentialHash(cookie),
        now.toISOString(),
      )
      if (!nonceHash || !(await equalSecret(nonceHash, await credentialHash(body.nonce))))
        throw new AuthError('INVALID_LOGIN_CHALLENGE', '로그인을 새로 시작해주세요.', 401)
      const identity = await (dependencies.verifyGoogle ?? verifyGoogle)(
        body.credential,
        configuration.clientId,
        body.nonce,
      )
      const admin = await accounts.findBySubject(identity.sub)
      if (!admin) {
        const requestId = await accounts.requestApproval(identity, now.toISOString())
        return authJson(
          {
            code: 'ADMIN_APPROVAL_REQUIRED',
            message: '관리자 등록 신청을 남겼습니다. 총관리자의 승인이 필요합니다.',
            requestId,
          },
          403,
        )
      }
      if (admin.disabledAt)
        throw new AuthError('ADMIN_DISABLED', '사용이 중지된 관리자 계정입니다.', 403)
      if (!sessions)
        throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 세션 설정을 확인해주세요.', 503)
      const issued = await sessions.issue(
        admin.id,
        now.toISOString(),
        readAuthCookie(request, SESSION_COOKIE, configuration),
      )
      const session = await sessions.read(issued.credential, now.toISOString())
      if (!session) throw new AuthError('SESSION_EXPIRED', '관리자 권한을 다시 확인해주세요.', 401)
      const headers = new Headers()
      headers.append('Set-Cookie', authCookie(LOGIN_COOKIE, '', configuration, 0))
      headers.append(
        'Set-Cookie',
        authCookie(
          SESSION_COOKIE,
          issued.credential,
          configuration,
          Math.floor((Date.parse(issued.expiresAt) - now.getTime()) / 1000),
        ),
      )
      return adminSessionResponse(session, issued.credential, headers)
    }
    return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    if (error instanceof GoogleVerificationError) {
      const unavailable = error.code === 'GOOGLE_UNAVAILABLE'
      return authJson(
        {
          code: error.code,
          message: unavailable
            ? 'Google 로그인을 확인할 수 없습니다. 잠시 후 다시 시도해주세요.'
            : '유효한 Google 로그인이 필요합니다.',
        },
        unavailable ? 503 : 401,
      )
    }
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '관리자 정보를 확인할 수 없습니다. 잠시 후 다시 시도해주세요.',
      },
      503,
    )
  }
}
