import { SESSION_COOKIE } from './auth/access.ts'
import {
  authConfiguration,
  credentialHash,
  readAuthCookie,
  type AuthEnvironment,
} from './auth/http.ts'
import { IDEMPOTENCY_KEY_PATTERN } from './business/mutation.ts'
import { DEVICE_COOKIE } from './devices/cookie.ts'
import {
  MAINTENANCE_CHECKING_MESSAGE,
  MAINTENANCE_CODES,
  MAINTENANCE_MESSAGE,
  MAINTENANCE_PATH,
  MAINTENANCE_PROTOCOL,
} from '../src/domain/maintenance.ts'

type MaintenanceEnvironment = AuthEnvironment & { MAINTENANCE_ENABLED?: string }
type WriteKind = 'admin-member' | 'admin-attendance' | 'kiosk-attendance'
const UUID_PATTERN = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu
type Status =
  { state: 'open' } | { state: 'maintenance'; operation: string } | { state: 'checking' }

const queryState = 'SELECT phase, operation_id FROM production_maintenance WHERE id = 1'
const admitWrite = `
  INSERT INTO production_maintenance_requests (id, kind, receipt_key, correlation)
  SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM production_maintenance WHERE id = 1 AND phase = 'open')
  RETURNING id
`

function primarySession(database: D1Database | undefined) {
  try {
    return database?.withSession('first-primary')
  } catch {
    return
  }
}

async function statusOf(database: D1DatabaseSession | undefined): Promise<Status> {
  try {
    const row = await database
      ?.prepare(queryState)
      .first<{ phase: string; operation_id: string | null }>()
    if (row?.phase === 'open') return { state: 'open' }
    if (row?.operation_id) return { state: 'maintenance', operation: row.operation_id }
  } catch {
    return { state: 'checking' }
  }
  return { state: 'checking' }
}

function json(body: object, status: number) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

function blocked(state: 'maintenance' | 'checking') {
  const message = state === 'maintenance' ? MAINTENANCE_MESSAGE : MAINTENANCE_CHECKING_MESSAGE
  return json({ code: MAINTENANCE_CODES[state], message }, 503)
}

function trackedWrite(request: Request, path: string): WriteKind | undefined {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method)) return
  if (path === '/api/kiosk/check-ins') return 'kiosk-attendance'
  if (/^\/api\/admin\/dojos\/[^/]+\/(?:members\/[^/]+\/)?attendances(?:\/|$)/u.test(path)) {
    return 'admin-attendance'
  }
  if (/^\/api\/admin\/dojos\/[^/]+\/members(?:\/|$)/u.test(path)) return 'admin-member'
}

async function receiptCorrelation(
  request: Request,
  environment: MaintenanceEnvironment,
  kind: WriteKind,
) {
  const key = request.headers.get('Idempotency-Key')
  if (!key || !IDEMPOTENCY_KEY_PATTERN.test(key)) return
  try {
    const cookie = kind === 'kiosk-attendance' ? DEVICE_COOKIE : SESSION_COOKIE
    const credential = readAuthCookie(request, cookie, authConfiguration(environment))
    if (!credential) return
    return {
      key: UUID_PATTERN.test(key) ? key : null,
      value: await credentialHash(JSON.stringify([request.method, request.url, credential, key])),
    }
  } catch {
    return
  }
}

async function recordOutcome(
  database: D1DatabaseSession,
  requestId: string,
  status: number,
  correlation?: string,
) {
  try {
    if (status >= 500) {
      await database.batch([
        database
          .prepare(
            "DELETE FROM production_maintenance_requests WHERE id = ? AND outcome = 'verified'",
          )
          .bind(requestId),
        database
          .prepare("UPDATE production_maintenance_requests SET outcome = 'unknown' WHERE id = ?")
          .bind(requestId),
      ])
      return
    }
    const complete = database
      .prepare('DELETE FROM production_maintenance_requests WHERE id = ?')
      .bind(requestId)
    if (!correlation || status >= 300) {
      await complete.run()
      return
    }

    // A successful identical-key response confirms the outcome of earlier attempts.
    await database.batch([
      complete,
      database
        .prepare(
          "DELETE FROM production_maintenance_requests WHERE correlation = ? AND outcome = 'unknown'",
        )
        .bind(correlation),
      database
        .prepare(
          "UPDATE production_maintenance_requests SET outcome = 'verified' WHERE correlation = ? AND outcome = 'running'",
        )
        .bind(correlation),
    ])
  } catch {
    console.error('Maintenance admission completion failed.')
  }
}

async function dispatchWrite(
  request: Request,
  environment: MaintenanceEnvironment,
  database: D1DatabaseSession,
  kind: WriteKind,
  dispatch: () => Promise<Response>,
) {
  const requestId = crypto.randomUUID()
  const receipt = await receiptCorrelation(request, environment, kind)
  try {
    const admitted = await database
      .prepare(admitWrite)
      .bind(requestId, kind, receipt?.key ?? null, receipt?.value ?? null)
      .first()
    if (!admitted) {
      const status = await statusOf(database)
      return blocked(status.state === 'maintenance' ? 'maintenance' : 'checking')
    }
  } catch {
    return blocked('checking')
  }

  try {
    const response = await dispatch()
    await recordOutcome(database, requestId, response.status, receipt?.value)
    return response
  } catch (error) {
    await recordOutcome(database, requestId, 500)
    throw error
  }
}

/** 업무 디스패치 전에 공통 점검 상태를 확인하고 저장의 수락 시점과 확정 결과를 기록한다. */
export async function maintenanceGate(
  request: Request,
  environment: MaintenanceEnvironment,
  dispatch: () => Promise<Response>,
  waitUntil?: ExecutionContext['waitUntil'],
) {
  const { pathname } = new URL(request.url)
  const enabled = environment.APP_ENV === 'production' || environment.MAINTENANCE_ENABLED === 'true'
  if (pathname === MAINTENANCE_PATH) {
    if (request.method !== 'GET') {
      return new Response(null, {
        status: 405,
        headers: { Allow: 'GET', 'Cache-Control': 'no-store' },
      })
    }
    if (!enabled) return json({ state: 'open', monitor: false }, 200)
    const status = await statusOf(primarySession(environment.DB))
    return json(
      { protocol: MAINTENANCE_PROTOCOL, ...status },
      status.state === 'checking' ? 503 : 200,
    )
  }
  if (!enabled || !/^\/api\/(admin|kiosk|preview)(?:\/|$)/u.test(pathname)) return dispatch()

  const database = primarySession(environment.DB)
  if (!database) return blocked('checking')
  const kind = trackedWrite(request, pathname)
  if (!kind) {
    const status = await statusOf(database)
    if (status.state !== 'open') return blocked(status.state)
    return dispatch()
  }

  const response = dispatchWrite(request, environment, database, kind, dispatch)
  // An admitted save must keep running when the browser switches away from its form.
  waitUntil?.(response.then(() => undefined).catch(() => undefined))
  return response
}
