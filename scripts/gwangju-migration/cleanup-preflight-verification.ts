import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  compareCleanupInventory,
  observeCleanupInventory,
  type CleanupInventory,
} from './cleanup-preflight.ts'
import { applyGwangjuMigration } from './apply.ts'
import { syntheticInput } from './synthetic.ts'
import { syntheticApproval } from './synthetic-approval.ts'
import type { D1Database } from '@cloudflare/workers-types'
import { createAdminSessionStore } from '../../workers/auth/sessions.ts'
import { createMemberRegistrationStore } from '../../workers/members/registration.ts'
import { createMembershipPurchaseStore } from '../../workers/memberships/purchases.ts'
import { createProductStore } from '../../workers/products/store.ts'
import { createAdminAttendanceStore } from '../../workers/attendance/admin-store.ts'
import {
  createLocalBackupTarget,
  exportLocalBackup,
  readDatabaseSnapshot,
  restoreLocalBackup,
  runLocalBackupCommand,
  verifyDatabaseIntegrity,
  withLocalBackupDatabase,
} from '../database/local-backup.ts'

const now = '2026-10-07T00:00:00.000Z'
const requested = {
  members: ['test-member'],
  membership_products: ['test-product-one', 'test-product-two'],
  membership_periods: ['test-period'],
  membership_purchases: ['test-purchase'],
  payments: ['test-payment'],
  membership_period_changes: ['test-change'],
  attendances: ['test-attendance'],
}

// Fixed synthetic approval, independent of the observed database and snapshot hash.
const approvedRows: CleanupInventory['rows'] = {
  members: [
    {
      id: 'test-member',
      // 예약 기간 ID와 전환 날짜가 모두 null인 합성 회원 원본이다.
      rowHash: '5678508b8e79164f20d70a0efdeb9a7bd15d588a1782ebf7491b0e5de4d07203',
    },
  ],
  membership_products: [
    {
      id: 'test-product-one',
      rowHash: '7aec980238e2b9de29aa314127933959271799b96a2715641cc412f30c830140',
    },
    {
      id: 'test-product-two',
      rowHash: '267496fa2f064711126208974f9241c7d67f67ae1b46e74c272f2a18d740061f',
    },
  ],
  membership_periods: [
    {
      id: 'test-period',
      // 이관 기간의 소진일과 주 출석 집계 기준일은 모두 null이다.
      rowHash: '3002058d6caa1a6c349aae5f482b73787067d925a024a475a3d325d6a97b4eb7',
    },
  ],
  membership_purchases: [
    {
      id: 'test-purchase',
      rowHash: '1234eae16b6dfddd5f664b12400afd2340c899edfb5070ffa608bad1ebec7839',
    },
  ],
  payments: [
    {
      id: 'test-payment',
      rowHash: '198f87a039dfd2c2032d166e47751b6b68e5b028944f4ecb356be10c26bec697',
    },
  ],
  membership_period_changes: [
    {
      id: 'test-change',
      rowHash: '58672b569a80ce38e19bdb038c3f834e8d3f3777284557fec61bb5cd9419ee75',
    },
  ],
  attendances: [
    {
      id: 'test-attendance',
      rowHash: '49f66fb4a9ad836cd4e47fd466eab558f65c0d004eca9e7002107c6264c22a86',
    },
  ],
}

