import { describe, expect, it, vi } from 'vitest'
import { CAPACITY_BRANCHES } from '../database/remote-capacity.ts'
import { summarizeCpuEvidence } from './cpu-evidence.ts'
import {
  adminAccessRequestPlan,
  parseAdminAccessInput,
  REMOTE_ACCESS_ADMIN_IDS,
  verifyAdminAccess,
} from './admin-access.ts'

const WORKER_URL = 'https://bjj-member-manager-development-google-auth.gkoreamanr.workers.dev'
const VERSION = '11111111-2222-3333-4444-555555555555'
const PRIVATE_MARKER = 'PRIVATE_RESPONSE_MUST_NOT_BE_RECORDED'
const INPUT = {
  workerUrl: WORKER_URL,
  expectedWorkerName: 'bjj-member-manager-development-google-auth',
  expectedVersion: VERSION,
  origin: WORKER_URL,
  operator: { id: REMOTE_ACCESS_ADMIN_IDS.operator, credential: 'a'.repeat(43), version: 1 },
  subject: {
    id: REMOTE_ACCESS_ADMIN_IDS.subject,
    credential: 'b'.repeat(43),
    previousCredential: 'c'.repeat(43),
    version: 1,
  },
  logout: { id: REMOTE_ACCESS_ADMIN_IDS.logout, credential: 'd'.repeat(43), version: 1 },
}
const CSRF = { operator: 'a'.repeat(64), subject: 'b'.repeat(64), logout: 'd'.repeat(64) }

type MockOptions = {
  nonSynthetic?: boolean
  wrongOperator?: boolean
  acceptPrevious?: boolean
  retainRemovedBranch?: boolean
  acceptStaleVersion?: boolean
  acceptDisabled?: boolean
  missingMeasurement?: boolean
  networkFailure?: string
  unauthorizedWrite?: boolean
}

