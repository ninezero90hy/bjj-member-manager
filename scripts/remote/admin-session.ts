import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import {
  CAPACITY_BRANCHES,
  CAPACITY_MEMBERS_PER_BRANCH,
  CAPACITY_HISTORY_RECORDS,
} from '../database/remote-capacity.ts'
import { developmentWorkerUrl, distribution, isRecord, measurementHeader } from './measurements.ts'

const MEASUREMENT_WORKER = 'bjj-member-manager-development-admin-session'
const SESSION_ROUNDS = 20
const BRANCH_ROUNDS = 5
const REQUEST_INTERVAL_MS = 250
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_REPORT_PATH = '.wrangler/remote/admin-session-http.json'
const COOKIE_NAME = '__Host-bjj_admin'
const INVALID_INPUT = '별도 개발 관리자 세션 계측 입력을 확인해주세요.'
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
const VERSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const INPUT_FIELDS = new Set([
  'workerUrl',
  'expectedWorkerName',
  'expectedVersion',
  'origin',
  'credential',
  'adminVersion',
  'branches',
  'deniedBranchIds',
  'outputPath',
])

export type AdminSessionMeasurementInput = {
  workerUrl: URL
  expectedVersion: string
  origin: string
  credential: string
  adminVersion: number
  branches: { id: string; memberId: string }[]
  deniedBranchIds: string[]
  outputPath: string
}

type RequestKind =
  | 'health'
  | 'session'
  | 'snapshot'
  | 'history'
  | 'forbidden-snapshot'
  | 'forbidden-history'
  | 'logout'
  | 'revoked-session'
  | 'revoked-snapshot'

type MeasurementRequest = {
  phase: 'preflight' | 'session' | 'authorized' | 'denied' | 'revoked' | 'cleanup'
  kind: RequestKind
  method: 'GET' | 'POST'
  path: string
  expectedStatus: 200 | 204 | 401 | 403
  branchId?: string
  memberId?: string
}

type MeasurementFailure = {
  phase: MeasurementRequest['phase']
  kind: RequestKind
  method: string
  path: string
  status?: number
  rayId?: string
  reason: 'network' | 'response-status' | 'response-contract' | 'measurement-headers'
}

type SessionObservation = {
  phase: MeasurementRequest['phase']
  kind: RequestKind
  method: string
  path: string
  status: number
  rayId: string
  startedAt: string
  completedAt: string
  roundTripMs: number
  queries: number
  rowsRead: number
  rowsWritten: number
  sqlMs: number
}

type MeasurementDependencies = {
  fetch?: typeof fetch
  pause?: () => Promise<void>
}

function requireInput(valid: boolean): asserts valid {
  if (!valid) throw new Error(INVALID_INPUT)
}

function capacityBranch(id: unknown) {
  const branch = CAPACITY_BRANCHES.find((entry) => entry.id === id)
  requireInput(Boolean(branch))
  if (!branch) throw new Error(INVALID_INPUT)
  return branch
}

