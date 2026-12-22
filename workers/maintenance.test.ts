import { readFile } from 'node:fs/promises'
import { URL } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { maintenanceGate } from './maintenance.ts'
import worker from './index.ts'

const migration = new URL('../migrations/0021_production_maintenance.sql', import.meta.url)
const operation = 'ea961807-3592-46ea-9da9-04795a852a2e'
const request = (path: string, method = 'GET') => new Request(`http://localhost${path}`, { method })

describe('maintenance request boundary on local D1', () => {
  let database: D1Database
  let dispose: () => Promise<void>
  beforeAll(async () => {
    const platform = await getPlatformProxy<{ DB: D1Database }>({
      environment: 'test',
      persist: false,
    })
    database = platform.env.DB
    dispose = platform.dispose
    const sql = await readFile(migration, 'utf8')
    await database.batch(
      sql
        .split(';')
        .map((statement) => statement.trim())
        .filter(Boolean)
        .map((statement) => database.prepare(statement)),
    )
  })
  afterAll(async () => dispose?.())
  afterEach(async () => {
    await database.batch([
      database.prepare('DELETE FROM production_maintenance_requests'),
      database.prepare(
        "UPDATE production_maintenance SET phase = 'open', operation_id = NULL, workflow_run = NULL WHERE id = 1",
      ),
    ])
  })

  it('all branches reject reads and writes while the status endpoint proves the active operation', async () => {
    const environment = { DB: database, APP_ENV: 'test', MAINTENANCE_ENABLED: 'true' }
    await database
      .prepare(
        "UPDATE production_maintenance SET phase = 'running', operation_id = ?, workflow_run = '123' WHERE id = 1",
      )
      .bind(operation)
      .run()

    const status = await worker.fetch(request('/api/runtime/maintenance'), environment)
    expect(status.headers.get('Cache-Control')).toBe('no-store')
    expect(await status.json()).toEqual({ state: 'maintenance', protocol: 1, operation })
    for (const [path, method] of [
      ['/api/admin/dojos/rouge-suwon/members', 'GET'],
      ['/api/admin/dojos/10thplanet-seongnam/members/fixture/purchases', 'POST'],
      ['/api/admin/dojos/rouge-gwangju/dashboard', 'GET'],
      ['/api/kiosk/member-lookups', 'POST'],
      ['/api/kiosk/check-ins', 'POST'],
      ['/api/preview/branches/rouge-suwon', 'GET'],
    ]) {
      const response = await worker.fetch(request(path, method), environment)
      expect(response.status).toBe(503)
      expect(await response.json()).toMatchObject({ code: 'SERVICE_MAINTENANCE' })
    }
    expect(
      await database
        .prepare('SELECT COUNT(*) AS pending FROM production_maintenance_requests')
        .first('pending'),
    ).toBe(0)
  })

  it('drain tracks a request accepted before closure and retains unknown results', async () => {
    const environment = { DB: database, APP_ENV: 'test', MAINTENANCE_ENABLED: 'true' }
    let resolveWrite: (value: Response) => void = () => undefined
    let resolveEntered: () => void = () => undefined
    const heldWrite = new Promise<Response>((resolve) => {
      resolveWrite = resolve
    })
    const entered = new Promise<void>((resolve) => {
      resolveEntered = resolve
    })
    const pending = () =>
      database
        .prepare('SELECT COUNT(*) AS pending FROM production_maintenance_requests')
        .first('pending')
    const first = maintenanceGate(request('/api/kiosk/check-ins', 'POST'), environment, () => {
      resolveEntered()
      return heldWrite
    })
    await entered
    expect(await pending()).toBe(1)
    await database
      .prepare(
        "UPDATE production_maintenance SET phase = 'running', operation_id = ?, workflow_run = '123' WHERE id = 1",
      )
      .bind(operation)
      .run()
    const rejected = await maintenanceGate(
      request('/api/kiosk/check-ins', 'POST'),
      environment,
      async () => {
        throw new Error('A post-admission request must not run.')
      },
    )
    expect(rejected.status).toBe(503)
    resolveWrite(new Response(null, { status: 201 }))
    expect((await first).status).toBe(201)
    expect(await pending()).toBe(0)

    await database
      .prepare(
        "UPDATE production_maintenance SET phase = 'open', operation_id = NULL, workflow_run = NULL WHERE id = 1",
      )
      .run()
    await maintenanceGate(
      request('/api/admin/dojos/rouge-suwon/members/synthetic/purchases', 'POST'),
      environment,
      async () => new Response(null, { status: 500 }),
    )
    expect(await pending()).toBe(1)
  })

  it.each([
    ['6240264f-73de-4b45-950b-71b2c12cdf45', '6240264f-73de-4b45-950b-71b2c12cdf45'],
    ['synthetic-valid-non-uuid-receipt', null],
  ])(
    'clears an uncertain write only when the same authenticated request key confirms %s',
    async (key, storedKey) => {
      const environment = {
        DB: database,
        APP_ENV: 'test',
        MAINTENANCE_ENABLED: 'true',
        AUTH_ENABLED: 'true',
        AUTH_ORIGIN: 'http://localhost',
        GOOGLE_CLIENT_ID: 'synthetic-client',
      }
      const attendance = (credential: string) =>
        new Request('http://localhost/api/kiosk/check-ins?branchId=rouge-suwon', {
          method: 'POST',
          headers: { Cookie: `bjj_kiosk=${credential}`, 'Idempotency-Key': key },
        })
      const pending = () =>
        database.prepare('SELECT receipt_key, outcome FROM production_maintenance_requests').all()
      const sameDevice = attendance('a'.repeat(43))
      await maintenanceGate(
        sameDevice,
        environment,
        async () => new Response(null, { status: 503 }),
      )
      expect((await pending()).results).toEqual([{ receipt_key: storedKey, outcome: 'unknown' }])
      await maintenanceGate(
        attendance('b'.repeat(43)),
        environment,
        async () => new Response(null, { status: 200 }),
      )
      expect((await pending()).results).toHaveLength(1)
      await maintenanceGate(
        sameDevice,
        environment,
        async () => new Response(null, { status: 200 }),
      )
      expect((await pending()).results).toEqual([])
      await maintenanceGate(
        request('/api/kiosk/member-lookups', 'POST'),
        environment,
        async () => new Response(null, { status: 503 }),
      )
      expect((await pending()).results).toEqual([])
    },
  )

  it('fails closed when the production state is unavailable and preserves test-only mode', async () => {
    const operationStatus = request('/api/runtime/maintenance')
    const missingDatabase = { APP_ENV: 'production' }
    const result = await worker.fetch(operationStatus, missingDatabase)
    expect(result.status).toBe(503)
    expect(await result.json()).toMatchObject({ state: 'checking' })
    const query = await worker.fetch(request('/api/admin/auth/config'), missingDatabase)
    expect(query.status).toBe(503)
    expect(await query.json()).toMatchObject({ code: 'SERVICE_STATUS_UNAVAILABLE' })
    expect(await (await worker.fetch(operationStatus, { APP_ENV: 'test' })).json()).toEqual({
      state: 'open',
      monitor: false,
    })
  })
})
