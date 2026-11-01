import { requireAdminSession, assertSessionCsrf } from './access.ts'
import { createAdminSessionStore } from './sessions.ts'
import {
  createAdminManagementStore,
  type AdminApprovalInput,
  type AdminUpdateInput,
} from './management.ts'
import {
  AuthError,
  assertRequestOrigin,
  authConfiguration,
  authJson,
  readAuthBody,
  type AuthEnvironment,
} from './http.ts'

const ADMIN_COLLECTION_PATH = '/api/admin/admins'
const MAX_ASSIGNED_DOJOS = 100
const MAX_LIST_PAGE = 1000
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_-]{1,100}$/

export type ManagementDependencies = {
  sessions?: ReturnType<typeof createAdminSessionStore>
  management?: ReturnType<typeof createAdminManagementStore>
  now?: () => Date
}

function invalidInput(): never {
  throw new AuthError('INVALID_INPUT', '관리자 역할·지점·입력 값을 확인해주세요.')
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !IDENTIFIER_PATTERN.test(value)) return invalidInput()
  return value
}

function assertFields(body: Record<string, unknown>, fields: string[]) {
  if (Object.keys(body).some((field) => !fields.includes(field))) invalidInput()
}

function permissions(body: Record<string, unknown>): Pick<AdminApprovalInput, 'role' | 'dojoIds'> {
  const role = body.role
  if (role !== 'super_admin' && role !== 'branch_admin') return invalidInput()
  if (!Array.isArray(body.dojoIds) || body.dojoIds.length > MAX_ASSIGNED_DOJOS)
    return invalidInput()
  const values: unknown[] = body.dojoIds
  const dojoIds = values.map(identifier)
  if (new Set(dojoIds).size !== dojoIds.length) return invalidInput()
  if (role === 'super_admin' && dojoIds.length !== 0) return invalidInput()
  return { role, dojoIds }
}

function approvalInput(body: Record<string, unknown>): AdminApprovalInput {
  assertFields(body, ['requestId', 'role', 'dojoIds'])
  return { requestId: identifier(body.requestId), ...permissions(body) }
}

function updateInput(body: Record<string, unknown>): AdminUpdateInput {
  assertFields(body, ['version', 'role', 'enabled', 'dojoIds'])
  if (
    typeof body.version !== 'number' ||
    !Number.isSafeInteger(body.version) ||
    body.version < 1 ||
    typeof body.enabled !== 'boolean'
  )
    return invalidInput()
  return { version: body.version, enabled: body.enabled, ...permissions(body) }
}

function listPage(url: URL): number {
  if ([...url.searchParams.keys()].some((key) => key !== 'page')) return invalidInput()
  if (url.searchParams.getAll('page').length > 1) return invalidInput()
  const value = url.searchParams.get('page') ?? '1'
  if (!/^[1-9]\d{0,3}$/.test(value)) return invalidInput()
  const page = Number(value)
  if (page > MAX_LIST_PAGE) return invalidInput()
  return page
}

/** 승인된 총관리자만 계정·지점 권한을 변경하며 세션·CSRF와 저장 시점 권한을 함께 검사한다. */
export async function adminManagementResponse(
  request: Request,
  environment: AuthEnvironment,
  dependencies: ManagementDependencies = {},
): Promise<Response> {
  try {
    const url = new URL(request.url)
    const collection = url.pathname === ADMIN_COLLECTION_PATH
    const target = /^\/api\/admin\/admins\/([^/]+)$/.exec(url.pathname)?.[1]
    if (!collection && !target)
      return authJson({ code: 'NOT_FOUND', message: '경로를 찾을 수 없습니다.' }, 404)
    const methods = collection ? ['GET', 'POST'] : ['PATCH']
    if (!methods.includes(request.method))
      return authJson({ code: 'METHOD_NOT_ALLOWED', message: '지원하지 않는 요청입니다.' }, 405, {
        Allow: methods.join(', '),
      })
    const configuration = authConfiguration(environment)
    assertRequestOrigin(request, configuration)
    const sessions =
      dependencies.sessions ??
      (environment.DB ? createAdminSessionStore(environment.DB) : undefined)
    const management =
      dependencies.management ??
      (environment.DB ? createAdminManagementStore(environment.DB) : undefined)
    if (!sessions || !management)
      throw new AuthError('AUTH_NOT_CONFIGURED', '관리자 데이터베이스 설정을 확인해주세요.', 503)
    const now = (dependencies.now ?? (() => new Date()))().toISOString()
    const current = await requireAdminSession(request, configuration, sessions, now)
    if (current.session.admin.role !== 'super_admin')
      throw new AuthError('FORBIDDEN', '총관리자만 관리자 계정을 관리할 수 있습니다.', 403)
    const actor = { adminId: current.session.admin.id, credential: current.credential }
    if (request.method === 'GET') {
      listPage(url)
      return authJson(await management.list(actor, now))
    }
    await assertSessionCsrf(request, current.credential)
    const body = await readAuthBody(request)
    if (request.method === 'POST')
      return authJson({ admin: await management.approve(actor, approvalInput(body), now) }, 201)
    return authJson({
      admin: await management.update(actor, identifier(target), updateInput(body), now),
    })
  } catch (error) {
    if (error instanceof AuthError)
      return authJson({ code: error.code, message: error.message }, error.status)
    return authJson(
      {
        code: 'DATABASE_UNAVAILABLE',
        message: '관리자 계정을 처리하지 못했습니다. 다시 조회한 뒤 확인해주세요.',
      },
      503,
    )
  }
}