/** stdin 입력은 고정 개발 Worker·가상 fixture·보고서 경로만 허용하며 입력 원문을 오류에 넣지 않는다. */
export function parseAdminSessionMeasurementInput(value: unknown): AdminSessionMeasurementInput {
  try {
    requireInput(isRecord(value))
    requireInput(Object.keys(value).every((key) => INPUT_FIELDS.has(key)))
    requireInput(value.expectedWorkerName === MEASUREMENT_WORKER)
    requireInput(typeof value.workerUrl === 'string')
    const workerUrl = developmentWorkerUrl(value.workerUrl)
    requireInput(workerUrl.hostname.split('.')[0] === MEASUREMENT_WORKER)
    requireInput(workerUrl.hostname.split('.').length === 4)
    requireInput(value.origin === workerUrl.origin)
    requireInput(
      typeof value.expectedVersion === 'string' && VERSION_PATTERN.test(value.expectedVersion),
    )
    requireInput(typeof value.credential === 'string' && TOKEN_PATTERN.test(value.credential))
    requireInput(
      typeof value.adminVersion === 'number' &&
        Number.isSafeInteger(value.adminVersion) &&
        value.adminVersion > 0,
    )
    requireInput(
      Array.isArray(value.branches) &&
        value.branches.length > 0 &&
        value.branches.length < CAPACITY_BRANCHES.length,
    )
    const entries: readonly unknown[] = value.branches
    const branches = entries.map((entry) => {
      requireInput(isRecord(entry))
      requireInput(Object.keys(entry).every((key) => key === 'id' || key === 'memberId'))
      const branch = capacityBranch(entry.id)
      requireInput(entry.memberId === `${branch.memberPrefix}-001`)
      return { id: branch.id, memberId: `${branch.memberPrefix}-001` }
    })
    requireInput(new Set(branches.map((branch) => branch.id)).size === branches.length)
    requireInput(
      Array.isArray(value.deniedBranchIds) &&
        value.deniedBranchIds.length > 0 &&
        value.deniedBranchIds.length < CAPACITY_BRANCHES.length,
    )
    const deniedEntries: readonly unknown[] = value.deniedBranchIds
    const deniedBranchIds = deniedEntries.map((id) => capacityBranch(id).id)
    requireInput(new Set(deniedBranchIds).size === deniedBranchIds.length)
    requireInput(!deniedBranchIds.some((id) => branches.some((branch) => branch.id === id)))
    const outputPath = value.outputPath ?? DEFAULT_REPORT_PATH
    requireInput(
      typeof outputPath === 'string' &&
        /^\.wrangler\/remote\/admin-session-[a-z0-9-]+\.json$/.test(outputPath),
    )
    return {
      workerUrl,
      expectedVersion: value.expectedVersion,
      origin: value.origin,
      credential: value.credential,
      adminVersion: value.adminVersion,
      branches,
      deniedBranchIds,
      outputPath,
    }
  } catch {
    throw new Error(INVALID_INPUT)
  }
}

function branchPath(id: string) {
  return `/api/preview/branches/${id}`
}

function logoutRequest(): MeasurementRequest {
  return {
    phase: 'cleanup',
    kind: 'logout',
    method: 'POST',
    path: '/api/admin/auth/logout',
    expectedStatus: 204,
  }
}

/** 고정된 소량 순차 조회와 폐기 검증만 계획하며 로그인·승인·회원 쓰기는 요청하지 않는다. */
export function adminSessionRequestPlan(input: AdminSessionMeasurementInput): MeasurementRequest[] {
  const requests: MeasurementRequest[] = [
    {
      phase: 'preflight',
      kind: 'health',
      method: 'GET',
      path: '/api/runtime/health',
      expectedStatus: 200,
    },
  ]
  for (let round = 0; round < SESSION_ROUNDS; round += 1)
    requests.push({
      phase: 'session',
      kind: 'session',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 200,
    })
  for (const branch of input.branches) {
    for (let round = 0; round < BRANCH_ROUNDS; round += 1) {
      requests.push({
        phase: 'authorized',
        kind: 'snapshot',
        method: 'GET',
        path: branchPath(branch.id),
        expectedStatus: 200,
        branchId: branch.id,
      })
      requests.push({
        phase: 'authorized',
        kind: 'history',
        method: 'GET',
        path: `${branchPath(branch.id)}/members/${branch.memberId}/history`,
        expectedStatus: 200,
        branchId: branch.id,
        memberId: branch.memberId,
      })
    }
  }
  for (const id of input.deniedBranchIds) {
    const branch = capacityBranch(id)
    requests.push({
      phase: 'denied',
      kind: 'forbidden-snapshot',
      method: 'GET',
      path: branchPath(id),
      expectedStatus: 403,
    })
    requests.push({
      phase: 'denied',
      kind: 'forbidden-history',
      method: 'GET',
      path: `${branchPath(id)}/members/${branch.memberPrefix}-001/history`,
      expectedStatus: 403,
    })
  }
  requests.push(logoutRequest())
  requests.push({
    phase: 'revoked',
    kind: 'revoked-session',
    method: 'GET',
    path: '/api/admin/me',
    expectedStatus: 401,
  })
  requests.push({
    phase: 'revoked',
    kind: 'revoked-snapshot',
    method: 'GET',
    path: branchPath(input.branches[0].id),
    expectedStatus: 401,
  })
  return requests
}

function requireContract(valid: boolean): asserts valid {
  if (!valid) throw new Error('계측 응답 계약 불일치')
}

