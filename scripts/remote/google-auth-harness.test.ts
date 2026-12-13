import { readFile } from 'node:fs/promises'
import ts from 'typescript'
import { googleAuthHarnessHtml } from '../prepare-google-auth-harness.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessionCsrf } from '../../workers/auth/access.ts'
import {
  GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
  parseHarnessObservation,
  parseHarnessJwksHeader,
  parseHarnessPreflight,
  parseHarnessSession,
  startGoogleAuthHarness,
} from './google-auth-harness.ts'

const CLIENT_ID = '100000000000-syntheticvalidation.apps.googleusercontent.com'
const SYNTHETIC_CSRF = 'a'.repeat(64)
const CACHE_INSTANCE_ID = '01234567-89ab-4cde-8fab-0123456789ab'
const KEY_RESOLUTION_TIME = Date.parse('2026-10-06T00:00:00.000Z')
const PUBLIC_JWKS_HEADER = JSON.stringify([
  1,
  CACHE_INSTANCE_ID,
  'initial',
  0,
  1,
  0,
  0,
  0,
  1,
  null,
  KEY_RESOLUTION_TIME,
  1,
  0,
])
const HEALTH = {
  status: 'ok',
  environment: 'development',
  synthetic: true,
  database: { connected: true },
}
const CONFIGURATION = {
  enabled: true,
  configured: true,
  previewEnabled: false,
  clientId: CLIENT_ID,
}
const SYNTHETIC_SESSION = {
  admin: {
    role: 'super_admin',
    id: 'synthetic-private-admin',
    email: 'synthetic-account@example.invalid',
    name: '가상 관리자 정보',
  },
  dojos: [{ id: 'synthetic-dojo' }],
  csrfToken: SYNTHETIC_CSRF,
  expiresAt: '2026-10-07T00:00:00.000Z',
}

function observation(overrides: Record<string, unknown> = {}) {
  return {
    requestedPhase: 'functional',
    method: 'GET',
    path: '/api/admin/me',
    status: 200,
    startedAt: '2026-10-06T00:00:00.000Z',
    completedAt: '2026-10-06T00:00:00.125Z',
    cfRay: '0123456789abcdef-ICN',
    metrics: { queries: '2', rowsRead: '12', rowsWritten: '0', sqlMs: '0.375' },
    ...overrides,
  }
}

function measuredResponse(body: unknown, status = 200, jwksHeader?: string): Response {
  const headers: Record<string, string> = {
    'CF-Ray': '0123456789abcdef-ICN',
    'X-Bjj-D1-Queries': '2',
    'X-Bjj-D1-Rows-Read': '12',
    'X-Bjj-D1-Rows-Written': '0',
    'X-Bjj-D1-Sql-Ms': '0.375',
  }
  if (jwksHeader !== undefined) headers['X-Bjj-Google-Jwks'] = jwksHeader
  if (status === 204) return new Response(null, { status, headers })
  return Response.json(body, { status, headers })
}

class FakeElement {
  textContent: string | null = ''
  readonly listeners = new Map<string, () => void>()

  replaceChildren() {}

  addEventListener(eventName: string, callback: () => void) {
    this.listeners.set(eventName, callback)
  }

  click() {
    this.listeners.get('click')?.()
  }
}

class FakeButton extends FakeElement {
  disabled = false
}

class FakeSelect extends FakeButton {
  value = 'functional'
}