/** HTTP 원격 계약의 상태 모델로 권한 변경·폐기·실패 중단을 검사한다. 실제 원격 검증은 별도다. */
function mockAccessFetch(options: MockOptions = {}) {
  let requests = 0
  let version = INPUT.subject.version
  let assigned: string[] = [CAPACITY_BRANCHES[0].id]
  let disabled = false
  const revoked = new Set<string>()
  return vi.fn<typeof fetch>(async (target, init) => {
    requests += 1
    const path = new URL(String(target)).pathname
    const headers = new Headers(init?.headers)
    expect(init?.redirect).toBe('error')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(headers.get('origin')).toBe(WORKER_URL)
    expect(headers.get('X-Bjj-Request')).toBe('1')
    expect(headers.get('X-Bjj-Validation-Run')).toMatch(/^[0-9a-f-]{36}$/)
    const responseHeaders = new Headers({
      'CF-Ray': `${requests.toString(16).padStart(16, '0')}-ICN`,
      'Cache-Control': 'no-store',
      'X-Bjj-D1-Queries': '2',
      'X-Bjj-D1-Rows-Read': '5',
      'X-Bjj-D1-Rows-Written': '0',
      'X-Bjj-D1-Sql-Ms': '0.125',
    })
    if (options.missingMeasurement) responseHeaders.delete('X-Bjj-D1-Rows-Read')
    const reply = (body: unknown, status = 200) =>
      Response.json(body, { status, headers: responseHeaders })
    if (options.networkFailure === path)
      throw new Error(`${PRIVATE_MARKER} ${INPUT.operator.credential}`)
    if (path === '/api/runtime/health') {
      expect(headers.get('cookie')).toBeNull()
      return reply({
        status: 'ok',
        environment: 'development',
        synthetic: !options.nonSynthetic,
        database: { connected: true },
        private: PRIVATE_MARKER,
      })
    }
    const credential = headers.get('cookie')?.replace('__Host-bjj_admin=', '')
    const accountKey = Object.keys(REMOTE_ACCESS_ADMIN_IDS).find((key) => {
      if (key === 'operator') return credential === INPUT.operator.credential
      if (key === 'subject')
        return (
          credential === INPUT.subject.credential || credential === INPUT.subject.previousCredential
        )
      return credential === INPUT.logout.credential
    })
    if (accountKey !== 'operator' && accountKey !== 'subject' && accountKey !== 'logout')
      return reply({ code: 'AUTH_REQUIRED' }, 401)
    if (path === '/api/admin/auth/logout') {
      expect(init?.method).toBe('POST')
      expect(headers.get('X-CSRF-Token')).toBe(CSRF[accountKey])
      if (!revoked.has(accountKey) && !(accountKey === 'subject' && disabled))
        responseHeaders.set('X-Bjj-D1-Rows-Written', '1')
      revoked.add(accountKey)
      responseHeaders.set(
        'Set-Cookie',
        '__Host-bjj_admin=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0',
      )
      return new Response(null, { status: 204, headers: responseHeaders })
    }
    if (credential === INPUT.subject.previousCredential && !options.acceptPrevious)
      return reply({ code: 'SESSION_EXPIRED', private: PRIVATE_MARKER }, 401)
    if (
      revoked.has(accountKey) ||
      (accountKey === 'subject' && disabled && !options.acceptDisabled)
    )
      return reply({ code: 'SESSION_EXPIRED', private: PRIVATE_MARKER }, 401)
    if (path === '/api/admin/me') {
      const dojoIds =
        accountKey === 'operator' ? CAPACITY_BRANCHES.map((branch) => branch.id) : assigned
      const accountVersion = accountKey === 'subject' ? version : 1
      return reply({
        admin: {
          id:
            options.wrongOperator && accountKey === 'operator'
              ? 'real-admin'
              : REMOTE_ACCESS_ADMIN_IDS[accountKey],
          role: accountKey === 'operator' ? 'super_admin' : 'branch_admin',
          version: accountVersion,
          email: PRIVATE_MARKER,
          name: PRIVATE_MARKER,
        },
        csrfToken: CSRF[accountKey],
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        dojos: dojoIds.map((id) => ({ id, name: PRIVATE_MARKER })),
      })
    }
    if (path.startsWith('/api/admin/admins/')) {
      expect(path).toBe(`/api/admin/admins/${REMOTE_ACCESS_ADMIN_IDS.subject}`)
      expect(init?.method).toBe('PATCH')
      if (accountKey !== 'operator') {
        if (options.unauthorizedWrite) responseHeaders.set('X-Bjj-D1-Rows-Written', '1')
        return reply({ code: 'FORBIDDEN' }, 403)
      }
      if (headers.get('X-CSRF-Token') !== CSRF.operator) return reply({ code: 'INVALID_CSRF' }, 403)
      const change: unknown = JSON.parse(String(init?.body))
      expect(change).toBeTypeOf('object')
      if (
        change === null ||
        typeof change !== 'object' ||
        !('version' in change) ||
        !('dojoIds' in change) ||
        !('enabled' in change)
      )
        throw new Error('invalid mock request')
      expect(change.version).toBe(version)
      if (!Array.isArray(change.dojoIds) || !change.dojoIds.every((id) => typeof id === 'string'))
        throw new Error('invalid mock assignments')
      if (!(options.retainRemovedBranch && change.dojoIds.length === 0)) assigned = change.dojoIds
      disabled = change.enabled === false
      version += 1
      responseHeaders.set('X-Bjj-D1-Rows-Written', '4')
      return reply({
        admin: {
          id: REMOTE_ACCESS_ADMIN_IDS.subject,
          role: 'branch_admin',
          version,
          dojoIds: change.dojoIds,
          enabled: !disabled,
          private: PRIVATE_MARKER,
        },
      })
    }
    const branchId = path.split('/')[4]
    if (!assigned.includes(branchId))
      return reply({ code: 'FORBIDDEN', private: PRIVATE_MARKER }, 403)
    if (Number(headers.get('X-Bjj-Admin-Version')) !== version && !options.acceptStaleVersion)
      return reply({ code: 'ADMIN_ACCESS_CHANGED', private: PRIVATE_MARKER }, 409)
    return reply({
      branchId,
      members: Array.from({ length: 100 }, () => ({
        branchId,
        name: PRIVATE_MARKER,
        phone: PRIVATE_MARKER,
      })),
      products: [],
      metadata: { environment: 'development', dataset: 'synthetic-v1' },
    })
  })
}