/** 본문은 계약과 CSRF 검증에만 쓰고 보고서로 반환하지 않는다. */
function validateResponseBody(
  request: MeasurementRequest,
  response: Response,
  body: unknown,
  input: AdminSessionMeasurementInput,
): string | undefined {
  if (request.kind === 'logout') {
    requireContract(body === undefined)
    const clearedCookie = response.headers.get('set-cookie') ?? ''
    requireContract(clearedCookie.startsWith(`${COOKIE_NAME}=;`))
    requireContract(/(?:^|;)\s*Max-Age=0(?:;|$)/i.test(clearedCookie))
    return
  }
  requireContract(isRecord(body))
  if (request.kind === 'health') {
    requireContract(
      body.status === 'ok' && body.environment === 'development' && body.synthetic === true,
    )
    requireContract(isRecord(body.database) && body.database.connected === true)
    return
  }
  if (request.kind === 'session') {
    requireContract(
      isRecord(body.admin) &&
        body.admin.role === 'branch_admin' &&
        body.admin.version === input.adminVersion,
    )
    requireContract(typeof body.csrfToken === 'string' && /^[a-f0-9]{64}$/.test(body.csrfToken))
    requireContract(typeof body.expiresAt === 'string' && Date.parse(body.expiresAt) > Date.now())
    requireContract(Array.isArray(body.dojos))
    const dojos: readonly unknown[] = body.dojos
    const ids = dojos.map((dojo) => {
      requireContract(isRecord(dojo) && typeof dojo.id === 'string')
      return dojo.id
    })
    requireContract(ids.length === input.branches.length && new Set(ids).size === ids.length)
    requireContract(input.branches.every((branch) => ids.includes(branch.id)))
    requireContract(input.deniedBranchIds.every((id) => !ids.includes(id)))
    return body.csrfToken
  }
  if (request.kind === 'snapshot') {
    requireContract(body.branchId === request.branchId)
    requireContract(
      Array.isArray(body.members) &&
        body.members.length === CAPACITY_MEMBERS_PER_BRANCH &&
        Array.isArray(body.products),
    )
    requireContract(
      isRecord(body.metadata) &&
        body.metadata.environment === 'development' &&
        body.metadata.dataset === 'synthetic-v1',
    )
    const members: readonly unknown[] = body.members
    requireContract(
      members.every((member) => isRecord(member) && member.branchId === request.branchId),
    )
    return
  }
  if (request.kind === 'history') {
    requireContract(body.branchId === request.branchId && body.memberId === request.memberId)
    requireContract(Array.isArray(body.purchases) && Array.isArray(body.payments))
    requireContract(
      body.purchases.length === CAPACITY_HISTORY_RECORDS &&
        body.payments.length === CAPACITY_HISTORY_RECORDS,
    )
    requireContract(!['pagination', 'page', 'pageSize', 'hasMore'].some((key) => key in body))
    return
  }
  if (request.expectedStatus === 403) {
    requireContract(body.code === 'FORBIDDEN')
    return
  }
  requireContract(body.code === 'SESSION_EXPIRED')
}

