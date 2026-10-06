import type { GoogleJwksObservation } from '../../workers/auth/google.ts'

export const GOOGLE_AUTH_DEVELOPMENT_ORIGIN =
  'https://bjj-member-manager-development-google-auth.gkoreamanr.workers.dev'
export const GOOGLE_AUTH_DEVELOPMENT_WORKER = 'bjj-member-manager-development-google-auth'
export const HARNESS_PATHS = [
  '/api/runtime/health',
  '/api/admin/auth/config',
  '/api/admin/auth/challenge',
  '/api/admin/auth/google',
  '/api/admin/me',
  '/api/admin/auth/logout',
] as const
export const HARNESS_PHASES = ['functional', 'cold', 'warm', 'refresh'] as const

const INVALID_CONTRACT = '개발 인증 검증 응답 형식을 확인해주세요.'
const GOOGLE_IDENTITY_SCRIPT = 'https://accounts.google.com/gsi/client'
const SCRIPT_TIMEOUT_MS = 15_000
const MAX_CREDENTIAL_CHARACTERS = 20_000
const MAX_JWKS_HEADER_CHARACTERS = 512
const JWKS_HEADER_FIELDS = 13
const TTL_SESSION_POLL_INTERVAL_MS = 5_000
const TTL_SESSION_POLL_MAX_MS = 12 * 60 * 1_000

// Node용 생성기와 브라우저 모듈이 공유하므로 필요한 DOM API만 모듈 범위로 정의한다.
type HarnessElement = {
  textContent: string | null
  replaceChildren(): void
  addEventListener(eventName: string, callback: () => void): void
}
type HarnessButton = HarnessElement & { disabled: boolean }
type HarnessSelect = HarnessButton & { value: string }
type HarnessScript = {
  src: string
  async: boolean
  onload: (() => void) | null
  onerror: (() => void) | null
  remove(): void
}
declare const window: Record<string, unknown>
declare const document: {
  getElementById(id: string): HarnessElement | null
  createElement(tag: 'script'): HarnessScript
  head: { append(script: HarnessScript): void }
}
declare const location: { origin: string }
declare const HTMLElement: { new (): HarnessElement }
declare const HTMLButtonElement: { new (): HarnessButton }
declare const HTMLSelectElement: { new (): HarnessSelect }

type HarnessPhase = (typeof HARNESS_PHASES)[number]
type HarnessPath = (typeof HARNESS_PATHS)[number]
type SafeSession = {
  role: 'super_admin' | 'branch_admin'
  dojoCount: number
  csrfToken: string
}

export type HarnessObservation = {
  requestedPhase: HarnessPhase
  method: 'GET' | 'POST'
  path: HarnessPath
  status: number
  startedAt: string
  completedAt: string
  rayId: string | null
  jwks?: GoogleJwksObservation
  d1: {
    queries: number | null
    rowsRead: number | null
    rowsWritten: number | null
    sqlMs: number | null
  }
}

function headerBoolean(value: unknown): boolean {
  if (value !== 0 && value !== 1) throw new Error(INVALID_CONTRACT)
  return value === 1
}

function resolutionTimestamp(value: unknown): number | null {
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new Error(INVALID_CONTRACT)
  return value
}

