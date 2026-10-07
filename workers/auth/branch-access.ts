import { requireAdminSession, type AdminSessionStore } from './access.ts'
import { createAdminSessionStore } from './sessions.ts'
import { AuthError, assertRequestOrigin, authConfiguration, type AuthEnvironment } from './http.ts'

export type BranchAccessDependencies = {
  sessions?: AdminSessionStore
  now?: () => Date
}

/** 회원 자료 조회 전에 현재 primary 세션의 지점 권한과 화면이 사용한 권한 버전을 확인한다. */
export async function requireAdminBranchAccess(
  request: Request,
  environment: AuthEnvironment,
  branchId: string,
  dependencies: BranchAccessDependencies = {},
): Promise<void> {
  const configuration = authConfiguration(environment)
  assertRequestOrigin(request, configuration)
  const sessions =
    dependencies.sessions ?? (environment.DB ? createAdminSessionStore(environment.DB) : undefined)
  if (!sessions)
    throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 데이터베이스 설정을 확인해주세요.', 503)
  const now = (dependencies.now ?? (() => new Date()))().toISOString()
  const current = await requireAdminSession(request, configuration, sessions, now)
  if (!current.session.dojos.some((dojo) => dojo.id === branchId))
    throw new AuthError('FORBIDDEN', '이 지점의 관리자 권한이 없습니다.', 403)

  const versionHeader = request.headers.get('X-Bjj-Admin-Version')
  if (versionHeader === null) return
  const version = Number(versionHeader)
  if (!/^[1-9]\d*$/.test(versionHeader) || !Number.isSafeInteger(version))
    throw new AuthError('INVALID_INPUT', '관리자 권한 버전을 확인해주세요.')
  if (version !== current.session.admin.version)
    throw new AuthError(
      'ADMIN_ACCESS_CHANGED',
      '관리자 권한이 변경되었습니다. 현재 권한을 다시 확인해주세요.',
      409,
    )
}