/** 실제 세션·D1 권한 코드를 소량 측정하며 응답 본문·Cookie·CSRF는 결과 객체에 포함하지 않는다. */
export async function measureAdminSession(
  input: AdminSessionMeasurementInput,
  dependencies: MeasurementDependencies = {},
) {
  const requestHttp = dependencies.fetch ?? fetch
  const pause = dependencies.pause ?? (() => setTimeout(REQUEST_INTERVAL_MS))
  const validationRun = randomUUID()
  const startedAt = new Date().toISOString()
  const observations: SessionObservation[] = []
  const failures: MeasurementFailure[] = []
  const planned = adminSessionRequestPlan(input)
  let attemptedRequests = 0
  let csrfToken: string | undefined
  let logoutAttempted = false

  async function observe(request: MeasurementRequest): Promise<boolean> {
    if (attemptedRequests > 0) await pause()
    attemptedRequests += 1
    if (request.kind === 'logout') logoutAttempted = true
    const headers = new Headers({
      Accept: 'application/json',
      Origin: input.origin,
      'X-Bjj-Request': '1',
      'X-Bjj-Validation-Run': validationRun,
    })
    if (request.kind !== 'health') headers.set('Cookie', `${COOKIE_NAME}=${input.credential}`)
    if (request.path.startsWith('/api/preview/branches/'))
      headers.set('X-Bjj-Admin-Version', String(input.adminVersion))
    if (request.kind === 'logout' && csrfToken) headers.set('X-CSRF-Token', csrfToken)
    const requestStartedAt = new Date().toISOString()
    const started = performance.now()
    let status: number | undefined
    let rayId: string | undefined
    let reason: MeasurementFailure['reason'] = 'network'
    try {
      const response = await requestHttp(new URL(request.path, input.workerUrl), {
        method: request.method,
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
      status = response.status
      rayId = response.headers.get('cf-ray')?.split('-')[0]
      reason = 'response-contract'
      const body: unknown = response.status === 204 ? undefined : await response.json()
      reason = 'measurement-headers'
      requireContract(typeof rayId === 'string' && /^[a-f0-9]{16,32}$/i.test(rayId))
      const queries = measurementHeader(response, 'Queries')
      const rowsRead = measurementHeader(response, 'Rows-Read')
      const rowsWritten = measurementHeader(response, 'Rows-Written')
      const sqlMs = measurementHeader(response, 'Sql-Ms')
      observations.push({
        phase: request.phase,
        kind: request.kind,
        method: request.method,
        path: request.path,
        status,
        rayId,
        startedAt: requestStartedAt,
        completedAt: new Date().toISOString(),
        roundTripMs: Number((performance.now() - started).toFixed(2)),
        queries,
        rowsRead,
        rowsWritten,
        sqlMs,
      })
      reason = 'response-status'
      requireContract(status === request.expectedStatus)
      reason = 'response-contract'
      requireContract(response.headers.get('cache-control') === 'no-store')
      requireContract(queries > 0)
      requireContract(request.kind === 'logout' ? rowsWritten > 0 : rowsWritten === 0)
      const receivedCsrf = validateResponseBody(request, response, body, input)
      if (receivedCsrf) {
        requireContract(csrfToken === undefined || csrfToken === receivedCsrf)
        csrfToken = receivedCsrf
      }
      return true
    } catch {
      failures.push({
        phase: request.phase,
        kind: request.kind,
        method: request.method,
        path: request.path,
        status,
        rayId,
        reason,
      })
      return false
    }
  }

  for (const request of planned) {
    if (!(await observe(request))) break
  }
  const complete = failures.length === 0 && observations.length === planned.length
  if (!complete && csrfToken && !logoutAttempted) await observe(logoutRequest())

  const groups = [...new Set(observations.map((sample) => `${sample.phase}:${sample.kind}`))]
  const summary = Object.fromEntries(
    groups.map((group) => {
      const samples = observations.filter((sample) => `${sample.phase}:${sample.kind}` === group)
      return [
        group,
        {
          requests: samples.length,
          queries: samples.reduce((total, sample) => total + sample.queries, 0),
          rowsRead: samples.reduce((total, sample) => total + sample.rowsRead, 0),
          rowsWritten: samples.reduce((total, sample) => total + sample.rowsWritten, 0),
          roundTripMs: distribution(samples.map((sample) => sample.roundTripMs)),
        },
      ]
    }),
  )
  return {
    validationRun,
    expectedVersion: input.expectedVersion,
    workerUrl: input.workerUrl.origin,
    startedAt,
    completedAt: new Date().toISOString(),
    status: complete ? 'passed' : 'failed',
    plannedRequests: planned.length,
    attemptedRequests,
    observations,
    failures,
    summary,
    dataset: {
      branches: CAPACITY_BRANCHES.length,
      membersPerBranch: CAPACITY_MEMBERS_PER_BRANCH,
      synthetic: true,
    },
    scope:
      'Server-issued temporary synthetic D1 session reads, authorized branch/history reads, denied branch reads, session logout/revocation. Session was provisioned separately; no Google sign-in or Google token verification measured. No membership, attendance, payment or administrator-management writes measured.',
    cpuMeasurement: 'must-correlate-cloudflare-invocation-logs',
    roundTripMeasurement: 'http-roundtrip-not-worker-cpu',
    d1Measurement:
      'Includes development-only synthetic-fixture guard overhead; session revocation is the only requested write.',
  }
}