/** SDK는 외부 요청 없이 콜백만 재현하며 서버 응답의 민감 필드가 DOM으로 새지 않는지 확인한다. */
function browserFixture(origin = GOOGLE_AUTH_DEVELOPMENT_ORIGIN) {
  const nodes = {
    report: new FakeElement(),
    status: new FakeElement(),
    'google-button': new FakeElement(),
    phase: new FakeSelect(),
    prepare: new FakeButton(),
    session: new FakeButton(),
    logout: new FakeButton(),
    clear: new FakeButton(),
    ttl: new FakeButton(),
  }
  const elements = new Map(Object.entries(nodes))
  const initialize = vi.fn()
  const renderButton = vi.fn()
  const disableAutoSelect = vi.fn()
  vi.stubGlobal('HTMLElement', FakeElement)
  vi.stubGlobal('HTMLButtonElement', FakeButton)
  vi.stubGlobal('HTMLSelectElement', FakeSelect)
  vi.stubGlobal('document', { getElementById: (id: string) => elements.get(id) ?? null })
  vi.stubGlobal('location', { origin })
  vi.stubGlobal('window', {
    google: { accounts: { id: { initialize, renderButton, disableAutoSelect } } },
  })
  return { nodes, initialize, renderButton, disableAutoSelect }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('development authentication report boundaries', () => {
  it('projects only fixed paths, timestamps, ray IDs and numeric D1 metrics', () => {
    const projected = parseHarnessObservation(
      observation({ credential: 'must-not-leak', cookie: 'must-not-leak', email: 'must-not-leak' }),
    )
    expect(projected.rayId).toBe('0123456789abcdef')
    expect(projected.d1).toEqual({ queries: 2, rowsRead: 12, rowsWritten: 0, sqlMs: 0.375 })
    expect(JSON.stringify(projected)).not.toContain('must-not-leak')
  })

  it('projects optional public cache metadata only on the Google POST and supports old responses', () => {
    expect(parseHarnessJwksHeader(undefined)).toBeUndefined()
    expect(parseHarnessJwksHeader(null)).toBeUndefined()
    expect(parseHarnessObservation(observation())).not.toHaveProperty('jwks')
    const projected = parseHarnessObservation(
      observation({
        method: 'POST',
        path: '/api/admin/auth/google',
        jwksHeader: PUBLIC_JWKS_HEADER,
        credential: 'must-not-leak',
        kid: 'must-not-leak',
      }),
    )
    expect(projected.jwks).toEqual({
      cacheInstanceId: CACHE_INSTANCE_ID,
      cacheStateBefore: 'initial',
      freshBefore: false,
      freshAfter: true,
      reloadingBefore: false,
      reloadingAfter: false,
      hasLoadedBefore: false,
      hasLoadedAfter: true,
      lastSuccessfulKeyResolutionAtBefore: null,
      lastSuccessfulKeyResolutionAtAfter: KEY_RESOLUTION_TIME,
      keyResolved: true,
      concurrent: false,
    })
    expect(JSON.stringify(projected)).not.toContain('must-not-leak')
    expect(() => parseHarnessObservation(observation({ jwksHeader: PUBLIC_JWKS_HEADER }))).toThrow()
  })

  it('rejects malformed or inconsistent metadata without exposing the header original', () => {
    const validFields: unknown = JSON.parse(PUBLIC_JWKS_HEADER)
    if (!Array.isArray(validFields)) throw new Error('가상 공개 캐시 헤더 형식을 확인해주세요.')
    const invalidFields = [
      [0, 2],
      [1, 'must-not-leak'],
      [2, 'ttl-refresh-confirmed'],
      [3, true],
      [3, 1],
      [5, 1],
      [8, 0],
      [9, -1],
      [10, null],
      [10, 1.5],
      [10, Number.MAX_SAFE_INTEGER + 1],
      [12, 1],
    ] as const
    const invalidHeaders = [
      'private-header-that-is-not-json',
      JSON.stringify({ credential: 'private-header-value' }),
      `${PUBLIC_JWKS_HEADER}${' '.repeat(512)}`,
      JSON.stringify([...validFields, 'private-extra-field']),
      ...invalidFields.map(([index, value]) => {
        const fields = [...validFields]
        fields[index] = value
        return JSON.stringify(fields)
      }),
    ]
    for (const header of invalidHeaders) {
      const error = (() => {
        try {
          parseHarnessJwksHeader(header)
        } catch (failure: unknown) {
          return failure
        }
      })()
      expect(error).toBeInstanceOf(Error)
      expect(String(error)).not.toContain(header)
      expect(String(error)).not.toContain('private-header')
    }
  })

  it('rejects query strings, foreign paths, wrong methods and arbitrary phase labels', () => {
    const invalidObservations = [
      { path: '/api/admin/me?token=must-not-leak' },
      { path: 'https://other.example/api/admin/me' },
      { path: '/api/admin/admins/private-account' },
      { method: 'POST' },
      { requestedPhase: 'private-account@example.invalid' },
      { cfRay: 'must-not-leak' },
      { startedAt: 'must-not-leak' },
      { completedAt: '2026-10-05T23:59:59.000Z' },
      { status: 999 },
    ]
    for (const invalid of invalidObservations)
      expect(() => parseHarnessObservation(observation(invalid))).toThrow()
  })

  it('keeps missing D1 headers unknown and rejects forged numeric headers', () => {
    expect(
      parseHarnessObservation(
        observation({
          cfRay: null,
          metrics: { queries: null, rowsRead: null, rowsWritten: null, sqlMs: null },
        }),
      ).d1,
    ).toEqual({ queries: null, rowsRead: null, rowsWritten: null, sqlMs: null })
    for (const queries of [
      '-1',
      '0.5',
      'NaN',
      'Infinity',
      '1e3',
      'must-not-leak',
      '9007199254740992',
    ]) {
      expect(() =>
        parseHarnessObservation(
          observation({ metrics: { queries, rowsRead: '0', rowsWritten: '0', sqlMs: '0' } }),
        ),
      ).toThrow()
    }
  })

  it('enables GIS only for the exact HTTPS development origin and synthetic connected D1', () => {
    expect(parseHarnessPreflight(GOOGLE_AUTH_DEVELOPMENT_ORIGIN, HEALTH, CONFIGURATION)).toBe(
      CLIENT_ID,
    )
    const invalidHealth = [
      { ...HEALTH, environment: 'production' },
      { ...HEALTH, synthetic: false },
      { ...HEALTH, database: { connected: false } },
    ]
    for (const health of invalidHealth)
      expect(() =>
        parseHarnessPreflight(GOOGLE_AUTH_DEVELOPMENT_ORIGIN, health, CONFIGURATION),
      ).toThrow()
    for (const origin of [
      'http://localhost:5173',
      `${GOOGLE_AUTH_DEVELOPMENT_ORIGIN}.other.example`,
      `${GOOGLE_AUTH_DEVELOPMENT_ORIGIN}/`,
    ])
      expect(() => parseHarnessPreflight(origin, HEALTH, CONFIGURATION)).toThrow()
    for (const configuration of [
      { ...CONFIGURATION, enabled: false },
      { ...CONFIGURATION, previewEnabled: true },
      { ...CONFIGURATION, configured: false },
    ])
      expect(() =>
        parseHarnessPreflight(GOOGLE_AUTH_DEVELOPMENT_ORIGIN, HEALTH, configuration),
      ).toThrow()
  })

  it('retains only in-memory CSRF with role and unique allowed branch count', () => {
    expect(parseHarnessSession(SYNTHETIC_SESSION)).toEqual({
      role: 'super_admin',
      dojoCount: 1,
      csrfToken: SYNTHETIC_CSRF,
    })
    expect(() => parseHarnessSession({ ...SYNTHETIC_SESSION, csrfToken: 'bad' })).toThrow()
    expect(() => parseHarnessSession({ ...SYNTHETIC_SESSION, csrfToken: 'A'.repeat(43) })).toThrow()
    expect(() =>
      parseHarnessSession({
        ...SYNTHETIC_SESSION,
        dojos: [{ id: 'duplicate' }, { id: 'duplicate' }],
      }),
    ).toThrow()
    expect(() =>
      parseHarnessSession({ ...SYNTHETIC_SESSION, admin: { role: 'other_role' } }),
    ).toThrow()
  })

  it('accepts the CSRF value derived by the actual server session contract', async () => {
    const csrfToken = await sessionCsrf('s'.repeat(43))
    expect(parseHarnessSession({ ...SYNTHETIC_SESSION, csrfToken }).csrfToken).toBe(csrfToken)
  })

  it('generates a standalone ES module without leaking source script boundaries', async () => {
    const source = await readFile(new URL('./google-auth-harness.ts', import.meta.url), 'utf8')
    const compiled = ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    }).outputText
    const page = googleAuthHarnessHtml(compiled)
    expect(page.match(/<script type="module">/g)).toHaveLength(1)
    expect(page.match(/<\/script>/g)).toHaveLength(1)
    expect(page).toContain('await startGoogleAuthHarness()')
    expect(() => googleAuthHarnessHtml('</script><script>unsafe</script>')).toThrow()
    expect(compiled).not.toMatch(/localStorage|sessionStorage|document\.cookie|console\./)
  })
})

