import { randomUUID } from 'node:crypto'
import { setTimeout } from 'node:timers/promises'
import { CAPACITY_BRANCHES, CAPACITY_MEMBERS_PER_BRANCH } from '../database/remote-capacity.ts'
import { developmentWorkerUrl, distribution, isRecord, measurementHeader } from './measurements.ts'

const WORKER_NAME = 'bjj-member-manager-development-google-auth'
const WORKER_ORIGIN = 'https://bjj-member-manager-development-google-auth.gkoreamanr.workers.dev'
const COOKIE_NAME = '__Host-bjj_admin'
const REQUEST_INTERVAL_MS = 250
const REQUEST_TIMEOUT_MS = 15_000
const DEFAULT_REPORT_PATH = '.wrangler/remote/admin-access-http.json'
const INVALID_INPUT = '원격 가상 관리자 접근 검증 입력을 확인해주세요.'
const CREDENTIAL_PATTERN = /^[A-Za-z0-9_-]{43}$/
const VERSION_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const INITIAL_BRANCH = CAPACITY_BRANCHES[0]
const REASSIGNED_BRANCH = CAPACITY_BRANCHES[1]

export const REMOTE_ACCESS_ADMIN_IDS = {
  operator: 'remote-access-operator',
  subject: 'remote-access-subject',
  logout: 'remote-access-logout',
} as const

type Account = { id: string; credential: string; version: number }
type RotationAccount = Account & { previousCredential: string }

export type AdminAccessInput = {
  workerUrl: URL
  expectedVersion: string
  origin: string
  operator: Account
  subject: RotationAccount
  logout: Account
  outputPath: string
}

type AccountKey = keyof typeof REMOTE_ACCESS_ADMIN_IDS
type AccessRequest = {
  phase:
    | 'preflight'
    | 'rotation'
    | 'permission-removal'
    | 'reassignment'
    | 'disable'
    | 'logout'
    | 'cleanup'
  kind: string
  method: 'GET' | 'POST' | 'PATCH'
  path: string
  expectedStatus: number
  account?: AccountKey
  previousCredential?: boolean
  csrf?: 'valid' | 'invalid'
  version?: number
  expectedAccountVersion?: number
  expectedBranchIds?: string[]
  branchId?: string
  errorCode?: string
  update?: { version: number; role: 'branch_admin'; enabled: boolean; dojoIds: string[] }
}

