import { readFile, readdir } from 'node:fs/promises'
import { URL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { getPlatformProxy, unstable_splitSqlQuery } from 'wrangler'
import { todayInSeoul } from '../src/domain/membership.ts'
import { parseKioskLookup } from '../src/domain/kioskLookup.ts'
import { kioskAttendanceResponse } from './attendance/router.ts'
import { sessionCsrf } from './auth/access.ts'
import { randomCredential } from './auth/http.ts'
import { createAdminSessionStore } from './auth/sessions.ts'
import { rotateDeviceCredential } from './devices/credentials.ts'
import { createDeviceStore } from './devices/store.ts'
import worker from './index.ts'
import { maintenanceGate } from './maintenance.ts'
import { createMemberRegistrationStore } from './members/registration.ts'
import { memberManagementResponse } from './members/router.ts'
import { createProductStore } from './products/store.ts'

it('drains admitted purchase and check-in on D1 and leaves their final receipts intact', async () => {
  const platform = await getPlatformProxy<{ DB: D1Database }>({
    environment: 'test',
    persist: false,
  })
  try {
    const database = platform.env.DB
    const migrations = new URL('../migrations/', import.meta.url)
    for (const name of (await readdir(migrations))
      .filter((entry) => entry.endsWith('.sql'))
      .sort()) {
      const sql = await readFile(new URL(name, migrations), 'utf8')
      await database.batch(
        unstable_splitSqlQuery(sql).map((statement) => database.prepare(statement)),
      )
    }

    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-07T03:00:00.000Z'))
    const now = new Date().toISOString()
    const today = todayInSeoul()
    const branchId = 'maintenance-fixture-gym'
    const origin = 'http://localhost'
    const adminId = 'maintenance-fixture-admin'
    await database.batch([
      database
        .prepare(
          'INSERT INTO dojos (id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .bind(branchId, branchId, '가상 지점', now, now),
      database
        .prepare(
          "INSERT INTO admins (id, google_sub, role, created_at, updated_at) VALUES (?, ?, 'branch_admin', ?, ?)",
        )
        .bind(adminId, adminId, now, now),
      database
        .prepare(
          'INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at) VALUES (?, ?, ?)',
        )
        .bind(adminId, branchId, now),
    ])
    const { credential: adminCredential } = await createAdminSessionStore(database).issue(
      adminId,
      now,
    )
    const actor = { adminId, credential: adminCredential, version: 1 }
    const member = await createMemberRegistrationStore(database).register(
      actor,
      branchId,
      { name: '홍길동', phone: '01000004321', registeredDate: today, note: '' },
      crypto.randomUUID(),
      now,
    )
    const product = await createProductStore(database).create(
      actor,
      branchId,
      {
        name: '가상 1개월권',
        type: 'months',
        durationMonths: 1,
        weeklyAttendanceDays: 3,
        salesTerms: '',
        isActive: true,
      },
      crypto.randomUUID(),
      now,
    )

    const environment = {
      DB: database,
      APP_ENV: 'test',
      TEST_TODAY: today,
      MAINTENANCE_ENABLED: 'true',
      AUTH_ENABLED: 'true',
      AUTH_ORIGIN: origin,
      GOOGLE_CLIENT_ID: 'synthetic-client',
    }
    const countPending = () =>
      database
        .prepare('SELECT COUNT(*) AS total FROM production_maintenance_requests')
        .first('total')
    const applyMaintenance = () =>
      database
        .prepare(
          "UPDATE production_maintenance SET phase = 'running', operation_id = ?, workflow_run = '100' WHERE id = 1",
        )
        .bind(crypto.randomUUID())
        .run()
    const reopen = () =>
      database
        .prepare(
          "UPDATE production_maintenance SET phase = 'open', operation_id = NULL, workflow_run = NULL WHERE id = 1",
        )
        .run()
    async function holdWhileClosing(request: Request, dispatch: () => Promise<Response>) {
      let signalAdmission: () => void = () => undefined
      const admitted = new Promise<void>((resolve) => {
        signalAdmission = resolve
      })
      let resume: () => void = () => undefined
      const waiting = new Promise<void>((resolve) => {
        resume = resolve
      })
      const saved = maintenanceGate(request, environment, async () => {
        signalAdmission()
        await waiting
        return dispatch()
      })
      try {
        await Promise.race([
          admitted,
          saved.then(() => Promise.reject(new Error('Storage request was not admitted.'))),
        ])
        await applyMaintenance()
        expect(await countPending()).toBe(1)
        expect((await worker.fetch(request.clone(), environment)).status).toBe(503)
      } finally {
        resume()
      }
      expect((await saved).status).toBe(200)
      expect(await countPending()).toBe(0)
    }
    const purchase = new Request(
      `${origin}/api/admin/dojos/${branchId}/members/${member.id}/purchases`,
      {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: `bjj_admin=${adminCredential}`,
          'X-CSRF-Token': await sessionCsrf(adminCredential),
          'X-Bjj-Request': '1',
          'X-Bjj-Admin-Version': '1',
          'Content-Type': 'application/json',
          'X-Bjj-Product-Terms': '1',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify({
          memberVersion: member.version,
          periodId: null,
          periodVersion: null,
          productId: product.targetId,
          productVersion: 1,
          method: 'cash',
          note: '',
          expectedToday: today,
          actualPaidDate: today,
          termsConfirmed: true,
        }),
      },
    )
    await holdWhileClosing(purchase, () =>
      memberManagementResponse(purchase, environment, { now: () => new Date(now) }),
    )
    expect(await database.prepare('SELECT COUNT(*) AS total FROM payments').first('total')).toBe(1)
    await reopen()

    const device = await createDeviceStore(database).register(
      actor,
      branchId,
      { name: '가상 기기' },
      crypto.randomUUID(),
      now,
    )
    const credential = randomCredential()
    await rotateDeviceCredential(
      database,
      actor,
      branchId,
      device.targetId,
      { version: 1, credential },
      crypto.randomUUID(),
      now,
    )
    const kioskRequest = (path: string, body: object) =>
      new Request(`${origin}/api/kiosk/${path}?branchId=${branchId}`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: `bjj_kiosk=${credential}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': crypto.randomUUID(),
        },
        body: JSON.stringify(body),
      })
    const lookup = await worker.fetch(
      kioskRequest('member-lookups', { lastFour: '4321' }),
      environment,
    )
    expect(lookup.status).toBe(200)
    const located = parseKioskLookup(await lookup.json())
    if (located.outcome !== 'choose' || located.candidates.length !== 1) {
      throw new Error('Expected a single synthetic member.')
    }
    const attendance = kioskRequest('check-ins', {
      selectionToken: located.candidates[0].selectionToken,
    })
    await holdWhileClosing(attendance, () => kioskAttendanceResponse(attendance, environment, now))
    expect(await database.prepare('SELECT COUNT(*) AS total FROM attendances').first('total')).toBe(
      1,
    )
  } finally {
    vi.useRealTimers()
    await platform.dispose()
  }
}, 20_000)
