import type { D1Database } from '@cloudflare/workers-types'
import { MAX_MEMBER_TRANSFER_ROWS, parseMemberSnapshot } from '../../src/domain/memberTransfer.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from './registration.ts'
import { AuthError, credentialHash, authJson, type AuthEnvironment } from '../auth/http.ts'
import { readAdminBranchSession, type BranchAccessDependencies } from '../auth/branch-access.ts'

/** 같은 primary batch에서 현재 권한과 지점 기본정보를 확인한다. 상한 초과를 부분 성공으로 내보내지 않는다. */
export async function exportMemberSnapshot(
  database: D1Database,
  actor: MemberActor,
  branchId: string,
  now: string,
) {
  const session = database.withSession('first-primary')
  const authority = [
    branchId,
    actor.adminId,
    actor.version,
    await credentialHash(actor.credential),
    now,
  ]
  const results = await session.batch<Record<string, unknown>>([
    session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
    session
      .prepare(
        `SELECT m.id, m.name, m.phone, m.registered_date AS registeredDate, m.notes AS note
      FROM members m WHERE m.dojo_id = ? AND ${CURRENT_MEMBER_ACTOR} ORDER BY m.id LIMIT ?`,
      )
      .bind(branchId, ...authority, MAX_MEMBER_TRANSFER_ROWS + 1),
  ])
  if (results.some((result) => !result.success)) throw new Error('회원 내보내기 조회 실패')
  if (results[0].results[0]?.allowed !== 1)
    throw new AuthError('FORBIDDEN', '현재 지점 내보내기 권한이 없습니다.', 403)
  if (results[1].results.length > MAX_MEMBER_TRANSFER_ROWS)
    throw new AuthError('EXPORT_LIMIT', '회원 수가 내보내기 상한을 초과했습니다.', 409)
  return parseMemberSnapshot({ branchId, members: results[1].results }, branchId)
}

/** 인증된 현재 지점의 전체 기본정보만 반환하며 검색 조건·다른 메서드·미리보기 접근을 거절한다. */
export async function memberExportResponse(
  request: Request,
  environment: AuthEnvironment,
  dependencies: BranchAccessDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const match = /^\/api\/admin\/dojos\/([A-Za-z0-9_-]{1,100})\/member-export$/u.exec(url.pathname)
    if (!match) return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    if (request.method !== 'GET')
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '조회 전용입니다.' }, 405, {
        Allow: 'GET',
      })
    if ([...url.searchParams].length)
      throw new AuthError('INVALID_INPUT', '내보내기 조건을 확인해주세요.')
    if (!['development', 'test', 'production'].includes(environment.APP_ENV ?? ''))
      throw new AuthError('AUTH_NOT_CONFIGURED', '회원 관리 환경을 확인해주세요.', 503)
    const current = await readAdminBranchSession(request, environment, match[1], dependencies)
    if (!environment.DB)
      throw new AuthError('AUTH_NOT_CONFIGURED', '데이터베이스 설정을 확인해주세요.', 503)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    return authJson(
      await exportMemberSnapshot(
        environment.DB,
        {
          adminId: current.session.admin.id,
          version: current.session.admin.version,
          credential: current.credential,
        },
        match[1],
        now,
      ),
    )
  } catch (failure) {
    if (failure instanceof AuthError)
      return authJson({ code: failure.code, message: failure.message }, failure.status)
    return authJson(
      { code: 'DATABASE_UNAVAILABLE', message: '회원 내보내기 응답을 확인하지 못했습니다.' },
      503,
    )
  }
}