describe('원격 가상 관리자 접근 입력', () => {
  it('고정 계정 3개와 개발 Worker만 허용하고 기존 계측 진입점과 분리한다', () => {
    const input = parseAdminAccessInput(INPUT)
    expect(input.outputPath).toBe('.wrangler/remote/admin-access-http.json')
    const plan = adminAccessRequestPlan(input)
    expect(plan).toHaveLength(24)
    expect(
      plan
        .filter((request) => request.method === 'PATCH')
        .every((request) => request.path.endsWith(`/${REMOTE_ACCESS_ADMIN_IDS.subject}`)),
    ).toBe(true)
    expect(plan.some((request) => request.path === '/api/admin/auth/google')).toBe(false)
  })

  const invalid: { label: string; input: unknown }[] = [
    { label: '운영 도메인', input: { ...INPUT, workerUrl: 'https://example.com' } },
    {
      label: '다른 개발 Worker',
      input: {
        ...INPUT,
        workerUrl: 'https://bjj-member-manager-development-remote.synthetic.workers.dev',
      },
    },
    {
      label: '같은 Worker 이름을 사용하는 다른 Cloudflare 계정',
      input: {
        ...INPUT,
        workerUrl: 'https://bjj-member-manager-development-google-auth.other-account.workers.dev',
        origin: 'https://bjj-member-manager-development-google-auth.other-account.workers.dev',
      },
    },
    { label: '하위 경로', input: { ...INPUT, workerUrl: `${WORKER_URL}/login` } },
    {
      label: '원문 URL 자격 증명',
      input: {
        ...INPUT,
        workerUrl: `https://${INPUT.operator.credential}@bjj-member-manager-development-google-auth.synthetic.workers.dev`,
      },
    },
    { label: '다른 출처', input: { ...INPUT, origin: 'https://other.example' } },
    { label: 'Worker 이름', input: { ...INPUT, expectedWorkerName: 'production' } },
    { label: '배포 버전', input: { ...INPUT, expectedVersion: 'not-version' } },
    {
      label: '실제 관리자 ID',
      input: { ...INPUT, operator: { ...INPUT.operator, id: 'real-admin' } },
    },
    {
      label: '실제 변경 대상 ID',
      input: { ...INPUT, subject: { ...INPUT.subject, id: 'real-admin' } },
    },
    {
      label: '중복 credential',
      input: { ...INPUT, logout: { ...INPUT.logout, credential: INPUT.subject.credential } },
    },
    {
      label: '잘못된 credential',
      input: {
        ...INPUT,
        operator: { ...INPUT.operator, credential: `${INPUT.operator.credential};evil=1` },
      },
    },
    {
      label: '회전 전 credential 누락',
      input: { ...INPUT, subject: { ...INPUT.subject, previousCredential: undefined } },
    },
    {
      label: '회전 전 credential 중복',
      input: {
        ...INPUT,
        subject: { ...INPUT.subject, previousCredential: INPUT.subject.credential },
      },
    },
    { label: '버전 소수', input: { ...INPUT, subject: { ...INPUT.subject, version: 1.5 } } },
    {
      label: '버전 overflow',
      input: { ...INPUT, subject: { ...INPUT.subject, version: Number.MAX_SAFE_INTEGER } },
    },
    { label: '임의 출력 파일', input: { ...INPUT, outputPath: '.env' } },
    {
      label: '상위 출력 경로',
      input: { ...INPUT, outputPath: '.wrangler/remote/../admin-access-sensitive.json' },
    },
    { label: '추가 입력 필드', input: { ...INPUT, email: PRIVATE_MARKER } },
    {
      label: '추가 계정 필드',
      input: { ...INPUT, operator: { ...INPUT.operator, email: PRIVATE_MARKER } },
    },
  ]
  it.each(invalid)('$label 입력은 원문을 오류에 넣지 않는다', ({ input }) => {
    expect(() => parseAdminAccessInput(input)).toThrow(
      '원격 가상 관리자 접근 검증 입력을 확인해주세요.',
    )
  })
})