/** 개발 전용 공개 캐시 헤더를 검증한다. 없는 이전 응답은 유지하고 원문 필드는 투영하지 않는다. */
export function parseHarnessJwksHeader(value: unknown): GoogleJwksObservation | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string' || value.length > MAX_JWKS_HEADER_CHARACTERS)
    throw new Error(INVALID_CONTRACT)
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    throw new Error(INVALID_CONTRACT)
  }
  if (!Array.isArray(parsed) || parsed.length !== JWKS_HEADER_FIELDS || parsed[0] !== 1)
    throw new Error(INVALID_CONTRACT)
  const fields: readonly unknown[] = parsed
  const cacheInstanceId = fields[1]
  if (
    typeof cacheInstanceId !== 'string' ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(cacheInstanceId)
  )
    throw new Error(INVALID_CONTRACT)
  const cacheStateBefore = fields[2]
  if (
    cacheStateBefore !== 'initial' &&
    cacheStateBefore !== 'fresh' &&
    cacheStateBefore !== 'expired' &&
    cacheStateBefore !== 'concurrent'
  )
    throw new Error(INVALID_CONTRACT)
  const observation: GoogleJwksObservation = {
    cacheInstanceId,
    cacheStateBefore,
    freshBefore: headerBoolean(fields[3]),
    freshAfter: headerBoolean(fields[4]),
    reloadingBefore: headerBoolean(fields[5]),
    reloadingAfter: headerBoolean(fields[6]),
    hasLoadedBefore: headerBoolean(fields[7]),
    hasLoadedAfter: headerBoolean(fields[8]),
    lastSuccessfulKeyResolutionAtBefore: resolutionTimestamp(fields[9]),
    lastSuccessfulKeyResolutionAtAfter: resolutionTimestamp(fields[10]),
    keyResolved: headerBoolean(fields[11]),
    concurrent: headerBoolean(fields[12]),
  }
  if ((cacheStateBefore === 'concurrent') !== observation.concurrent)
    throw new Error(INVALID_CONTRACT)
  if (
    (cacheStateBefore === 'initial' && (observation.hasLoadedBefore || observation.freshBefore)) ||
    (cacheStateBefore === 'fresh' && !observation.freshBefore) ||
    (cacheStateBefore === 'expired' && (!observation.hasLoadedBefore || observation.freshBefore)) ||
    ((observation.reloadingBefore || observation.reloadingAfter) && !observation.concurrent) ||
    (observation.keyResolved &&
      (!observation.hasLoadedAfter || observation.lastSuccessfulKeyResolutionAtAfter === null))
  )
    throw new Error(INVALID_CONTRACT)
  return observation
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function requiredRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(INVALID_CONTRACT)
  return value
}

function requiredText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(INVALID_CONTRACT)
  return value
}

function credentialText(value: unknown): string {
  const credential = requiredText(value)
  if (!/^[A-Za-z0-9_-]{43}$/.test(credential)) throw new Error(INVALID_CONTRACT)
  return credential
}

function metricNumber(value: unknown, integer: boolean): number | null {
  if (value === null) return null
  if (typeof value !== 'string' || !/^\d+(?:\.\d+)?$/.test(value)) throw new Error(INVALID_CONTRACT)
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) throw new Error(INVALID_CONTRACT)
  if (integer && !Number.isSafeInteger(number)) throw new Error(INVALID_CONTRACT)
  return number
}

function timestamp(value: unknown): string {
  const date = requiredText(value)
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(date)) throw new Error(INVALID_CONTRACT)
  if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString() !== date)
    throw new Error(INVALID_CONTRACT)
  return date
}

/** 요청 단계는 사람이 붙이는 구분이며 Google 키 캐시 상태를 판정하지 않는다. */
export function parseHarnessPhase(value: unknown): HarnessPhase {
  for (const phase of HARNESS_PHASES) {
    if (phase === value) return phase
  }
  throw new Error(INVALID_CONTRACT)
}

/** 쿠키·토큰·응답 본문 없이 고정 경로와 숫자 계측값만 보고서에 투영한다. */
export function parseHarnessObservation(value: unknown): HarnessObservation {
  const observation = requiredRecord(value)
  const path = HARNESS_PATHS.find((candidate) => candidate === observation.path)
  if (!path || !['GET', 'POST'].includes(requiredText(observation.method)))
    throw new Error(INVALID_CONTRACT)
  const method = observation.method
  if (method !== 'GET' && method !== 'POST') throw new Error(INVALID_CONTRACT)
  const writePath = path === '/api/admin/auth/google' || path === '/api/admin/auth/logout'
  if (writePath !== (method === 'POST')) throw new Error(INVALID_CONTRACT)
  if (
    typeof observation.status !== 'number' ||
    !Number.isInteger(observation.status) ||
    observation.status < 100 ||
    observation.status > 599
  )
    throw new Error(INVALID_CONTRACT)
  const startedAt = timestamp(observation.startedAt)
  const completedAt = timestamp(observation.completedAt)
  if (Date.parse(completedAt) < Date.parse(startedAt)) throw new Error(INVALID_CONTRACT)
  const cfRay = observation.cfRay
  if (cfRay !== null && (typeof cfRay !== 'string' || !/^[a-f0-9]{16}-[A-Z]{3}$/.test(cfRay)))
    throw new Error(INVALID_CONTRACT)
  const headers = requiredRecord(observation.metrics)
  const jwks = parseHarnessJwksHeader(observation.jwksHeader)
  if (jwks && path !== '/api/admin/auth/google') throw new Error(INVALID_CONTRACT)
  return {
    requestedPhase: parseHarnessPhase(observation.requestedPhase),
    method,
    path,
    status: observation.status,
    startedAt,
    completedAt,
    rayId: typeof cfRay === 'string' ? cfRay.split('-')[0] : null,
    ...(jwks ? { jwks } : {}),
    d1: {
      queries: metricNumber(headers.queries, true),
      rowsRead: metricNumber(headers.rowsRead, true),
      rowsWritten: metricNumber(headers.rowsWritten, true),
      sqlMs: metricNumber(headers.sqlMs, false),
    },
  }
}

