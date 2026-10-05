import { describe, expect, it, vi } from 'vitest'
import {
  adminSessionRequestPlan,
  measureAdminSession,
  parseAdminSessionMeasurementInput,
} from './admin-session.ts'
import { summarizeCpuEvidence } from './cpu-evidence.ts'

const WORKER_URL = 'https://bjj-member-manager-development-admin-session.synthetic.workers.dev'
const SESSION_CREDENTIAL = 'c'.repeat(43)
const CSRF_TOKEN = 'a'.repeat(64)
const PRIVATE_RESPONSE_MARKER = 'PRIVATE_RESPONSE_MUST_NOT_BE_RECORDED'
const VERSION = '11111111-2222-3333-4444-555555555555'
const INPUT = {
  workerUrl: WORKER_URL,
  expectedWorkerName: 'bjj-member-manager-development-admin-session',
  expectedVersion: VERSION,
  origin: WORKER_URL,
  credential: SESSION_CREDENTIAL,
  adminVersion: 1,
  branches: [
    { id: 'rouge-suwon', memberId: 'capacity-suwon-001' },
    { id: 'rouge-gwangju', memberId: 'capacity-gwangju-001' },
  ],
  deniedBranchIds: ['10thplanet-seongnam', 'capacity-fourth'],
}

type MockOptions = {
  nonSyntheticHealth?: boolean
  failPath?: string
  invalidMeasurement?: boolean
  unexpectedPermission?: boolean
}

/** 실제 네트워크 없이 예상 HTTP 계약과 비밀 제거·실패 처리·CPU 대조 호환성을 검증한다. */
function mockMeasurementFetch(options: MockOptions = {}) {
  let revoked = false
  let requests = 0
  return vi.fn<typeof fetch>(async (target, init) => {
    requests += 1
    const path = new URL(String(target)).pathname
    const headers = new Headers(init?.headers)
    expect(init?.redirect).toBe('error')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    expect(headers.get('origin')).toBe(WORKER_URL)
    expect(headers.get('X-Bjj-Request')).toBe('1')
    const isHealth = path === '/api/runtime/health'
    expect(headers.get('cookie')).toBe(isHealth ? null : `__Host-bjj_admin=${SESSION_CREDENTIAL}`)
    const responseHeaders = new Headers({
      'CF-Ray': `${requests.toString(16).padStart(16, '0')}-ICN`,
      'Cache-Control': 'no-store',
      'X-Bjj-D1-Queries': '2',
      'X-Bjj-D1-Rows-Read': '5',
      'X-Bjj-D1-Rows-Written': '0',
      'X-Bjj-D1-Sql-Ms': '0.125',
    })
    if (options.invalidMeasurement) responseHeaders.delete('X-Bjj-D1-Queries')
    const reply = (body: unknown, status = 200) =>
      Response.json(body, { status, headers: responseHeaders })
    if (options.failPath === path)
      throw new Error(`${PRIVATE_RESPONSE_MARKER} ${SESSION_CREDENTIAL}`)
    if (isHealth)
      return reply({
        status: 'ok',
        environment: 'development',
        synthetic: !options.nonSyntheticHealth,
        database: { connected: true },
        secret: PRIVATE_RESPONSE_MARKER,
      })
    if (path === '/api/admin/auth/logout') {
      expect(headers.get('X-CSRF-Token')).toBe(CSRF_TOKEN)
      expect(init?.method).toBe('POST')
      responseHeaders.set('X-Bjj-D1-Rows-Written', '1')
      responseHeaders.set(
        'Set-Cookie',
        '__Host-bjj_admin=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0',
      )
      revoked = true
      return new Response(null, { status: 204, headers: responseHeaders })
    }
    if (revoked) return reply({ code: 'SESSION_EXPIRED', message: PRIVATE_RESPONSE_MARKER }, 401)
    if (path === '/api/admin/me')
      return reply({
        admin: {
          id: PRIVATE_RESPONSE_MARKER,
          name: PRIVATE_RESPONSE_MARKER,
          email: PRIVATE_RESPONSE_MARKER,
          role: 'branch_admin',
          version: 1,
        },
        dojos: INPUT.branches.map((branch) => ({ id: branch.id, name: PRIVATE_RESPONSE_MARKER })),
        csrfToken: CSRF_TOKEN,
        expiresAt: new Date(Date.now() + 60 * 60 * 1_000).toISOString(),
      })
    expect(headers.get('X-Bjj-Admin-Version')).toBe('1')
    const branchId = path.split('/')[4]
    if (INPUT.deniedBranchIds.includes(branchId))
      return reply(
        { code: 'FORBIDDEN', message: PRIVATE_RESPONSE_MARKER },
        options.unexpectedPermission ? 200 : 403,
      )
    if (path.endsWith('/history'))
      return reply({
        branchId,
        memberId: path.split('/')[6],
        purchases: Array.from({ length: 20 }, () => ({ private: PRIVATE_RESPONSE_MARKER })),
        payments: Array.from({ length: 20 }, () => ({ private: PRIVATE_RESPONSE_MARKER })),
        pagination: { page: 1, pageSize: 20, hasMore: true },
      })
    return reply({
      branchId,
      members: Array.from({ length: 100 }, () => ({
        branchId,
        name: PRIVATE_RESPONSE_MARKER,
        phone: PRIVATE_RESPONSE_MARKER,
      })),
      products: [{ private: PRIVATE_RESPONSE_MARKER }],
      metadata: { environment: 'development', dataset: 'synthetic-v1' },
    })
  })
}