describe('관리자 접근 HTTP 증거', () => {
  it('같은 현재 credential로 권한 변경을 확인하고 로그아웃·비활성화 즉시 거절을 증명한다', async () => {
    const requestHttp = mockAccessFetch()
    const pause = vi.fn(async () => undefined)
    const report = await verifyAdminAccess(parseAdminAccessInput(INPUT), {
      fetch: requestHttp,
      pause,
    })
    expect(report.status).toBe('passed')
    expect(report.plannedRequests).toBe(24)
    expect(report.attemptedRequests).toBe(24)
    expect(report.failures).toEqual([])
    expect(pause).toHaveBeenCalledTimes(23)
    expect(
      report.observations.find((sample) => sample.kind === 'stale-permission-version-rejected')
        ?.status,
    ).toBe(409)
    expect(
      report.observations
        .filter((sample) => sample.phase === 'disable' && sample.method === 'GET')
        .map((sample) => sample.status),
    ).toEqual([401, 401])
    expect(
      report.observations.filter((sample) => sample.method === 'PATCH' && sample.status === 200),
    ).toHaveLength(3)
    const encoded = JSON.stringify(report)
    for (const secret of [
      PRIVATE_MARKER,
      INPUT.operator.credential,
      INPUT.subject.credential,
      INPUT.subject.previousCredential,
      INPUT.logout.credential,
      CSRF.operator,
      CSRF.subject,
      CSRF.logout,
      '__Host-bjj_admin',
      'Cookie',
    ])
      expect(encoded).not.toContain(secret)
    const cpu = summarizeCpuEvidence(
      report,
      report.observations.map((sample) => ({
        rayId: sample.rayId,
        method: sample.method,
        path: sample.path,
        status: sample.status,
        cpuMs: 2,
        outcome: 'ok',
        version: VERSION,
      })),
    )
    expect(cpu.matched).toBe(24)
    expect(report.scope).toContain('not HTTP Google login evidence')
    expect(report.preparation).toContain('preserving audit records')
  })

  it.each([
    {
      label: '가상 표식 누락',
      options: { nonSynthetic: true },
      reason: 'response-contract',
      firstKind: 'health',
    },
    {
      label: '실제 관리자 세션 입력',
      options: { wrongOperator: true },
      reason: 'response-contract',
      firstKind: 'operator-session',
    },
    {
      label: '회전 전 세션 허용',
      options: { acceptPrevious: true },
      reason: 'response-status',
      firstKind: 'previous-session-rejected',
    },
    {
      label: '권한 제거가 적용되지 않음',
      options: { retainRemovedBranch: true },
      reason: 'response-contract',
      firstKind: 'removed-session',
    },
    {
      label: '오래된 권한 버전 허용',
      options: { acceptStaleVersion: true },
      reason: 'response-status',
      firstKind: 'stale-permission-version-rejected',
    },
    {
      label: '비활성 관리자 허용',
      options: { acceptDisabled: true },
      reason: 'response-status',
      firstKind: 'disabled-session-rejected',
    },
    {
      label: '거절된 요청에서 저장 발생',
      options: { unauthorizedWrite: true },
      reason: 'response-contract',
      firstKind: 'branch-role-write-rejected',
    },
  ])(
    '$label 상황을 실패로 기록하고 추가 권한 변경을 중단한다',
    async ({ options, reason, firstKind }) => {
      const report = await verifyAdminAccess(parseAdminAccessInput(INPUT), {
        fetch: mockAccessFetch(options),
        pause: async () => undefined,
      })
      expect(report.status).toBe('failed')
      expect(report.failures[0]).toMatchObject({ reason, kind: firstKind })
      const failureIndex = report.observations.findIndex((sample) => sample.kind === firstKind)
      expect(
        report.observations.slice(failureIndex + 1).every((sample) => sample.phase === 'cleanup'),
      ).toBe(true)
    },
  )

  it('가상 표식이나 계측 헤더가 없으면 쿠키 전송·쓰기 전에 중단한다', async () => {
    const requestHttp = mockAccessFetch({ missingMeasurement: true })
    const report = await verifyAdminAccess(parseAdminAccessInput(INPUT), {
      fetch: requestHttp,
      pause: async () => undefined,
    })
    expect(report.status).toBe('failed')
    expect(requestHttp).toHaveBeenCalledTimes(1)
    expect(report.observations).toEqual([])
    expect(report.failures[0]?.reason).toBe('measurement-headers')
  })

  it('네트워크 예외에 포함된 응답·세션 원문을 보고서로 전달하지 않는다', async () => {
    const report = await verifyAdminAccess(parseAdminAccessInput(INPUT), {
      fetch: mockAccessFetch({ networkFailure: '/api/admin/me' }),
      pause: async () => undefined,
    })
    expect(report.status).toBe('failed')
    expect(report.failures[0]?.reason).toBe('network')
    expect(JSON.stringify(report)).not.toContain(PRIVATE_MARKER)
    expect(JSON.stringify(report)).not.toContain(INPUT.operator.credential)
  })
})