/** 자체 생성한 합성 로컬 D1에서만 정리·이관과 실패 복구를 검증한다. */
export async function verifyCleanupPreflight(directory: string) {
  const reference = await createLocalBackupTarget(join(directory, 'cleanup-reference'))
  await runLocalBackupCommand(reference, ['migrations', 'apply', 'DB'])
  const referenceSchema = (
    await withLocalBackupDatabase(reference, readDatabaseSnapshot)
  ).schema.filter((row) => !row.name.startsWith('sqlite_'))
  const expectedSchemaHash = createHash('sha256')
    .update(JSON.stringify(referenceSchema))
    .digest('hex')
  const source = await createLocalBackupTarget(join(directory, 'cleanup-source'))
  const copy = await createLocalBackupTarget(join(directory, 'cleanup-copy'))
  await runLocalBackupCommand(source, ['migrations', 'apply', 'DB'])
  let approval: CleanupInventory
  const original = await withLocalBackupDatabase(source, async (db) => {
    await db.batch([
      db
        .prepare(
          "INSERT INTO dojos(id,slug,name,created_at,updated_at) VALUES ('rouge-gwangju','gwangju','가상 광주',?,?)",
        )
        .bind(now, now),
      db
        .prepare(
          "INSERT INTO admins(id,google_sub,role,created_at,updated_at) VALUES ('synthetic-admin','synthetic-sub','super_admin',?,?)",
        )
        .bind(now, now),
      db
        .prepare(
          "INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES ('test-member','rouge-gwangju','가상 회원','01000000001','0001','2026-01-01',?,?)",
        )
        .bind(now, now),
      db
        .prepare(
          "INSERT INTO membership_products(id,dojo_id,name,duration_months,created_at,updated_at) VALUES ('test-product-one','rouge-gwangju','가상 상품 1',1,?,?),('test-product-two','rouge-gwangju','가상 상품 2',1,?,?)",
        )
        .bind(now, now, now, now),
      db
        .prepare(
          "INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,created_at,updated_at) VALUES ('test-period','rouge-gwangju','test-member','2026-01-01','2026-12-31',?,?)",
        )
        .bind(now, now),
      db.prepare("UPDATE members SET current_period_id='test-period' WHERE id='test-member'"),
      db
        .prepare(
          `INSERT INTO membership_purchases(id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at)
        VALUES ('test-purchase','rouge-gwangju','test-member','test-period','test-product-one','가상 상품 1',1,'{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"가상 조건"}','2026-01-01','2026-12-31','synthetic-admin',?,?)`,
        )
        .bind(now, now),
      db
        .prepare(
          `INSERT INTO payments(id,dojo_id,member_id,period_id,purchase_id,method,paid_at,created_by_admin_id,created_at)
           VALUES ('test-payment','rouge-gwangju','test-member','test-period','test-purchase','cash',?,'synthetic-admin',?)`,
        )
        .bind(now, now),
      db
        .prepare(
          `INSERT INTO membership_period_changes(id,dojo_id,member_id,period_id,purchase_id,kind,after_start_date,after_end_date,after_status,duration_months,created_by_admin_id,created_at)
           VALUES ('test-change','rouge-gwangju','test-member','test-period','test-purchase','registration','2026-01-01','2026-12-31','active',1,'synthetic-admin',?)`,
        )
        .bind(now),
      db
        .prepare(
          `INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at,contract_period_id,contract_product_id,contract_type,weekly_attendance_days,attended_week_days)
        VALUES ('test-attendance','rouge-gwangju','test-member','2026-10-07',?,'admin','synthetic-admin','가상 출석',?,'test-period','test-product-one','months',7,1)`,
        )
        .bind(now, now),
    ])
    await db.batch([
      db
        .prepare(
          "INSERT INTO dojos(id,slug,name,created_at,updated_at) VALUES ('rouge-suwon','suwon','가상 보호 지점',?,?)",
        )
        .bind(now, now),
      db
        .prepare(
          "INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES ('protected-member','rouge-suwon','보호 회원','01000000000','0000','2026-01-01',?,?)",
        )
        .bind(now, now),
    ])
    await db.batch([
      db
        .prepare(
          "INSERT INTO kiosk_devices(id,dojo_id,name,credential_hash,created_by_admin_id,created_at,credential_expires_at) VALUES ('protected-device','rouge-suwon','가상 기기','synthetic-device-hash','synthetic-admin',?,'2027-01-01T00:00:00.000Z')",
        )
        .bind(now),
      db
        .prepare(
          "INSERT INTO audit_logs(id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,after_json,created_at) VALUES ('other-audit','rouge-suwon','protected-member','synthetic-admin','fixture','member','protected-member','{}',?)",
        )
        .bind(now),
    ])
    await createAdminSessionStore(db).issue('synthetic-admin', now)
    await verifyDatabaseIntegrity(db)
    const observation = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(observation?.safe)
    assert.deepEqual(observation.inventory.rows, approvedRows)
    approval = {
      snapshotHash: observation.inventory.snapshotHash,
      rows: structuredClone(approvedRows),
    }
    return readDatabaseSnapshot(db)
  })
  const path = join(directory, 'cleanup-backup', 'snapshot.sql')
  const digest = await exportLocalBackup(source, path)
  await restoreLocalBackup(source, copy, path, digest)
  await withLocalBackupDatabase(copy, async (db) => {
    await verifyDatabaseIntegrity(db)
    assert.deepEqual(await readDatabaseSnapshot(db), original)
    // A changed relation is present before the first observation of this copy.
    await db
      .prepare(
        "UPDATE membership_purchases SET product_id='test-product-two' WHERE id='test-purchase'",
      )
      .run()
    const firstObservation = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(firstObservation)
    assert.equal(
      await compareCleanupInventory(
        db,
        {
          snapshotHash: firstObservation.inventory.snapshotHash,
          rows: structuredClone(approvedRows),
        },
        expectedSchemaHash,
      ),
      false,
    )
    await db
      .prepare(
        "UPDATE membership_purchases SET product_id='test-product-one' WHERE id='test-purchase'",
      )
      .run()
    assert.deepEqual(await readDatabaseSnapshot(db), original)
    const observation = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(observation?.safe)
    assert.equal(await compareCleanupInventory(db, observation.inventory, expectedSchemaHash), true)
    const unchanged = await readDatabaseSnapshot(db)
    const swapped = structuredClone(observation.inventory)
    swapped.rows.membership_products[0].id = 'test-product-bad'
    assert.equal(await compareCleanupInventory(db, swapped, expectedSchemaHash), false)
    const swappedHashes = structuredClone(observation.inventory)
    ;[
      swappedHashes.rows.membership_products[0].rowHash,
      swappedHashes.rows.membership_products[1].rowHash,
    ] = [
      swappedHashes.rows.membership_products[1].rowHash,
      swappedHashes.rows.membership_products[0].rowHash,
    ]
    assert.equal(await compareCleanupInventory(db, swappedHashes, expectedSchemaHash), false)
    assert.deepEqual(await readDatabaseSnapshot(db), unchanged)
    await db
      .prepare(
        "UPDATE membership_purchases SET product_id='test-product-two' WHERE id='test-purchase'",
      )
      .run()
    const changed = await readDatabaseSnapshot(db)
    assert.equal(
      changed.tables.find((table) => table.name === 'membership_purchases')?.rows,
      unchanged.tables.find((table) => table.name === 'membership_purchases')?.rows,
    )
    assert.equal(
      await compareCleanupInventory(db, observation.inventory, expectedSchemaHash),
      false,
    )
    const changedObservation = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(changedObservation)
    // Even if this was the first observation, a refreshed snapshot cannot approve a changed row.
    const refreshedSnapshot = {
      ...approval,
      snapshotHash: changedObservation.inventory.snapshotHash,
    }
    assert.equal(await compareCleanupInventory(db, refreshedSnapshot, expectedSchemaHash), false)
    assert.deepEqual(await readDatabaseSnapshot(db), changed)
    await db
      .prepare(
        "UPDATE membership_purchases SET product_id='test-product-one' WHERE id='test-purchase'",
      )
      .run()
    assert.deepEqual(await readDatabaseSnapshot(db), unchanged)
    assert.equal(await compareCleanupInventory(db, observation.inventory, expectedSchemaHash), true)
    await db
      .prepare(
        "INSERT INTO audit_logs(id,actor_admin_id,operation,target_type,target_id,after_json,created_at) VALUES ('protected-audit','synthetic-admin','fixture','other','other',?,?)",
      )
      .bind(JSON.stringify({ nested: ['test-purchase'] }), now)
      .run()
    const protectedObservation = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(protectedObservation)
    assert.equal(protectedObservation.safe, false)
    assert.equal(
      await compareCleanupInventory(db, protectedObservation.inventory, expectedSchemaHash),
      false,
    )
    await db.prepare("DELETE FROM audit_logs WHERE id='protected-audit'").run()
    await db
      .prepare(
        "INSERT INTO idempotency_requests(id,dojo_id,requester_admin_id,idempotency_key,request_hash,response_status,response_json,created_at,expires_at) VALUES ('protected-key','rouge-gwangju','synthetic-admin','protected-key','hash',200,?,?,?)",
      )
      .bind(JSON.stringify({ nested: ['test-payment'] }), now, '2027-01-01T00:00:00.000Z')
      .run()
    const idem = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(idem && !idem.safe)
    assert.equal(await compareCleanupInventory(db, idem.inventory, expectedSchemaHash), false)
    await db.prepare("DELETE FROM idempotency_requests WHERE id='protected-key'").run()
    await db
      .prepare(
        `INSERT INTO payment_date_corrections
         (id,dojo_id,payment_id,sequence,before_date,after_date,reason,created_by_admin_id,created_at)
         VALUES ('payment-protected-correction','rouge-gwangju','test-payment',1,NULL,'2026-10-07','가상 수납일 확인','synthetic-admin',?)`,
      )
      .bind(now)
      .run()
    const corrected = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(corrected && !corrected.safe)
    assert.equal(await compareCleanupInventory(db, corrected.inventory, expectedSchemaHash), false)
    await db
      .prepare("DELETE FROM payment_date_corrections WHERE id='payment-protected-correction'")
      .run()
    await db
      .prepare(
        `INSERT INTO attendances(id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at,contract_period_id,contract_product_id,contract_type,weekly_attendance_days,attended_week_days)
      VALUES ('other-attendance','rouge-suwon','protected-member','2026-10-07',?,'admin','synthetic-admin','합성 참조',?,'test-period','test-product-one','months',7,1)`,
      )
      .bind(now, now)
      .run()
    const crossBranch = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(crossBranch && !crossBranch.safe)
    assert.equal(
      await compareCleanupInventory(db, crossBranch.inventory, expectedSchemaHash),
      false,
    )
    await db.prepare("DELETE FROM attendances WHERE id='other-attendance'").run()
    await db
      .prepare("UPDATE attendances SET contract_receipt_json=? WHERE id='test-attendance'")
      .bind(JSON.stringify({ nested: ['test-product-two'] }))
      .run()
    const receipt = await observeCleanupInventory(db, requested, expectedSchemaHash)
    assert(receipt && !receipt.safe)
    assert.equal(await compareCleanupInventory(db, receipt.inventory, expectedSchemaHash), false)
    await db
      .prepare("UPDATE attendances SET contract_receipt_json=NULL WHERE id='test-attendance'")
      .run()
    assert.deepEqual(await readDatabaseSnapshot(db), unchanged)
    await db.prepare('DROP TABLE kiosk_selection_tokens').run()
    assert.equal(await observeCleanupInventory(db, requested, expectedSchemaHash), null)
  })
  // Only newly created local copies are passed to the private destructive rehearsal.
  async function restored(name: string) {
    const target = await createLocalBackupTarget(join(directory, name))
    await restoreLocalBackup(source, target, path, digest)
    await withLocalBackupDatabase(target, async (db) => {
      await verifyDatabaseIntegrity(db)
      assert.deepEqual(await readDatabaseSnapshot(db), original)
    })
    return target
  }
  const ordered = [
    'payments',
    'membership_period_changes',
    'attendances',
    'membership_purchases',
    'membership_periods',
    'members',
    'membership_products',
  ] as const
  async function cleanup(db: D1Database, failure?: 'sql-error' | 'zero-row') {
    assert.equal(await compareCleanupInventory(db, approval, expectedSchemaHash), true)
    const session = db.withSession('first-primary')
    const statements = [
      ...approval.rows.members.map(({ id }) =>
        session
          .prepare('UPDATE members SET current_period_id=NULL WHERE dojo_id=? AND id=?')
          .bind('rouge-gwangju', id),
      ),
      ...ordered.flatMap((table) =>
        approval.rows[table].map(({ id }) => {
          const deleteId = failure === 'zero-row' && id === 'test-product-two' ? '' : id
          return session
            .prepare(`DELETE FROM "${table}" WHERE dojo_id=? AND id=?`)
            .bind('rouge-gwangju', deleteId)
        }),
      ),
    ]
    if (failure === 'sql-error')
      statements.push(session.prepare('SELECT abs(-9223372036854775808)'))
    const results = await session.batch(statements)
    assert.equal(results.length, statements.length)
    assert(
      results.every((result) => result.success && result.meta.changes === 1),
      '승인 목록과 정리 행 수가 일치하지 않습니다.',
    )
  }
  async function allRows(db: D1Database) {
    const snap = await readDatabaseSnapshot(db)
    const rows: Record<string, string[]> = {}
    for (const table of snap.tables) {
      const data = await db.prepare(`SELECT * FROM "${table.name}"`).all<Record<string, unknown>>()
      rows[table.name] = data.results
        .map((row) =>
          JSON.stringify(
            Object.fromEntries(Object.entries(row).sort(([a], [b]) => a.localeCompare(b))),
          ),
        )
        .sort()
    }
    return rows
  }
  function expectedAfterCleanup(rows: Record<string, string[]>, retainedId?: string) {
    const expected = { ...rows }
    for (const table of ordered) {
      const ids = new Set(approval.rows[table].map((item) => item.id))
      expected[table] = rows[table].filter((row) => {
        const { id } = JSON.parse(row)
        return id === retainedId || !ids.has(id)
      })
    }
    return expected
  }
  const failedCopy = await restored('cleanup-failed-copy')
  await withLocalBackupDatabase(failedCopy, async (db) => {
    await assert.rejects(cleanup(db, 'sql-error'))
    assert.deepEqual(await readDatabaseSnapshot(db), original, 'batch 오류는 정리 전체를 롤백한다')
    await verifyDatabaseIntegrity(db)
  })
  await rm(failedCopy.directory, { recursive: true, force: true })
  const partialCopy = await restored('cleanup-zero-row-copy')
  await withLocalBackupDatabase(partialCopy, async (db) => {
    const before = await allRows(db)
    await assert.rejects(cleanup(db, 'zero-row'), /승인 목록과 정리 행 수/)
    await verifyDatabaseIntegrity(db)
    assert.deepEqual(await allRows(db), expectedAfterCleanup(before, 'test-product-two'))
    await assert.rejects(cleanup(db), '일부 정리된 사본에서 재실행하면 거절한다')
  })
  await rm(partialCopy.directory, { recursive: true, force: true })
  const importedFailure = await restored('cleanup-import-failure')
  await withLocalBackupDatabase(importedFailure, async (db) => {
    await cleanup(db)
    await assert.rejects(
      applyGwangjuMigration(
        db,
        syntheticInput(),
        'bad-run',
        'missing-admin',
        now,
        syntheticApproval(),
      ),
    )
  })
  await rm(importedFailure.directory, { recursive: true, force: true })
  const unknownCopy = await restored('cleanup-unknown-copy')
  await withLocalBackupDatabase(unknownCopy, async (db) => {
    await assert.rejects(async () => {
      await cleanup(db)
      throw new Error('합성 커밋 후 응답 유실')
    }, /응답 유실/)
  })
  await rm(unknownCopy.directory, { recursive: true, force: true })
  // Never retry a failed or unknown copy: create and verify a fresh restoration.
  const successfulCopy = await restored('cleanup-success-copy')
  await withLocalBackupDatabase(successfulCopy, async (db) => {
    const before = await allRows(db)
    const expected = expectedAfterCleanup(before)
    await cleanup(db)
    await verifyDatabaseIntegrity(db)
    assert.deepEqual(await allRows(db), expected, '승인 행 외 전체 행 보존')
    await assert.rejects(cleanup(db), '정리 재실행은 거절')
    await applyGwangjuMigration(
      db,
      syntheticInput(),
      'synthetic-cleanup-run',
      'synthetic-admin',
      now,
      syntheticApproval(),
    )
    await verifyDatabaseIntegrity(db)
    const after = await allRows(db)
    const allowedAdditions: Record<string, number> = {
      members: 318,
      membership_products: 19,
      membership_periods: 318,
      membership_purchases: 306,
      gwangju_import_runs: 1,
      gwangju_import_contracts: 318,
      audit_logs: 2,
    }
    for (const [table, rows] of Object.entries(expected)) {
      const actual = [...after[table]]
      for (const row of rows) {
        const index = actual.indexOf(row)
        assert(index >= 0, `보호 행이 변경됨: ${table}`)
        actual.splice(index, 1)
      }
      assert.equal(actual.length, allowedAdditions[table] ?? 0, `예상 밖 추가 행: ${table}`)
      if (table === 'audit_logs') {
        assert(
          actual.every((row) => {
            const item = JSON.parse(row)
            return (
              item.dojo_id === 'rouge-gwangju' && item.operation === 'membership_session_adjustment'
            )
          }),
        )
      }
    }
    const counts = await db
      .prepare(
        `SELECT
      (SELECT count(*) FROM members WHERE dojo_id='rouge-gwangju') members,
      (SELECT count(*) FROM membership_periods WHERE dojo_id='rouge-gwangju') periods,
      (SELECT count(*) FROM membership_purchases WHERE dojo_id='rouge-gwangju' AND purchase_date_unknown=1) purchases,
      (SELECT count(*) FROM gwangju_import_contracts WHERE purchase_id IS NULL) no_purchase,
      (SELECT count(*) FROM membership_products WHERE dojo_id='rouge-gwangju' AND is_active=1) products,
      (SELECT count(*) FROM audit_logs WHERE dojo_id='rouge-gwangju' AND operation='membership_session_adjustment') adjustments,
      (SELECT count(*) FROM payments WHERE dojo_id='rouge-gwangju') payments,
      (SELECT count(*) FROM attendances WHERE dojo_id='rouge-gwangju') attendances`,
      )
      .first()
    assert.deepEqual(counts, {
      members: 318,
      periods: 318,
      purchases: 306,
      no_purchase: 12,
      products: 19,
      adjustments: 2,
      payments: 0,
      attendances: 0,
    })
    const finished = await readDatabaseSnapshot(db)
    assert.equal(
      await applyGwangjuMigration(
        db,
        syntheticInput(),
        'synthetic-cleanup-run',
        'synthetic-admin',
        now,
        syntheticApproval(),
      ),
      'already-applied',
    )
    assert.deepEqual(await readDatabaseSnapshot(db), finished)
  })
  const appCopy = await restored('cleanup-app-copy')
  await withLocalBackupDatabase(appCopy, async (db) => {
    await cleanup(db)
    const issued = await createAdminSessionStore(db).issue('synthetic-admin', now)
    const actor = { adminId: 'synthetic-admin', credential: issued.credential, version: 1 }
    const product = await createProductStore(db).create(
      actor,
      'rouge-gwangju',
      {
        name: '가상 앱 상품',
        durationMonths: 1,
        isActive: true,
        salesTerms: '가상 약정',
      },
      'synthetic-app-product-key',
      now,
    )
    const member = await createMemberRegistrationStore(db).register(
      actor,
      'rouge-gwangju',
      {
        name: '가상 앱 회원',
        phone: '010-1111-5678',
        registeredDate: '2026-10-07',
        note: '합성',
      },
      'synthetic-app-member-key',
      now,
    )
    await createMembershipPurchaseStore(db, 'request').purchase(
      actor,
      'rouge-gwangju',
      member.id,
      {
        productId: product.targetId,
        productVersion: 1,
        memberVersion: 1,
        periodId: null,
        periodVersion: null,
        method: 'cash',
        note: '합성 결제',
        expectedToday: '2026-10-07',
        actualPaidDate: '2026-10-07',
        termsConfirmed: true,
      },
      'synthetic-app-purchase-key',
      now,
    )
    await createAdminAttendanceStore(db).checkIn(
      actor,
      'rouge-gwangju',
      member.id,
      { reason: '합성 출석' },
      'synthetic-app-attendance-key',
      '2026-10-07',
      now,
    )
    const ids = {} as typeof requested
    for (const table of Object.keys(requested) as (keyof typeof requested)[]) {
      const result = await db
        .prepare(`SELECT id FROM "${table}" WHERE dojo_id='rouge-gwangju'`)
        .all<{ id: string }>()
      ids[table] = result.results.map((row) => row.id)
    }
    assert.equal(ids.attendances.length, 1)
    assert.equal(ids.payments.length, 1)
    assert.equal(ids.membership_period_changes.length, 1)
    const beforeApp = await readDatabaseSnapshot(db)
    const observed = await observeCleanupInventory(db, ids, expectedSchemaHash)
    assert(observed)
    assert.equal(observed.safe, false, '앱 생성 감사·멱등 참조는 차단한다')
    assert.equal(await compareCleanupInventory(db, observed.inventory, expectedSchemaHash), false)
    assert.deepEqual(await readDatabaseSnapshot(db), beforeApp)
  })
  console.log('실제 앱 합성 등록·구매의 결제/기간 변경 확인 및 감사·멱등 차단')
  console.log('합성 정리 오류 원복, 0행·이관 실패 사본 폐기 및 새 복원, 보호 행·재실행 검사 통과')
  assert.deepEqual(await withLocalBackupDatabase(source, readDatabaseSnapshot), original)
  console.log(
    `합성 백업 SHA-256 ${digest.sha256}; 원본 스키마·행 snapshot SHA-256 ${createHash('sha256').update(JSON.stringify(original)).digest('hex')}; 테이블 ${original.tables.length}개`,
  )
  console.log('합성 복원 및 개별 행 대조: 정상 통과, 동일 건수 상품 관계 교체 거절, 원본 불변')
}