describe('real GIS flow with synthetic test transport', () => {
  it('bounds TTL session polling, pauses for GIS and stops at logout', async () => {
    vi.useFakeTimers()
    const fixture = browserFixture()
    const fetch = vi.fn(async (path: unknown) => {
      if (path === '/api/runtime/health') return measuredResponse(HEALTH)
      if (path === '/api/admin/auth/config') return measuredResponse(CONFIGURATION)
      if (path === '/api/admin/auth/challenge')
        return measuredResponse({ clientId: CLIENT_ID, nonce: 'C'.repeat(43) })
      return measuredResponse(SYNTHETIC_SESSION)
    })
    vi.stubGlobal('fetch', fetch)
    await startGoogleAuthHarness()
    fixture.nodes.ttl.click()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetch).toHaveBeenCalledTimes(3)
    fixture.nodes.session.click()
    await vi.advanceTimersByTimeAsync(1)
    const pollingStartedAt = Date.now()
    fixture.nodes.ttl.click()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetch.mock.calls.filter(([path]) => path === '/api/admin/me')).toHaveLength(1)
    const initialization: unknown = fixture.initialize.mock.calls[0]?.[0]
    if (
      typeof initialization !== 'object' ||
      initialization === null ||
      !('callback' in initialization) ||
      typeof initialization.callback !== 'function'
    )
      throw new Error('가상 Google 콜백을 확인해주세요.')
    initialization.callback({ credential: 'private-synthetic-google-credential' })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetch.mock.calls.filter(([path]) => path === '/api/admin/me')).toHaveLength(2)
    const report = fixture.nodes.report.textContent ?? ''
    expect(report).toContain('"authenticated": true')
    for (const privateValue of [
      SYNTHETIC_CSRF,
      SYNTHETIC_SESSION.admin.email,
      'C'.repeat(43),
      'private-synthetic-google-credential',
    ])
      expect(report).not.toContain(privateValue)
    const deadline = pollingStartedAt + 12 * 60 * 1_000
    await vi.advanceTimersByTimeAsync(deadline - Date.now() - 10_000)
    const requestsBeforeLastPoll = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(5_000)
    expect(fetch).toHaveBeenCalledTimes(requestsBeforeLastPoll + 1)
    expect(fixture.nodes.ttl.textContent).toBe('TTL 대기 조회 중지')
    await vi.advanceTimersByTimeAsync(5_000)
    const finalRequests = fetch.mock.calls.length
    expect(finalRequests).toBe(requestsBeforeLastPoll + 1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetch).toHaveBeenCalledTimes(finalRequests)
    expect(fixture.nodes.ttl.textContent).toBe('TTL 대기 조회 시작')
    expect(fetch.mock.calls.filter(([path]) => path === '/api/admin/auth/google')).toHaveLength(1)
    fixture.nodes.ttl.click()
    fetch.mockImplementationOnce(async () => measuredResponse(undefined, 204))
    fixture.nodes.logout.click()
    await vi.advanceTimersByTimeAsync(1)
    const afterLogout = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(fetch).toHaveBeenCalledTimes(afterLogout)
    expect(fixture.nodes.report.textContent).toContain('"authenticated": false')
  })

  it('sends no network request or GIS initialization outside the allowed deployment', async () => {
    const fixture = browserFixture('https://other.example')
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    await startGoogleAuthHarness()
    expect(fetch).not.toHaveBeenCalled()
    expect(fixture.initialize).not.toHaveBeenCalled()
    expect(fixture.renderButton).not.toHaveBeenCalled()
  })

  it('refuses a non-synthetic environment before issuing a challenge or displaying GIS', async () => {
    const fixture = browserFixture()
    const fetch = vi.fn(async (path: unknown) => {
      if (path === '/api/runtime/health') return measuredResponse({ ...HEALTH, synthetic: false })
      return measuredResponse(CONFIGURATION)
    })
    vi.stubGlobal('fetch', fetch)
    await startGoogleAuthHarness()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fixture.initialize).not.toHaveBeenCalled()
    expect(fixture.renderButton).not.toHaveBeenCalled()
  })

  it('uses fresh nonce for repeated GIS initialization and excludes private response bodies from DOM', async () => {
    const fixture = browserFixture()
    let challenges = 0
    const fetch = vi.fn(async (path: unknown) => {
      if (path === '/api/runtime/health') return measuredResponse(HEALTH)
      if (path === '/api/admin/auth/config') return measuredResponse(CONFIGURATION)
      if (path === '/api/admin/auth/challenge') {
        challenges += 1
        return measuredResponse({ clientId: CLIENT_ID, nonce: String(challenges).repeat(43) })
      }
      return measuredResponse(SYNTHETIC_SESSION)
    })
    vi.stubGlobal('fetch', fetch)
    await startGoogleAuthHarness()
    fixture.nodes.session.click()
    await vi.waitFor(() =>
      expect(fixture.nodes.report.textContent).toContain('"authenticated": true'),
    )
    fixture.nodes.prepare.click()
    await vi.waitFor(() => expect(fixture.initialize).toHaveBeenCalledTimes(2))
    expect(fixture.initialize.mock.calls[0]?.[0].nonce).toBe('1'.repeat(43))
    expect(fixture.initialize.mock.calls[1]?.[0].nonce).toBe('2'.repeat(43))
    const rendered = Object.values(fixture.nodes)
      .map((node) => node.textContent ?? '')
      .join('\n')
    for (const secret of [
      SYNTHETIC_CSRF,
      '1'.repeat(43),
      '2'.repeat(43),
      CLIENT_ID,
      SYNTHETIC_SESSION.admin.email,
      SYNTHETIC_SESSION.admin.name,
      SYNTHETIC_SESSION.admin.id,
    ])
      expect(rendered).not.toContain(secret)
    expect(rendered).toContain('"role": "super_admin"')
    expect(rendered).toContain('"dojoCount": 1')
  })

  it('observes real login API rotation, logout and subsequent rejection without displaying credentials', async () => {
    const fixture = browserFixture()
    const rotatedCsrf = 'b'.repeat(64)
    let loggedOut = false
    const fetch = vi.fn(async (path: unknown) => {
      if (path === '/api/runtime/health') return measuredResponse(HEALTH)
      if (path === '/api/admin/auth/config') return measuredResponse(CONFIGURATION)
      if (path === '/api/admin/auth/challenge')
        return measuredResponse({ clientId: CLIENT_ID, nonce: 'C'.repeat(43) })
      if (path === '/api/admin/auth/google')
        return measuredResponse(
          { ...SYNTHETIC_SESSION, csrfToken: rotatedCsrf },
          200,
          PUBLIC_JWKS_HEADER,
        )
      if (path === '/api/admin/auth/logout') {
        loggedOut = true
        return measuredResponse(undefined, 204)
      }
      if (loggedOut) return measuredResponse({ message: 'raw-private-error-must-not-leak' }, 401)
      return measuredResponse(SYNTHETIC_SESSION)
    })
    vi.stubGlobal('fetch', fetch)
    await startGoogleAuthHarness()
    fixture.nodes.session.click()
    await vi.waitFor(() =>
      expect(fixture.nodes.report.textContent).toContain('"authenticated": true'),
    )
    const options: unknown = fixture.initialize.mock.calls[0]?.[0]
    if (
      typeof options !== 'object' ||
      options === null ||
      !('callback' in options) ||
      typeof options.callback !== 'function'
    )
      throw new Error('가상 Google 콜백을 확인할 수 없습니다.')
    options.callback({ credential: 'synthetic-test-google-credential' })
    await vi.waitFor(() =>
      expect(fixture.nodes.report.textContent).toContain('"credentialsChanged": true'),
    )
    expect(fixture.nodes.report.textContent).toContain(CACHE_INSTANCE_ID)
    expect(fixture.nodes.report.textContent).toContain('"cacheStateBefore": "initial"')
    fixture.nodes.logout.click()
    await vi.waitFor(() => expect(fixture.nodes.report.textContent).toContain('"status": 204'))
    fixture.nodes.session.click()
    await vi.waitFor(() => expect(fixture.nodes.report.textContent).toContain('"status": 401'))
    expect(fixture.nodes.report.textContent).toContain('"authenticated": false')
    for (const secret of [
      SYNTHETIC_CSRF,
      rotatedCsrf,
      'C'.repeat(43),
      'synthetic-test-google-credential',
      'raw-private-error-must-not-leak',
    ])
      expect(fixture.nodes.report.textContent).not.toContain(secret)
    expect(fixture.disableAutoSelect).toHaveBeenCalledOnce()
  })
})