/** 고정 HTTPS 개발 Worker와 가상 D1·실제 인증 설정일 때만 Google 버튼을 준비한다. */
export function parseHarnessPreflight(origin: unknown, health: unknown, configuration: unknown) {
  if (origin !== GOOGLE_AUTH_DEVELOPMENT_ORIGIN) throw new Error(INVALID_CONTRACT)
  const runtime = requiredRecord(health)
  const database = requiredRecord(runtime.database)
  const auth = requiredRecord(configuration)
  if (
    runtime.status !== 'ok' ||
    runtime.environment !== 'development' ||
    runtime.synthetic !== true ||
    database.connected !== true ||
    auth.enabled !== true ||
    auth.configured !== true ||
    auth.previewEnabled !== false
  )
    throw new Error(INVALID_CONTRACT)
  const clientId = requiredText(auth.clientId)
  if (!/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId))
    throw new Error(INVALID_CONTRACT)
  return clientId
}

/** 관리자 응답의 계정 정보는 버리고 역할·지점 수와 메모리 전용 CSRF만 확인한다. */
export function parseHarnessSession(value: unknown): SafeSession {
  const session = requiredRecord(value)
  const admin = requiredRecord(session.admin)
  if (admin.role !== 'super_admin' && admin.role !== 'branch_admin')
    throw new Error(INVALID_CONTRACT)
  if (!Array.isArray(session.dojos)) throw new Error(INVALID_CONTRACT)
  const dojos: readonly unknown[] = session.dojos
  const ids = dojos.map((entry) => requiredText(requiredRecord(entry).id))
  if (new Set(ids).size !== ids.length) throw new Error(INVALID_CONTRACT)
  timestamp(session.expiresAt)
  const csrfToken = requiredText(session.csrfToken)
  if (!/^[a-f0-9]{64}$/.test(csrfToken)) throw new Error(INVALID_CONTRACT)
  return { role: admin.role, dojoCount: ids.length, csrfToken }
}

function identityClient(): Record<string, unknown> {
  if (!('google' in window)) throw new Error(INVALID_CONTRACT)
  const google = requiredRecord(window.google)
  return requiredRecord(requiredRecord(google.accounts).id)
}

async function loadGoogleIdentity(): Promise<void> {
  if ('google' in window) {
    identityClient()
    return
  }
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script')
    const finish = (failed: boolean) => {
      clearTimeout(timeout)
      script.onload = null
      script.onerror = null
      if (failed) {
        script.remove()
        reject(new Error(INVALID_CONTRACT))
        return
      }
      resolve()
    }
    const timeout = setTimeout(() => finish(true), SCRIPT_TIMEOUT_MS)
    script.src = GOOGLE_IDENTITY_SCRIPT
    script.async = true
    script.onload = () => finish(false)
    script.onerror = () => finish(true)
    document.head.append(script)
  })
  identityClient()
}

function button(id: string): HarnessButton {
  const element = document.getElementById(id)
  if (!(element instanceof HTMLButtonElement)) throw new Error(INVALID_CONTRACT)
  return element
}

function element(id: string): HarnessElement {
  const node = document.getElementById(id)
  if (!(node instanceof HTMLElement)) throw new Error(INVALID_CONTRACT)
  return node
}