describe('원격 관리자 세션 계측 입력', () => {
  it('별도 개발 Worker와 고정 가상 지점·회원만 허용한다', () => {
    const input = parseAdminSessionMeasurementInput(INPUT)
    expect(input.workerUrl.origin).toBe(WORKER_URL)
    expect(input.outputPath).toBe('.wrangler/remote/admin-session-http.json')
    expect(adminSessionRequestPlan(input)).toHaveLength(48)
  })

  const invalidInputs: { label: string; input: unknown }[] = [
    {
      label: '운영 도메인',
      input: { ...INPUT, workerUrl: 'https://example.com', origin: 'https://example.com' },
    },
    {
      label: '다른 개발 Worker',
      input: {
        ...INPUT,
        workerUrl: 'https://bjj-member-manager-development-remote.synthetic.workers.dev',
      },
    },
    { label: '확인한 Worker 이름 불일치', input: { ...INPUT, expectedWorkerName: 'production' } },
    {
      label: '사용자 정보 URL',
      input: {
        ...INPUT,
        workerUrl: `https://${SESSION_CREDENTIAL}@bjj-member-manager-development-admin-session.synthetic.workers.dev`,
      },
    },
    { label: '다른 출처', input: { ...INPUT, origin: 'https://other.example' } },
    { label: '잘못된 쿠키', input: { ...INPUT, credential: `${SESSION_CREDENTIAL};evil=1` } },
    {
      label: '원본 미상 회원',
      input: { ...INPUT, branches: [{ id: 'rouge-suwon', memberId: 'real-member' }] },
    },
    { label: '허용·거절 지점 중복', input: { ...INPUT, deniedBranchIds: ['rouge-suwon'] } },
    { label: '중복 지점', input: { ...INPUT, branches: [INPUT.branches[0], INPUT.branches[0]] } },
    { label: '잘못된 버전', input: { ...INPUT, adminVersion: 1.5 } },
    { label: '배포 버전 누락', input: { ...INPUT, expectedVersion: '' } },
    { label: '임의 파일 덮어쓰기', input: { ...INPUT, outputPath: '.env' } },
    {
      label: '상위 경로 파일',
      input: { ...INPUT, outputPath: '.wrangler/remote/../admin-session-data.json' },
    },
    { label: '알 수 없는 필드', input: { ...INPUT, password: SESSION_CREDENTIAL } },
  ]
  it.each(invalidInputs)('$label 입력은 비밀을 노출하지 않고 거절한다', ({ input }) => {
    expect(() => parseAdminSessionMeasurementInput(input)).toThrow(
      '별도 개발 관리자 세션 계측 입력을 확인해주세요.',
    )
    try {
      parseAdminSessionMeasurementInput(input)
    } catch (error) {
      expect(String(error)).not.toContain(SESSION_CREDENTIAL)
    }
  })
})

