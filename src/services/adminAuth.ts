import { requestApi } from './apiRequest'
import type { AdminAuthConfiguration, AdminLoginChallenge, AdminSession } from '../domain/admin'

const AUTH_PATH = '/api/admin/auth'
const INVALID_RESPONSE = '관리자 인증 응답을 확인할 수 없습니다.'
const REQUEST_FAILURE = '관리자 인증 요청을 처리하지 못했습니다. 다시 시도해주세요.'
const SERVICE_CONFIGURATION_FAILURE = '서비스를 사용할 수 없습니다. 서비스 운영자에게 문의해주세요.'

export class AdminAuthError extends Error {
  readonly code: string
  readonly status: number
  readonly requestId?: string

  constructor(code: string, message: string, status: number, requestId?: string) {
    super(code === 'AUTH_NOT_CONFIGURED' ? SERVICE_CONFIGURATION_FAILURE : message)
    this.name = 'AdminAuthError'
    this.code = code
    this.status = status
    this.requestId = requestId
  }
}

/** 조회에서 계정·지점 권한이 달라졌으면 기존 화면을 버리고 서버 세션을 다시 확인한다. */
export function requiresAdminSessionRefresh(error: unknown): boolean {
  if (!(error instanceof AdminAuthError)) return false
  return error.status === 403 || (error.status === 409 && error.code === 'ADMIN_ACCESS_CHANGED')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(INVALID_RESPONSE)
  return value
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(INVALID_RESPONSE)
  return value
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error(INVALID_RESPONSE)
  return value
}

/** 서버가 승인한 계정·지점 응답을 검증하고 인증 정보를 메모리에서만 사용한다. */
function parseSession(value: unknown): AdminSession {
  const session = record(value)
  const admin = record(session.admin)
  if (admin.role !== 'super_admin' && admin.role !== 'branch_admin')
    throw new Error(INVALID_RESPONSE)
  if (
    typeof admin.version !== 'number' ||
    !Number.isSafeInteger(admin.version) ||
    admin.version < 1
  )
    throw new Error(INVALID_RESPONSE)
  if (!Array.isArray(session.dojos)) throw new Error(INVALID_RESPONSE)
  const entries: readonly unknown[] = session.dojos
  const dojos = entries.map((entry) => {
    const dojo = record(entry)
    const slug = text(dojo.slug)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(INVALID_RESPONSE)
    return { id: text(dojo.id), slug, name: text(dojo.name) }
  })
  if (new Set(dojos.map((dojo) => dojo.id)).size !== dojos.length) throw new Error(INVALID_RESPONSE)
  if (new Set(dojos.map((dojo) => dojo.slug)).size !== dojos.length)
    throw new Error(INVALID_RESPONSE)
  const expiresAt = text(session.expiresAt)
  if (!Number.isFinite(Date.parse(expiresAt))) throw new Error(INVALID_RESPONSE)
  return {
    admin: {
      id: text(admin.id),
      name: text(admin.name),
      email: text(admin.email),
      role: admin.role,
      version: admin.version,
    },
    dojos,
    csrfToken: text(session.csrfToken),
    expiresAt,
  }
}

async function request(
  path: string,
  options: RequestInit = {},
  activity = true,
  deadline?: number | null,
  expectedStatus?: number,
): Promise<unknown> {
  const headers = new Headers(options.headers)
  headers.set('X-Bjj-Request', '1')
  const { response, body } = await requestApi(
    path,
    {
      ...options,
      headers,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
    },
    activity,
    deadline,
  )
  if (response.status === 204) return undefined
  if (response.ok && expectedStatus !== undefined && response.status !== expectedStatus)
    throw new AdminAuthError('REQUEST_FAILED', REQUEST_FAILURE, response.status)

  if (!response.ok) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new AdminAuthError('REQUEST_FAILED', REQUEST_FAILURE, response.status)
    const error = record(body)
    const code = typeof error.code === 'string' ? error.code : 'REQUEST_FAILED'
    const message = typeof error.message === 'string' ? error.message : REQUEST_FAILURE
    const requestId = typeof error.requestId === 'string' ? error.requestId : undefined
    throw new AdminAuthError(code, message, response.status, requestId)
  }
  return body
}

/** 쿠키 세션을 사용하는 관리자 API다. Google 토큰과 CSRF 값은 로컬 저장소에 남기지 않는다. */
export const adminAuth = {
  async configuration(signal?: AbortSignal): Promise<AdminAuthConfiguration> {
    const configuration = record(await request(`${AUTH_PATH}/config`, { signal }))
    return {
      enabled: boolean(configuration.enabled),
      configured: boolean(configuration.configured),
      previewEnabled: boolean(configuration.previewEnabled),
      clientId: configuration.clientId === undefined ? undefined : text(configuration.clientId),
    }
  },
  async challenge(signal?: AbortSignal): Promise<AdminLoginChallenge> {
    const challenge = record(await request(`${AUTH_PATH}/challenge`, { signal }))
    return { nonce: text(challenge.nonce), clientId: text(challenge.clientId) }
  },
  async session(signal?: AbortSignal, quiet = false): Promise<AdminSession> {
    return parseSession(await request('/api/admin/me', { signal }, !quiet))
  },
  async login(credential: string, nonce: string, signal?: AbortSignal): Promise<AdminSession> {
    signal?.throwIfAborted()
    return parseSession(
      await request(
        `${AUTH_PATH}/google`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ credential, nonce }),
        },
        false,
        null,
      ),
    )
  },
  async logout(csrfToken: string, signal?: AbortSignal): Promise<void> {
    await request(
      `${AUTH_PATH}/logout`,
      {
        method: 'POST',
        headers: { 'X-CSRF-Token': csrfToken },
        signal,
      },
      false,
      null,
      204,
    )
  },
}