function phaseSelector(): HarnessSelect {
  const selector = document.getElementById('phase')
  if (!(selector instanceof HTMLSelectElement)) throw new Error(INVALID_CONTRACT)
  return selector
}

/** 자격 증명은 함수의 메모리에만 두고 실제 GIS·서버 검증 요청의 안전한 결과를 표시한다. */
export async function startGoogleAuthHarness(): Promise<void> {
  const reportElement = element('report')
  const statusElement = element('status')
  const googleButton = element('google-button')
  const phaseSelect = phaseSelector()
  const prepareButton = button('prepare')
  const sessionButton = button('session')
  const logoutButton = button('logout')
  const clearButton = button('clear')
  const ttlButton = button('ttl')
  let observations: HarnessObservation[] = []
  let runId = crypto.randomUUID()
  let currentSession: SafeSession | undefined
  let sessionCredentialsChanged: boolean | null = null
  let busy = false
  let googleLoginPending = false
  let ttlPoll: ReturnType<typeof setInterval> | undefined

  function renderReport() {
    reportElement.textContent = JSON.stringify(
      {
        schemaVersion: 1,
        origin: GOOGLE_AUTH_DEVELOPMENT_ORIGIN,
        workerName: GOOGLE_AUTH_DEVELOPMENT_WORKER,
        runId,
        requestedPhase: parseHarnessPhase(phaseSelect.value),
        session: {
          authenticated: currentSession !== undefined,
          role: currentSession?.role ?? null,
          dojoCount: currentSession?.dojoCount ?? null,
          credentialsChanged: sessionCredentialsChanged,
        },
        observations,
      },
      null,
      2,
    )
  }

  function updateControls() {
    for (const control of [prepareButton, sessionButton, clearButton, phaseSelect])
      control.disabled = busy
    logoutButton.disabled = busy || !currentSession
    ttlButton.disabled = busy || !currentSession
  }

  function stopTtlPoll() {
    if (ttlPoll !== undefined) clearInterval(ttlPoll)
    ttlPoll = undefined
    ttlButton.textContent = 'TTL 대기 조회 시작'
  }

  async function checkSession() {
    const response = await request('GET', '/api/admin/me')
    if (response.status === 401) {
      currentSession = undefined
      stopTtlPoll()
      statusElement.textContent =
        '세션이 없거나 회수되었습니다. 서버가 HTTP 401로 접근을 거절했습니다.'
      return
    }
    if (response.status !== 200) throw new Error(INVALID_CONTRACT)
    currentSession = parseHarnessSession(response.body)
    statusElement.textContent = '세션을 확인했습니다. 보고서에는 역할과 허용 지점 수만 표시합니다.'
  }

  async function request(method: 'GET' | 'POST', path: HarnessPath, options: RequestInit = {}) {
    if (location.origin !== GOOGLE_AUTH_DEVELOPMENT_ORIGIN) throw new Error(INVALID_CONTRACT)
    const startedAt = new Date().toISOString()
    const requestedPhase = parseHarnessPhase(phaseSelect.value)
    const headers = new Headers(options.headers)
    headers.set('X-Bjj-Request', '1')
    const response = await fetch(path, {
      ...options,
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
    })
    observations.push(
      parseHarnessObservation({
        requestedPhase,
        method,
        path,
        status: response.status,
        startedAt,
        completedAt: new Date().toISOString(),
        cfRay: response.headers.get('CF-Ray'),
        jwksHeader: response.headers.get('X-Bjj-Google-Jwks'),
        metrics: {
          queries: response.headers.get('X-Bjj-D1-Queries'),
          rowsRead: response.headers.get('X-Bjj-D1-Rows-Read'),
          rowsWritten: response.headers.get('X-Bjj-D1-Rows-Written'),
          sqlMs: response.headers.get('X-Bjj-D1-Sql-Ms'),
        },
      }),
    )
    renderReport()
    const body: unknown =
      response.status === 204 ? undefined : await response.json().catch(() => undefined)
    return { status: response.status, body }
  }

  async function perform(action: () => Promise<void>) {
    if (busy) return
    busy = true
    updateControls()
    try {
      await action()
    } catch {
      statusElement.textContent =
        '검증을 완료하지 못했습니다. HTTP 기록을 확인하고 새 로그인을 준비해주세요.'
    } finally {
      busy = false
      updateControls()
      renderReport()
    }
  }

  async function prepareLogin() {
    googleLoginPending = true
    googleButton.replaceChildren()
    const health = await request('GET', '/api/runtime/health')
    const configuration = await request('GET', '/api/admin/auth/config')
    if (health.status !== 200 || configuration.status !== 200) throw new Error(INVALID_CONTRACT)
    const clientId = parseHarnessPreflight(location.origin, health.body, configuration.body)
    await loadGoogleIdentity()
    const challengeResponse = await request('GET', '/api/admin/auth/challenge')
    if (challengeResponse.status !== 200) throw new Error(INVALID_CONTRACT)
    const challenge = requiredRecord(challengeResponse.body)
    if (challenge.clientId !== clientId) throw new Error(INVALID_CONTRACT)
    const nonce = credentialText(challenge.nonce)
    const client = identityClient()
    if (typeof client.initialize !== 'function' || typeof client.renderButton !== 'function')
      throw new Error(INVALID_CONTRACT)
    let consumed = false
    client.initialize({
      client_id: clientId,
      nonce,
      auto_select: false,
      button_auto_select: false,
      ux_mode: 'popup',
      callback: (response: unknown) => {
        if (busy || consumed) return
        consumed = true
        googleLoginPending = false
        googleButton.replaceChildren()
        void perform(async () => {
          const credential = requiredText(requiredRecord(response).credential)
          if (credential.length > MAX_CREDENTIAL_CHARACTERS) throw new Error(INVALID_CONTRACT)
          const login = await request('POST', '/api/admin/auth/google', {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ credential, nonce }),
          })
          if (login.status !== 200) throw new Error(INVALID_CONTRACT)
          const session = parseHarnessSession(login.body)
          sessionCredentialsChanged = currentSession
            ? currentSession.csrfToken !== session.csrfToken
            : null
          currentSession = session
          statusElement.textContent =
            'Google 인증과 로그인에 성공했습니다. 세션 확인이나 재인증을 진행할 수 있습니다.'
        })
      },
    })
    client.renderButton(googleButton, {
      type: 'standard',
      theme: 'outline',
      size: 'large',
      text: 'signin_with',
      locale: 'ko',
    })
    statusElement.textContent =
      '개발 환경을 확인했습니다. Google 버튼으로 로그인하거나 다시 인증해주세요.'
  }

  prepareButton.addEventListener('click', () => void perform(prepareLogin))
  sessionButton.addEventListener('click', () => {
    void perform(checkSession)
  })
  ttlButton.addEventListener('click', () => {
    if (ttlPoll !== undefined) return stopTtlPoll()
    if (busy || !currentSession) return
    const deadline = Date.now() + TTL_SESSION_POLL_MAX_MS
    ttlButton.textContent = 'TTL 대기 조회 중지'
    ttlPoll = setInterval(() => {
      if (Date.now() >= deadline || !currentSession) return stopTtlPoll()
      if (busy || googleLoginPending) return
      void perform(checkSession)
    }, TTL_SESSION_POLL_INTERVAL_MS)
  })
  logoutButton.addEventListener('click', () => {
    void perform(async () => {
      if (!currentSession) throw new Error(INVALID_CONTRACT)
      const response = await request('POST', '/api/admin/auth/logout', {
        headers: { 'X-CSRF-Token': currentSession.csrfToken },
      })
      if (response.status !== 204) throw new Error(INVALID_CONTRACT)
      currentSession = undefined
      stopTtlPoll()
      const client = identityClient()
      if (typeof client.disableAutoSelect === 'function') client.disableAutoSelect()
      statusElement.textContent = '로그아웃했습니다. 세션 확인을 눌러 HTTP 401 회수를 확인해주세요.'
    })
  })
  clearButton.addEventListener('click', () => {
    if (busy) return
    observations = []
    runId = crypto.randomUUID()
    sessionCredentialsChanged = null
    renderReport()
    statusElement.textContent = '안전한 보고서만 초기화했습니다. 현재 세션은 유지됩니다.'
  })
  phaseSelect.addEventListener('change', renderReport)
  renderReport()
  await perform(prepareLogin)
}