describe('관리자 세션 HTTP·D1 관측 보고서', () => {
  it('48개 요청을 순차 실행하고 응답 원문·쿠키·CSRF 없이 CPU 대조 가능한 보고서를 만든다', async () => {
    const fetchMock = mockMeasurementFetch()
    const pause = vi.fn(async () => undefined)
    const report = await measureAdminSession(parseAdminSessionMeasurementInput(INPUT), {
      fetch: fetchMock,
      pause,
    })
    expect(report.status).toBe('passed')
    expect(report.attemptedRequests).toBe(48)
    expect(report.observations).toHaveLength(48)
    expect(report.failures).toEqual([])
    expect(fetchMock).toHaveBeenCalledTimes(48)
    expect(pause).toHaveBeenCalledTimes(47)
    expect(report.observations.filter((sample) => sample.status === 403)).toHaveLength(4)
    expect(report.observations.filter((sample) => sample.status === 401)).toHaveLength(2)
    expect(report.observations.reduce((total, sample) => total + sample.rowsWritten, 0)).toBe(1)
    const encoded = JSON.stringify(report)
    for (const sensitive of [
      SESSION_CREDENTIAL,
      CSRF_TOKEN,
      PRIVATE_RESPONSE_MARKER,
      '__Host-bjj_admin',
      'Cookie',
    ])
      expect(encoded).not.toContain(sensitive)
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
    expect(cpu.matched).toBe(48)
    expect(report.scope).toContain('no Google sign-in')
    expect(report.roundTripMeasurement).toBe('http-roundtrip-not-worker-cpu')
  })

  it('가상 DB 확인이 실패하면 세션 쿠키를 보내기 전에 중단한다', async () => {
    const fetchMock = mockMeasurementFetch({ nonSyntheticHealth: true })
    const report = await measureAdminSession(parseAdminSessionMeasurementInput(INPUT), {
      fetch: fetchMock,
      pause: async () => undefined,
    })
    expect(report.status).toBe('failed')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(report.failures[0]?.reason).toBe('response-contract')
  })

  it('D1 헤더 누락을 0으로 기록하지 않는다', async () => {
    const report = await measureAdminSession(parseAdminSessionMeasurementInput(INPUT), {
      fetch: mockMeasurementFetch({ invalidMeasurement: true }),
      pause: async () => undefined,
    })
    expect(report.status).toBe('failed')
    expect(report.observations).toEqual([])
    expect(report.failures[0]?.reason).toBe('measurement-headers')
  })

  it('거절 지점이 성공 응답을 내면 검증에 실패하고 발급된 세션의 로그아웃을 시도한다', async () => {
    const report = await measureAdminSession(parseAdminSessionMeasurementInput(INPUT), {
      fetch: mockMeasurementFetch({ unexpectedPermission: true }),
      pause: async () => undefined,
    })
    expect(report.status).toBe('failed')
    expect(report.failures[0]?.reason).toBe('response-status')
    expect(report.observations.at(-1)?.kind).toBe('logout')
    expect(report.observations.at(-1)?.status).toBe(204)
  })

  it('네트워크 오류에 포함된 내부 메시지와 쿠키 원문을 보고서에 남기지 않는다', async () => {
    const report = await measureAdminSession(parseAdminSessionMeasurementInput(INPUT), {
      fetch: mockMeasurementFetch({ failPath: '/api/admin/me' }),
      pause: async () => undefined,
    })
    expect(report.status).toBe('failed')
    expect(report.failures[0]?.reason).toBe('network')
    expect(JSON.stringify(report)).not.toContain(SESSION_CREDENTIAL)
    expect(JSON.stringify(report)).not.toContain(PRIVATE_RESPONSE_MARKER)
  })
})
