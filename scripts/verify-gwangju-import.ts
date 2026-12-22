import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyGwangjuMigration } from './gwangju-migration/apply.ts'
import { syntheticInput } from './gwangju-migration/synthetic.ts'
import { syntheticApproval } from './gwangju-migration/synthetic-approval.ts'
import { verifyImportedAttendance } from './gwangju-migration/attendance.ts'
import { createAdminSessionStore } from '../workers/auth/sessions.ts'
import { createMemberHistoryStore, requirePurchaseDateSupport } from '../workers/members/history.ts'
import { createD1PreviewReader } from '../workers/preview.ts'
import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import {
  createLocalBackupTarget,
  readDatabaseSnapshot,
  runLocalBackupCommand,
  withLocalBackupDatabase,
} from './database/local-backup.ts'

const NOW = '2026-10-07T00:00:00.000Z'
/** 실제 batch 커밋 직후 응답만 잃는 D1 경계 대역이다. */
function loseFirstBatchResponse(database: D1Database): D1Database {
  let lost = false
  return new Proxy(database, {
    get(target, key) {
      if (key === 'withSession')
        return () => {
          const session = target.withSession('first-primary')
          return new Proxy(session, {
            get(inner, method) {
              if (method === 'batch')
                return async (statements: D1PreparedStatement[]) => {
                  const result = await inner.batch(statements)
                  if (!lost) {
                    lost = true
                    throw new Error('synthetic response loss')
                  }
                  return result
                }
              const value = Reflect.get(inner, method, inner)
              return typeof value === 'function' ? value.bind(inner) : value
            },
          })
        }
      const value = Reflect.get(target, key, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

const runDirectory = await mkdtemp(join(tmpdir(), 'bjj-gwangju-synthetic-'))
try {
  const target = await createLocalBackupTarget(join(runDirectory, 'database'))
  await runLocalBackupCommand(target, ['migrations', 'apply', 'DB'])
  await withLocalBackupDatabase(target, async (database) => {
    await database.batch([
      database
        .prepare(
          `INSERT INTO dojos (id,slug,name,created_at,updated_at) VALUES
        ('rouge-gwangju','gwangju','가상 광주',?,?), ('rouge-suwon','suwon','가상 수원',?,?)`,
        )
        .bind(NOW, NOW, NOW, NOW),
      database
        .prepare(
          `INSERT INTO admins (id,google_sub,role,created_at,updated_at) VALUES ('synthetic-admin','synthetic-sub','super_admin',?,?)`,
        )
        .bind(NOW, NOW),
      database
        .prepare(
          `INSERT INTO members (id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES
        ('protected-member','rouge-suwon','가상 보호 회원','01000000001','0001','2026-01-01',?,?)`,
        )
        .bind(NOW, NOW),
      database
        .prepare(
          `INSERT INTO membership_products (id,dojo_id,name,duration_months,created_at,updated_at)
        VALUES ('protected-product','rouge-suwon','가상 보호 상품',1,?,?)`,
        )
        .bind(NOW, NOW),
    ])
    await database.batch([
      database
        .prepare(
          `INSERT INTO membership_periods (id,dojo_id,member_id,start_date,end_date,created_at,updated_at)
        VALUES ('protected-period','rouge-suwon','protected-member','2026-01-01','2026-12-31',?,?)`,
        )
        .bind(NOW, NOW),
      database.prepare(
        "UPDATE members SET current_period_id='protected-period' WHERE id='protected-member'",
      ),
      database
        .prepare(
          `INSERT INTO membership_purchases (id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at)
        VALUES ('protected-purchase','rouge-suwon','protected-member','protected-period','protected-product','가상 보호 상품',1,'{"version":"calendar-months-v1","startDayIncluded":true,"weekendHolidayAutoExtension":false,"minimumDaysGuaranteed":false,"description":"가상 조건"}','2026-01-01','2026-12-31','synthetic-admin',?,?)`,
        )
        .bind(NOW, NOW),
      database
        .prepare(
          `INSERT INTO payments (id,dojo_id,member_id,period_id,purchase_id,method,paid_at,created_by_admin_id,created_at)
        VALUES ('protected-payment','rouge-suwon','protected-member','protected-period','protected-purchase','cash',?,'synthetic-admin',?)`,
        )
        .bind(NOW, NOW),
      database
        .prepare(
          `INSERT INTO attendances (id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at)
        VALUES ('protected-attendance','rouge-suwon','protected-member','2026-10-07',?,'admin','synthetic-admin','가상 보호 출석',?)`,
        )
        .bind(NOW, NOW),
      database
        .prepare(
          `INSERT INTO audit_logs (id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,after_json,created_at)
        VALUES ('protected-audit','rouge-suwon','protected-member','synthetic-admin','synthetic_protected','member','protected-member','{}',?)`,
        )
        .bind(NOW),
      database
        .prepare(
          `INSERT INTO idempotency_requests (id,dojo_id,requester_admin_id,idempotency_key,request_hash,response_status,response_json,created_at,expires_at)
        VALUES ('protected-key','rouge-suwon','synthetic-admin','synthetic-protected','synthetic-hash',200,'{"protected":true}',?,'2027-01-01T00:00:00.000Z')`,
        )
        .bind(NOW),
    ])
    await database.batch([
      database
        .prepare(
          `INSERT INTO admins (id,google_sub,role,disabled_at,created_at,updated_at) VALUES
        ('synthetic-disabled','disabled-sub','branch_admin',?,?,?),
        ('synthetic-no-access','no-access-sub','branch_admin',NULL,?,?),
        ('synthetic-other-admin','other-sub','branch_admin',NULL,?,?)`,
        )
        .bind(NOW, NOW, NOW, NOW, NOW, NOW, NOW),
      database
        .prepare(
          "INSERT INTO admin_dojo_permissions (admin_id,dojo_id,created_at) VALUES ('synthetic-other-admin','rouge-suwon',?)",
        )
        .bind(NOW),
    ])
    const protectedTables = [
      'members',
      'membership_products',
      'membership_periods',
      'membership_purchases',
      'payments',
      'attendances',
      'audit_logs',
      'idempotency_requests',
    ]
    const protectedSnapshot = async () =>
      (
        await database.batch(
          protectedTables.map((table) =>
            database.prepare(`SELECT * FROM "${table}" WHERE dojo_id='rouge-suwon' ORDER BY id`),
          ),
        )
      ).map((result) => result.results)
    const protectedBefore = await protectedSnapshot()
    const baseline = await readDatabaseSnapshot(database)
    const excludedSwap = syntheticInput()
    excludedSwap.contracts[21].excluded = true
    excludedSwap.contracts[318].excluded = false
    const mappingSwap = syntheticInput()
    ;[mappingSwap.contracts[21].productSourceId, mappingSwap.contracts[171].productSourceId] = [
      mappingSwap.contracts[171].productSourceId,
      mappingSwap.contracts[21].productSourceId,
    ]
    for (const bad of [excludedSwap, mappingSwap]) {
      await assert.rejects(
        applyGwangjuMigration(
          database,
          bad,
          'synthetic-run',
          'synthetic-admin',
          NOW,
          syntheticApproval(),
        ),
      )
      assert.deepEqual(
        await readDatabaseSnapshot(database),
        baseline,
        '승인 불일치는 저장하지 않는다',
      )
    }
    for (const actor of ['synthetic-disabled', 'synthetic-no-access', 'synthetic-other-admin']) {
      await assert.rejects(
        applyGwangjuMigration(
          database,
          syntheticInput(),
          'synthetic-run',
          actor,
          NOW,
          syntheticApproval(),
        ),
      )
      assert.deepEqual(
        await readDatabaseSnapshot(database),
        baseline,
        '비활성·권한 없는 관리자와 타지점 관리자의 이관은 저장하지 않는다',
      )
    }
    const future = syntheticInput()
    future.referenceDate = '2030-10-07'
    await assert.rejects(
      applyGwangjuMigration(
        database,
        future,
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
      /이관 기준일은 기록 시각의 한국 날짜와 일치해야 합니다/,
    )
    assert.deepEqual(await readDatabaseSnapshot(database), baseline)
    const failureTriggers = [
      `CREATE TRIGGER synthetic_failure AFTER INSERT ON membership_purchases
       WHEN (SELECT count(*) FROM membership_purchases WHERE dojo_id='rouge-gwangju') = 306
       BEGIN UPDATE membership_purchases SET sales_terms_snapshot_json='{}'
       WHERE id=(SELECT id FROM membership_purchases WHERE dojo_id='rouge-gwangju' ORDER BY rowid LIMIT 1); END`,
      `CREATE TRIGGER synthetic_failure BEFORE UPDATE OF version ON members
       WHEN NEW.dojo_id='rouge-gwangju' BEGIN SELECT RAISE(IGNORE); END`,
      `CREATE TRIGGER synthetic_failure AFTER INSERT ON membership_purchases
       WHEN NEW.dojo_id='rouge-gwangju' BEGIN UPDATE membership_purchases SET sales_terms_snapshot_json='{}' WHERE id=NEW.id; END`,
      `CREATE TRIGGER synthetic_failure AFTER INSERT ON audit_logs
       WHEN NEW.operation='membership_session_adjustment' BEGIN UPDATE audit_logs SET target_id='missing-period' WHERE id=NEW.id; END`,
      `CREATE TRIGGER synthetic_failure BEFORE UPDATE OF current_period_id ON members
       WHEN NEW.dojo_id='rouge-gwangju' BEGIN SELECT RAISE(IGNORE); END`,
      `CREATE TRIGGER synthetic_failure BEFORE INSERT ON membership_purchases
       WHEN (SELECT count(*) FROM membership_purchases WHERE dojo_id='rouge-gwangju') = 150
       BEGIN SELECT RAISE(ABORT,'synthetic purchase failure'); END`,
      `CREATE TRIGGER synthetic_failure BEFORE INSERT ON audit_logs
       WHEN NEW.operation = 'membership_session_adjustment' AND json_extract(NEW.after_json, '$.remainingSessions') = 26
       BEGIN SELECT RAISE(ABORT,'synthetic audit failure'); END`,
      `CREATE TRIGGER synthetic_failure BEFORE UPDATE OF remaining_sessions ON membership_periods
       WHEN NEW.remaining_sessions = 26 BEGIN SELECT RAISE(ABORT,'synthetic adjustment failure'); END`,
    ]
    for (const trigger of failureTriggers) {
      await database.prepare(trigger).run()
      await assert.rejects(
        applyGwangjuMigration(
          database,
          syntheticInput(),
          'synthetic-run',
          'synthetic-admin',
          NOW,
          syntheticApproval(),
        ),
      )
      await database.prepare('DROP TRIGGER synthetic_failure').run()
      assert.deepEqual(
        await readDatabaseSnapshot(database),
        baseline,
        '중간 실패는 모든 이관 쓰기를 원복한다',
      )
    }
    assert.equal(
      await applyGwangjuMigration(
        loseFirstBatchResponse(database),
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
      'already-applied',
    )
    const counts = await database
      .prepare(
        `SELECT
      (SELECT count(*) FROM members WHERE dojo_id='rouge-gwangju') AS members,
      (SELECT count(*) FROM membership_periods WHERE dojo_id='rouge-gwangju') AS periods,
      (SELECT count(*) FROM membership_purchases WHERE dojo_id='rouge-gwangju' AND purchase_date_unknown=1) AS purchases,
      (SELECT count(*) FROM gwangju_import_contracts WHERE purchase_id IS NULL) AS no_purchase,
      (SELECT count(*) FROM membership_products WHERE dojo_id='rouge-gwangju' AND is_active=1) AS products,
      (SELECT count(*) FROM audit_logs WHERE dojo_id='rouge-gwangju' AND operation='membership_session_adjustment') AS adjustments,
      (SELECT count(*) FROM payments WHERE dojo_id='rouge-gwangju') AS payments,
      (SELECT count(*) FROM attendances WHERE dojo_id='rouge-gwangju') AS attendances`,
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
    const excluded = await database
      .prepare(
        "SELECT count(*) AS count FROM gwangju_import_contracts WHERE source_id='contract-318'",
      )
      .first<{ count: number }>()
    assert.equal(excluded?.count, 0)
    const noPurchaseLinks = await database
      .prepare(
        `SELECT l.source_id AS sourceId, product.name AS productName, p.remaining_sessions AS remaining,
        (SELECT count(*) FROM membership_purchases purchase WHERE purchase.dojo_id=l.dojo_id AND purchase.member_id=l.member_id AND purchase.period_id=l.period_id) AS purchases,
        (SELECT count(*) FROM payments payment WHERE payment.dojo_id=l.dojo_id AND payment.member_id=l.member_id AND payment.period_id=l.period_id) AS payments
        FROM gwangju_import_contracts l JOIN membership_products product ON product.id=l.product_id AND product.dojo_id=l.dojo_id
        JOIN membership_periods p ON p.id=l.period_id AND p.member_id=l.member_id AND p.dojo_id=l.dojo_id
        WHERE l.run_id='synthetic-run' AND l.purchase_id IS NULL ORDER BY l.source_id`,
      )
      .all<{
        sourceId: string
        productName: string
        remaining: number
        purchases: number
        payments: number
      }>()
    assert.deepEqual(
      noPurchaseLinks.results,
      Array.from({ length: 12 }, (_, i) => ({
        sourceId: `contract-${i}`,
        productName: '가상 횟수 10',
        remaining: 0,
        purchases: 0,
        payments: 0,
      })).sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
    )
    assert.deepEqual(
      await protectedSnapshot(),
      protectedBefore,
      '타지점 보호 행과 모든 열을 보존한다',
    )
    const selected = await database
      .prepare(
        `SELECT member_id AS memberId FROM gwangju_import_contracts
      WHERE run_id='synthetic-run' AND source_id='contract-123'`,
      )
      .first<{ memberId: string }>()
    assert(selected)
    const issued = await createAdminSessionStore(database).issue('synthetic-admin', NOW)
    const authenticated = await createMemberHistoryStore(database).read(
      { adminId: 'synthetic-admin', credential: issued.credential, version: 1 },
      'rouge-gwangju',
      selected.memberId,
      1,
      NOW,
    )
    assert(authenticated)
    assert.equal(authenticated.purchases[0].purchasedAt, null)
    assert.equal(authenticated.purchases[0].recordedAt, NOW)
    const ordinary = await createMemberHistoryStore(database).read(
      { adminId: 'synthetic-admin', credential: issued.credential, version: 1 },
      'rouge-suwon',
      'protected-member',
      1,
      NOW,
    )
    assert.equal(ordinary?.purchases[0].purchasedAt, NOW)

    const expiredSource = syntheticInput().contracts[17]
    const expiredImport = await database
      .prepare(
        `SELECT member_id AS memberId, period_id AS periodId, purchase_id AS purchaseId
        FROM gwangju_import_contracts WHERE run_id='synthetic-run' AND source_id=?`,
      )
      .bind(expiredSource.sourceId)
      .first<{ memberId: string; periodId: string; purchaseId: string }>()
    assert(expiredImport)
    const expiredHistory = await createMemberHistoryStore(database).read(
      { adminId: 'synthetic-admin', credential: issued.credential, version: 1 },
      'rouge-gwangju',
      expiredImport.memberId,
      1,
      NOW,
    )
    assert(expiredHistory)
    const [expiredPeriod] = expiredHistory.periods
    const [expiredPurchase] = expiredHistory.purchases
    assert.equal(expiredPeriod.id, expiredImport.periodId)
    assert.equal(expiredPeriod.type, 'sessions')
    assert.equal(expiredPeriod.startDate, expiredSource.startDate)
    assert.equal(expiredPeriod.endDate, expiredSource.endDate)
    assert.equal(expiredPurchase.id, expiredImport.purchaseId)
    assert.equal(expiredPurchase.calculatedStartDate, expiredSource.startDate)
    assert.equal(expiredPurchase.calculatedEndDate, expiredSource.endDate)
    assert.equal(expiredPurchase.purchasedAt, null)
    assert.deepEqual(expiredHistory.payments, [])

    assert.throws(() => requirePurchaseDateSupport(new Request('http://localhost/'), authenticated))
    requirePurchaseDateSupport(
      new Request('http://localhost/', { headers: { 'X-Bjj-Unknown-Purchase-Date': '1' } }),
      authenticated,
    )
    const preview = await createD1PreviewReader(database).history(
      'rouge-gwangju',
      selected.memberId,
      1,
    )
    assert.equal(preview?.purchases[0].purchasedAt, null)
    const applied = await readDatabaseSnapshot(database)
    const alteredApproval = syntheticApproval()
    alteredApproval.products[8].name = '변경된 승인 상품'
    await assert.rejects(
      applyGwangjuMigration(
        database,
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        alteredApproval,
      ),
    )
    const changedExcludedInput = syntheticInput()
    const changedExcludedApproval = syntheticApproval()
    changedExcludedInput.contracts[318].productSourceId = 'month-8'
    changedExcludedApproval.contracts[318].productSourceId = 'month-8'
    await assert.rejects(
      applyGwangjuMigration(
        database,
        changedExcludedInput,
        'synthetic-run',
        'synthetic-admin',
        NOW,
        changedExcludedApproval,
      ),
      '같은 회차의 제외 계약 승인 명세 변경은 거절한다',
    )
    assert.deepEqual(
      await readDatabaseSnapshot(database),
      applied,
      '변경된 승인 명세 거절은 DB를 변경하지 않는다',
    )
    assert.equal(
      await applyGwangjuMigration(
        database,
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
      'already-applied',
    )
    const reorderedApproval = syntheticApproval()
    reorderedApproval.products.reverse()
    reorderedApproval.contracts.reverse()
    const reorderedInput = syntheticInput()
    reorderedInput.products.reverse()
    reorderedInput.contracts.reverse()
    assert.equal(
      await applyGwangjuMigration(
        database,
        reorderedInput,
        'synthetic-run',
        'synthetic-admin',
        NOW,
        reorderedApproval,
      ),
      'already-applied',
    )
    assert.deepEqual(
      await readDatabaseSnapshot(database),
      applied,
      '응답 유실 및 같은 승인 명세의 순서 변경 뒤 재시도는 데이터를 바꾸지 않는다',
    )
    await database
      .prepare(
        `UPDATE membership_periods SET import_source='tamper', import_total_sessions=5, import_initial_remaining_sessions=5
      WHERE id=(SELECT period_id FROM gwangju_import_contracts WHERE source_id='contract-12')`,
      )
      .run()
    await assert.rejects(
      applyGwangjuMigration(
        database,
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
    )
    await database
      .prepare(
        `UPDATE membership_periods SET import_source=NULL, import_total_sessions=NULL, import_initial_remaining_sessions=NULL
      WHERE id=(SELECT period_id FROM gwangju_import_contracts WHERE source_id='contract-12')`,
      )
      .run()
    await database
      .prepare(
        "UPDATE audit_logs SET reason='잘못된 사유' WHERE id=(SELECT id FROM audit_logs WHERE operation='membership_session_adjustment' LIMIT 1)",
      )
      .run()
    await assert.rejects(
      applyGwangjuMigration(
        database,
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
    )
    await database
      .prepare(
        "UPDATE audit_logs SET reason='광주점 데이터 이관으로 기존 잔여 횟수 반영' WHERE reason='잘못된 사유'",
      )
      .run()
    await database
      .prepare(
        `UPDATE membership_purchases SET purchased_at='2026-01-01T00:00:00.000Z'
      WHERE id=(SELECT purchase_id FROM gwangju_import_contracts WHERE source_id='contract-12')`,
      )
      .run()
    await assert.rejects(
      applyGwangjuMigration(
        database,
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
    )
    await database
      .prepare(
        `UPDATE membership_purchases SET purchased_at=?
      WHERE id=(SELECT purchase_id FROM gwangju_import_contracts WHERE source_id='contract-12')`,
      )
      .bind(NOW)
      .run()
    await database
      .prepare(
        "UPDATE audit_logs SET target_type='member' WHERE operation='membership_session_adjustment' AND target_id=(SELECT period_id FROM gwangju_import_contracts WHERE source_id='contract-12')",
      )
      .run()
    await assert.rejects(
      applyGwangjuMigration(
        database,
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
    )
    await database
      .prepare(
        "UPDATE audit_logs SET target_type='membership_period' WHERE operation='membership_session_adjustment' AND target_type='member'",
      )
      .run()
    // 감사의 전후 수치는 유지하면서 두 회원/기간 연결만 교환한다.
    await database
      .prepare(
        `UPDATE audit_logs SET
      member_id=(SELECT member_id FROM gwangju_import_contracts WHERE source_id=CASE WHEN audit_logs.member_id=(SELECT member_id FROM gwangju_import_contracts WHERE source_id='contract-12') THEN 'contract-13' ELSE 'contract-12' END),
      target_id=(SELECT period_id FROM gwangju_import_contracts WHERE source_id=CASE WHEN audit_logs.member_id=(SELECT member_id FROM gwangju_import_contracts WHERE source_id='contract-12') THEN 'contract-13' ELSE 'contract-12' END)
      WHERE operation='membership_session_adjustment'`,
      )
      .run()
    await assert.rejects(
      applyGwangjuMigration(
        database,
        syntheticInput(),
        'synthetic-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
    )
    await database
      .prepare(
        `UPDATE audit_logs SET
      member_id=(SELECT member_id FROM gwangju_import_contracts WHERE source_id=CASE WHEN audit_logs.member_id=(SELECT member_id FROM gwangju_import_contracts WHERE source_id='contract-12') THEN 'contract-13' ELSE 'contract-12' END),
      target_id=(SELECT period_id FROM gwangju_import_contracts WHERE source_id=CASE WHEN audit_logs.member_id=(SELECT member_id FROM gwangju_import_contracts WHERE source_id='contract-12') THEN 'contract-13' ELSE 'contract-12' END)
      WHERE operation='membership_session_adjustment'`,
      )
      .run()
    await verifyImportedAttendance(database, issued.credential)
    assert.deepEqual(
      await protectedSnapshot(),
      protectedBefore,
      '출석 후 타지점 보호 자료를 보존한다',
    )
    const violations = await database.prepare('PRAGMA foreign_key_check').all()
    assert.equal(violations.results.length, 0)
    console.log('합성 격리 D1: 집계·감사 실패 원복·재시도 중복 차단·감사 변조 거절·FK 검사 통과')
  })
} finally {
  await rm(runDirectory, { recursive: true, force: true })
}
