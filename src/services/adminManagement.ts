import type { AdminRole } from '../domain/admin'
import type {
  AdminApproval,
  AdminDirectory,
  AdminUpdate,
  ManagedAdmin,
  PendingAdminRequest,
} from '../domain/adminManagement'
import { AdminAuthError } from './adminAuth'

const ADMIN_PATH = '/api/admin/admins'
const PAGE_SIZE = 20
const INVALID_RESPONSE = '관리자 목록 응답을 확인할 수 없습니다.'
const REQUEST_FAILURE = '관리자 정보를 처리하지 못했습니다. 다시 시도해주세요.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(INVALID_RESPONSE)
  return value
}

function text(value: unknown, allowEmpty = false): string {
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new Error(INVALID_RESPONSE)
  return value
}

function positiveInteger(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
    throw new Error(INVALID_RESPONSE)
  return value
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error(INVALID_RESPONSE)
  return value
}

function role(value: unknown): AdminRole {
  if (value !== 'super_admin' && value !== 'branch_admin') throw new Error(INVALID_RESPONSE)
  return value
}

function instant(value: unknown): string {
  const timestamp = text(value)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(timestamp))
    throw new Error(INVALID_RESPONSE)
  if (!Number.isFinite(Date.parse(timestamp))) throw new Error(INVALID_RESPONSE)
  return timestamp
}

function uniqueRecords<T extends { id: string }>(
  value: unknown,
  parse: (entry: unknown) => T,
): T[] {
  if (!Array.isArray(value)) throw new Error(INVALID_RESPONSE)
  const entries: readonly unknown[] = value
  const parsed = entries.map(parse)
  if (new Set(parsed.map((entry) => entry.id)).size !== parsed.length)
    throw new Error(INVALID_RESPONSE)
  return parsed
}

function parseAdmin(value: unknown): ManagedAdmin {
  const admin = record(value)
  if (!Array.isArray(admin.dojoIds)) throw new Error(INVALID_RESPONSE)
  const assignments: readonly unknown[] = admin.dojoIds
  const dojoIds = assignments.map((id) => text(id))
  if (new Set(dojoIds).size !== dojoIds.length) throw new Error(INVALID_RESPONSE)
  const adminRole = role(admin.role)
  if (adminRole === 'super_admin' && dojoIds.length) throw new Error(INVALID_RESPONSE)
  return {
    id: text(admin.id),
    name: text(admin.name),
    email: text(admin.email, true),
    role: adminRole,
    enabled: boolean(admin.enabled),
    version: positiveInteger(admin.version),
    dojoIds,
  }
}

function parseRequest(value: unknown): PendingAdminRequest {
  const pending = record(value)
  return {
    id: text(pending.id),
    email: text(pending.email),
    name: text(pending.name),
    requestedAt: instant(pending.requestedAt),
    expiresAt: instant(pending.expiresAt),
  }
}

/** 서버 목록의 역할·버전·지점과 페이지를 검증하여 잘못된 권한 상태를 표시하지 않는다. */
function parseDirectory(value: unknown, page: number): AdminDirectory {
  const directory = record(value)
  if (directory.page !== page || directory.pageSize !== PAGE_SIZE) throw new Error(INVALID_RESPONSE)
  const dojos = uniqueRecords(directory.dojos, (value) => {
    const dojo = record(value)
    const slug = text(dojo.slug)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error(INVALID_RESPONSE)
    return { id: text(dojo.id), slug, name: text(dojo.name) }
  })
  if (new Set(dojos.map((dojo) => dojo.slug)).size !== dojos.length)
    throw new Error(INVALID_RESPONSE)
  return {
    admins: uniqueRecords(directory.admins, parseAdmin),
    requests: uniqueRecords(directory.requests, parseRequest),
    dojos,
    page,
    pageSize: PAGE_SIZE,
    hasMore: boolean(directory.hasMore),
  }
}

async function request(path: string, options: RequestInit): Promise<unknown> {
  const headers = new Headers(options.headers)
  headers.set('X-Bjj-Request', '1')
  const response = await fetch(path, {
    ...options,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    if (!isRecord(body))
      throw new AdminAuthError('REQUEST_FAILED', REQUEST_FAILURE, response.status)
    throw new AdminAuthError(
      typeof body.code === 'string' ? body.code : 'REQUEST_FAILED',
      typeof body.message === 'string' ? body.message : REQUEST_FAILURE,
      response.status,
    )
  }
  return body
}

/** 총관리자 목록·승인·변경 API다. 변경은 세션 CSRF와 조회 당시 버전으로 검증받는다. */
export const adminManagement = {
  async list(page = 1, signal?: AbortSignal): Promise<AdminDirectory> {
    positiveInteger(page)
    return parseDirectory(await request(`${ADMIN_PATH}?page=${page}`, { signal }), page)
  },
  async approve(
    approval: AdminApproval,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<ManagedAdmin> {
    const response = record(
      await request(ADMIN_PATH, {
        method: 'POST',
        signal,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(approval),
      }),
    )
    return parseAdmin(response.admin)
  },
  async update(
    id: string,
    update: AdminUpdate,
    csrfToken: string,
    signal?: AbortSignal,
  ): Promise<ManagedAdmin> {
    const response = record(
      await request(`${ADMIN_PATH}/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        signal,
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
        body: JSON.stringify(update),
      }),
    )
    const admin = parseAdmin(response.admin)
    if (admin.id !== id) throw new Error(INVALID_RESPONSE)
    return admin
  },
}