type AccessObservation = {
  phase: AccessRequest['phase']
  kind: string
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

type AccessFailure = {
  phase: AccessRequest['phase']
  kind: string
  method: string
  path: string
  status?: number
  rayId?: string
  reason: 'network' | 'response-status' | 'response-contract' | 'measurement-headers'
}

function requireInput(valid: boolean): asserts valid {
  if (!valid) throw new Error(INVALID_INPUT)
}

function parseAccount(value: unknown, key: AccountKey): Account {
  requireInput(isRecord(value))
  const fields =
    key === 'subject'
      ? ['id', 'credential', 'version', 'previousCredential']
      : ['id', 'credential', 'version']
  requireInput(Object.keys(value).every((field) => fields.includes(field)))
  requireInput(value.id === REMOTE_ACCESS_ADMIN_IDS[key])
  requireInput(typeof value.credential === 'string' && CREDENTIAL_PATTERN.test(value.credential))
  requireInput(
    typeof value.version === 'number' &&
      Number.isSafeInteger(value.version) &&
      value.version > 0 &&
      value.version < Number.MAX_SAFE_INTEGER - 3,
  )
  return {
    id: REMOTE_ACCESS_ADMIN_IDS[key],
    credential: value.credential,
    version: value.version,
  }
}

/** 고정 가상 계정과 개발 Worker만 허용한다. 세션 원문은 stdin 메모리에만 유지한다. */
export function parseAdminAccessInput(value: unknown): AdminAccessInput {
  try {
    requireInput(isRecord(value))
    const fields = [
      'workerUrl',
      'expectedWorkerName',
      'expectedVersion',
      'origin',
      'operator',
      'subject',
      'logout',
      'outputPath',
    ]
    requireInput(Object.keys(value).every((field) => fields.includes(field)))
    requireInput(value.expectedWorkerName === WORKER_NAME)
    requireInput(typeof value.workerUrl === 'string')
    const workerUrl = developmentWorkerUrl(value.workerUrl)
    requireInput(workerUrl.origin === WORKER_ORIGIN)
    requireInput(value.origin === workerUrl.origin)
    requireInput(
      typeof value.expectedVersion === 'string' && VERSION_PATTERN.test(value.expectedVersion),
    )
    const operator = parseAccount(value.operator, 'operator')
    const logout = parseAccount(value.logout, 'logout')
    const subjectAccount = parseAccount(value.subject, 'subject')
    requireInput(
      isRecord(value.subject) &&
        typeof value.subject.previousCredential === 'string' &&
        CREDENTIAL_PATTERN.test(value.subject.previousCredential),
    )
    const subject = { ...subjectAccount, previousCredential: value.subject.previousCredential }
    requireInput(
      new Set([
        operator.credential,
        logout.credential,
        subject.credential,
        subject.previousCredential,
      ]).size === 4,
    )
    const outputPath = value.outputPath ?? DEFAULT_REPORT_PATH
    requireInput(
      typeof outputPath === 'string' &&
        /^\.wrangler\/remote\/admin-access-[a-z0-9-]+\.json$/.test(outputPath),
    )
    return {
      workerUrl,
      expectedVersion: value.expectedVersion,
      origin: value.origin,
      operator,
      subject,
      logout,
      outputPath,
    }
  } catch {
    throw new Error(INVALID_INPUT)
  }
}

function snapshotPath(branchId: string) {
  return `/api/preview/branches/${branchId}`
}

function logoutRequest(
  account: AccountKey,
  phase: AccessRequest['phase'] = 'logout',
): AccessRequest {
  return {
    phase,
    kind: `${account}-logout`,
    method: 'POST',
    path: '/api/admin/auth/logout',
    expectedStatus: 204,
    account,
    csrf: 'valid',
  }
}

/** 준비 단계의 회전 결과와 실제 HTTP 권한 변경·해제·로그아웃을 순차 검증한다. */
export function adminAccessRequestPlan(input: AdminAccessInput): AccessRequest[] {
  const initialVersion = input.subject.version
  const targetPath = `/api/admin/admins/${REMOTE_ACCESS_ADMIN_IDS.subject}`
  const removed = {
    version: initialVersion,
    role: 'branch_admin' as const,
    enabled: true,
    dojoIds: [],
  }
  const reassigned = { ...removed, version: initialVersion + 1, dojoIds: [REASSIGNED_BRANCH.id] }
  const disabled = { ...reassigned, version: initialVersion + 2, enabled: false }
  return [
    {
      phase: 'preflight',
      kind: 'health',
      method: 'GET',
      path: '/api/runtime/health',
      expectedStatus: 200,
    },
    {
      phase: 'preflight',
      kind: 'operator-session',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 200,
      account: 'operator',
      expectedAccountVersion: input.operator.version,
      expectedBranchIds: CAPACITY_BRANCHES.map((branch) => branch.id),
    },
    {
      phase: 'rotation',
      kind: 'previous-session-rejected',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 401,
      account: 'subject',
      previousCredential: true,
      errorCode: 'SESSION_EXPIRED',
    },
    {
      phase: 'rotation',
      kind: 'current-session',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 200,
      account: 'subject',
      expectedAccountVersion: initialVersion,
      expectedBranchIds: [INITIAL_BRANCH.id],
    },
    {
      phase: 'rotation',
      kind: 'current-snapshot',
      method: 'GET',
      path: snapshotPath(INITIAL_BRANCH.id),
      expectedStatus: 200,
      account: 'subject',
      version: initialVersion,
      branchId: INITIAL_BRANCH.id,
    },
    {
      phase: 'preflight',
      kind: 'logout-session',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 200,
      account: 'logout',
      expectedAccountVersion: input.logout.version,
      expectedBranchIds: [INITIAL_BRANCH.id],
    },
    {
      phase: 'permission-removal',
      kind: 'branch-role-write-rejected',
      method: 'PATCH',
      path: targetPath,
      expectedStatus: 403,
      account: 'subject',
      csrf: 'valid',
      update: removed,
      errorCode: 'FORBIDDEN',
    },
    {
      phase: 'permission-removal',
      kind: 'invalid-csrf-write-rejected',
      method: 'PATCH',
      path: targetPath,
      expectedStatus: 403,
      account: 'operator',
      csrf: 'invalid',
      update: removed,
      errorCode: 'INVALID_CSRF',
    },
    {
      phase: 'permission-removal',
      kind: 'remove-permissions',
      method: 'PATCH',
      path: targetPath,
      expectedStatus: 200,
      account: 'operator',
      csrf: 'valid',
      update: removed,
      expectedAccountVersion: initialVersion + 1,
      expectedBranchIds: [],
    },
    {
      phase: 'permission-removal',
      kind: 'removed-session',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 200,
      account: 'subject',
      expectedAccountVersion: initialVersion + 1,
      expectedBranchIds: [],
    },
    {
      phase: 'permission-removal',
      kind: 'removed-snapshot-rejected',
      method: 'GET',
      path: snapshotPath(INITIAL_BRANCH.id),
      expectedStatus: 403,
      account: 'subject',
      version: initialVersion,
      errorCode: 'FORBIDDEN',
    },
    {
      phase: 'reassignment',
      kind: 'assign-new-branch',
      method: 'PATCH',
      path: targetPath,
      expectedStatus: 200,
      account: 'operator',
      csrf: 'valid',
      update: reassigned,
      expectedAccountVersion: initialVersion + 2,
      expectedBranchIds: [REASSIGNED_BRANCH.id],
    },
    {
      phase: 'reassignment',
      kind: 'reassigned-session',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 200,
      account: 'subject',
      expectedAccountVersion: initialVersion + 2,
      expectedBranchIds: [REASSIGNED_BRANCH.id],
    },
    {
      phase: 'reassignment',
      kind: 'stale-permission-version-rejected',
      method: 'GET',
      path: snapshotPath(REASSIGNED_BRANCH.id),
      expectedStatus: 409,
      account: 'subject',
      version: initialVersion,
      errorCode: 'ADMIN_ACCESS_CHANGED',
    },
    {
      phase: 'reassignment',
      kind: 'new-branch-snapshot',
      method: 'GET',
      path: snapshotPath(REASSIGNED_BRANCH.id),
      expectedStatus: 200,
      account: 'subject',
      version: initialVersion + 2,
      branchId: REASSIGNED_BRANCH.id,
    },
    {
      phase: 'reassignment',
      kind: 'old-branch-rejected',
      method: 'GET',
      path: snapshotPath(INITIAL_BRANCH.id),
      expectedStatus: 403,
      account: 'subject',
      version: initialVersion + 2,
      errorCode: 'FORBIDDEN',
    },
    {
      phase: 'disable',
      kind: 'disable-account',
      method: 'PATCH',
      path: targetPath,
      expectedStatus: 200,
      account: 'operator',
      csrf: 'valid',
      update: disabled,
      expectedAccountVersion: initialVersion + 3,
      expectedBranchIds: [REASSIGNED_BRANCH.id],
    },
    {
      phase: 'disable',
      kind: 'disabled-session-rejected',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 401,
      account: 'subject',
      errorCode: 'SESSION_EXPIRED',
    },
    {
      phase: 'disable',
      kind: 'disabled-snapshot-rejected',
      method: 'GET',
      path: snapshotPath(REASSIGNED_BRANCH.id),
      expectedStatus: 401,
      account: 'subject',
      version: initialVersion + 2,
      errorCode: 'SESSION_EXPIRED',
    },
    logoutRequest('logout'),
    {
      phase: 'logout',
      kind: 'logged-out-session-rejected',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 401,
      account: 'logout',
      errorCode: 'SESSION_EXPIRED',
    },
    {
      phase: 'logout',
      kind: 'logged-out-snapshot-rejected',
      method: 'GET',
      path: snapshotPath(INITIAL_BRANCH.id),
      expectedStatus: 401,
      account: 'logout',
      version: input.logout.version,
      errorCode: 'SESSION_EXPIRED',
    },
    logoutRequest('operator'),
    {
      phase: 'logout',
      kind: 'operator-session-rejected',
      method: 'GET',
      path: '/api/admin/me',
      expectedStatus: 401,
      account: 'operator',
      errorCode: 'SESSION_EXPIRED',
    },
  ]
}

function requireContract(valid: boolean): asserts valid {
  if (!valid) throw new Error('원격 관리자 접근 응답 계약 불일치')
}

function validateBranches(value: unknown, expected: string[]) {
  requireContract(Array.isArray(value))
  const entries: readonly unknown[] = value
  const ids = entries.map((entry) => {
    if (typeof entry === 'string') return entry
    requireContract(isRecord(entry) && typeof entry.id === 'string')
    return entry.id
  })
  requireContract(
    ids.length === expected.length &&
      new Set(ids).size === ids.length &&
      expected.every((id) => ids.includes(id)),
  )
}

/** 사용자 정보는 검증 후 버리고 세션에 묶인 CSRF만 호출 메모리에 반환한다. */
function validateBody(
  request: AccessRequest,
  response: Response,
  body: unknown,
  input: AdminAccessInput,
): string | undefined {
  if (request.expectedStatus === 204) {
    requireContract(body === undefined)
    const cleared = response.headers.get('set-cookie') ?? ''
    requireContract(
      cleared.startsWith(`${COOKIE_NAME}=;`) && /(?:^|;)\s*Max-Age=0(?:;|$)/i.test(cleared),
    )
    return
  }
  requireContract(isRecord(body))
  if (request.errorCode) {
    requireContract(body.code === request.errorCode)
    return
  }
  if (request.kind === 'health') {
    requireContract(
      body.status === 'ok' &&
        body.environment === 'development' &&
        body.synthetic === true &&
        isRecord(body.database) &&
        body.database.connected === true,
    )
    return
  }
  if (request.path === '/api/admin/me') {
    requireContract(request.account !== undefined && isRecord(body.admin))
    requireContract(
      body.admin.id === input[request.account].id &&
        body.admin.version === request.expectedAccountVersion,
    )
    requireContract(
      body.admin.role === (request.account === 'operator' ? 'super_admin' : 'branch_admin'),
    )
    validateBranches(body.dojos, request.expectedBranchIds ?? [])
    requireContract(typeof body.csrfToken === 'string' && /^[a-f0-9]{64}$/.test(body.csrfToken))
    requireContract(typeof body.expiresAt === 'string' && Date.parse(body.expiresAt) > Date.now())
    return body.csrfToken
  }
  if (request.method === 'PATCH') {
    requireContract(
      isRecord(body.admin) &&
        body.admin.id === REMOTE_ACCESS_ADMIN_IDS.subject &&
        body.admin.role === 'branch_admin',
    )
    requireContract(
      body.admin.version === request.expectedAccountVersion &&
        body.admin.enabled === request.update?.enabled,
    )
    validateBranches(body.admin.dojoIds, request.expectedBranchIds ?? [])
    return
  }
  requireContract(
    body.branchId === request.branchId &&
      Array.isArray(body.members) &&
      body.members.length === CAPACITY_MEMBERS_PER_BRANCH,
  )
  const members: readonly unknown[] = body.members
  requireContract(
    members.every((member) => isRecord(member) && member.branchId === request.branchId),
  )
  requireContract(
    isRecord(body.metadata) &&
      body.metadata.environment === 'development' &&
      body.metadata.dataset === 'synthetic-v1',
  )
}

/** 가상 계정에만 HTTP 쓰기를 수행하고 상태·Ray·D1 메타데이터만 증거로 반환한다. */
export async function verifyAdminAccess(
  input: AdminAccessInput,
  dependencies: { fetch?: typeof fetch; pause?: () => Promise<void> } = {},
) {
  const requestHttp = dependencies.fetch ?? fetch
  const pause = dependencies.pause ?? (() => setTimeout(REQUEST_INTERVAL_MS))
  const validationRun = randomUUID()
  const startedAt = new Date().toISOString()
  const observations: AccessObservation[] = []
  const failures: AccessFailure[] = []
  const csrfTokens = new Map<AccountKey, string>()
  const loggedOut = new Set<AccountKey>()
  const plan = adminAccessRequestPlan(input)
  let attemptedRequests = 0

  async function observe(request: AccessRequest): Promise<boolean> {
    if (attemptedRequests > 0) await pause()
    attemptedRequests += 1
    const headers = new Headers({
      Accept: 'application/json',
      Origin: input.origin,
      'X-Bjj-Request': '1',
      'X-Bjj-Validation-Run': validationRun,
    })
    if (request.account) {
      const credential = request.previousCredential
        ? input.subject.previousCredential
        : input[request.account].credential
      headers.set('Cookie', `${COOKIE_NAME}=${credential}`)
      if (request.csrf === 'valid')
        headers.set('X-CSRF-Token', csrfTokens.get(request.account) ?? '')
      if (request.csrf === 'invalid') headers.set('X-CSRF-Token', '0'.repeat(64))
    }
    if (request.version !== undefined) headers.set('X-Bjj-Admin-Version', String(request.version))
    if (request.update) headers.set('Content-Type', 'application/json')
    const requestStartedAt = new Date().toISOString()
    const started = performance.now()
    let status: number | undefined
    let rayId: string | undefined
    let reason: AccessFailure['reason'] = 'network'
    try {
      const response = await requestHttp(new URL(request.path, input.workerUrl), {
        method: request.method,
        headers,
        body: request.update ? JSON.stringify(request.update) : undefined,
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
      requireContract(response.headers.get('cache-control') === 'no-store' && queries > 0)
      if (request.method === 'GET' || request.errorCode) requireContract(rowsWritten === 0)
      if (request.method === 'PATCH' && !request.errorCode) requireContract(rowsWritten > 0)
      if (request.expectedStatus === 204 && request.phase !== 'cleanup')
        requireContract(rowsWritten > 0)
      const csrf = validateBody(request, response, body, input)
      if (csrf && request.account) {
        requireContract(
          !csrfTokens.has(request.account) || csrfTokens.get(request.account) === csrf,
        )
        csrfTokens.set(request.account, csrf)
      }
      if (request.expectedStatus === 204 && request.account) loggedOut.add(request.account)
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

  for (const request of plan) {
    if (!(await observe(request))) break
  }
  const complete = failures.length === 0 && observations.length === plan.length
  if (!complete) {
    for (const account of ['subject', 'logout', 'operator'] as const) {
      if (csrfTokens.has(account) && !loggedOut.has(account))
        await observe(logoutRequest(account, 'cleanup'))
    }
  }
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
    plannedRequests: plan.length,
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
      'HTTP evidence for separately server-provisioned temporary synthetic accounts: previous rotated session rejection, current session acceptance, CSRF/role write rejection, permission removal/reassignment, stale permission version rejection, account disablement, logout/revocation. Session issuance and rotation preparation are not HTTP Google login evidence. No membership, attendance or payment writes requested.',
    preparation:
      'Temporary synthetic accounts and rotated credentials were provisioned separately using the actual server session store. Preparation metadata must be recorded independently. Controller must revoke all temporary sessions and disable the temporary accounts after the run, preserving audit records.',
    cpuMeasurement: 'must-correlate-cloudflare-invocation-logs',
    roundTripMeasurement: 'http-roundtrip-not-worker-cpu',
    d1Measurement:
      'Includes development-only synthetic-fixture guard overhead and actual administrator permission/session writes.',
  }
}
