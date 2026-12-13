import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyCleanupPreflight } from './gwangju-migration/cleanup-preflight-verification.ts'
import { applyGwangjuMigration } from './gwangju-migration/apply.ts'
import { syntheticApproval } from './gwangju-migration/synthetic-approval.ts'
import { syntheticInput } from './gwangju-migration/synthetic.ts'
import { compareGwangjuInventory, observeGwangjuInventory } from './gwangju-migration/preflight.ts'
import {
  createLocalBackupTarget,
  readDatabaseSnapshot,
  runLocalBackupCommand,
  withLocalBackupDatabase,
} from './database/local-backup.ts'

const now = '2026-10-07T00:00:00.000Z'
const directory = await mkdtemp(join(tmpdir(), 'bjj-gwangju-preflight-'))
try {
  const target = await createLocalBackupTarget(join(directory, 'db'))
  await runLocalBackupCommand(target, ['migrations', 'apply', 'DB'])
  await withLocalBackupDatabase(target, async (db) => {
    await db.batch([
      db
        .prepare(
          "INSERT INTO dojos (id,slug,name,created_at,updated_at) VALUES ('rouge-gwangju','gwangju','가상 광주',?,?),('rouge-suwon','suwon','가상 수원',?,?)",
        )
        .bind(now, now, now, now),
      db
        .prepare(
          "INSERT INTO admins (id,google_sub,role,created_at,updated_at) VALUES ('synthetic-admin','synthetic-sub','super_admin',?,?)",
        )
        .bind(now, now),
    ])
    for (const fixture of [
      {
        name: 'member',
        insert: db
          .prepare(
            "INSERT INTO members (id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES ('only-member','rouge-gwangju','가상 회원','01000000001','0001','2026-01-01',?,?)",
          )
          .bind(now, now),
        remove: db.prepare(
          "DELETE FROM members WHERE dojo_id = 'rouge-gwangju' AND id = 'only-member'",
        ),
      },
      {
        name: 'product',
        insert: db
          .prepare(
            "INSERT INTO membership_products (id,dojo_id,name,duration_months,created_at,updated_at) VALUES ('only-product','rouge-gwangju','가상 상품',1,?,?)",
          )
          .bind(now, now),
        remove: db.prepare(
          "DELETE FROM membership_products WHERE dojo_id = 'rouge-gwangju' AND id = 'only-product'",
        ),
      },
    ]) {
      await fixture.insert.run()
      const before = await readDatabaseSnapshot(db)
      await assert.rejects(
        applyGwangjuMigration(
          db,
          syntheticInput(),
          `occupied-${fixture.name}-run`,
          'synthetic-admin',
          now,
          syntheticApproval(),
        ),
        /격리 이관 batch에 실패했습니다/,
      )
      assert.deepEqual(await readDatabaseSnapshot(db), before)
      await fixture.remove.run()
    }
    await db.batch([
      db
        .prepare(
          "INSERT INTO members (id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES ('target-member','rouge-gwangju','가상 회원','01000000001','0001','2026-01-01',?,?),('protected-gwangju','rouge-gwangju','가상 회원','01000000001','0001','2026-01-01',?,?),('protected-suwon','rouge-suwon','가상 회원','01000000001','0001','2026-01-01',?,?)",
        )
        .bind(now, now, now, now, now, now),
      db
        .prepare(
          "INSERT INTO membership_products (id,dojo_id,name,duration_months,created_at,updated_at) VALUES ('target-product','rouge-gwangju','가상 상품',1,?,?),('protected-product','rouge-gwangju','가상 상품',1,?,?)",
        )
        .bind(now, now, now, now),
      db
        .prepare(
          "INSERT INTO membership_periods (id,dojo_id,member_id,start_date,end_date,created_at,updated_at) VALUES ('protected-period','rouge-suwon','protected-suwon','2026-01-01','2027-01-01',?,?)",
        )
        .bind(now, now),
    ])
    assert.equal(await observeGwangjuInventory(db, [], []), null)
    const observed = await observeGwangjuInventory(db, ['target-member'], ['target-product'])
    assert(observed)
    assert.equal(observed.hasProtectedReferences, false)
    const inventory = observed.inventory
    const snapshot = await readDatabaseSnapshot(db)
    await assert.rejects(
      applyGwangjuMigration(
        db,
        syntheticInput(),
        'occupied-run',
        'synthetic-admin',
        now,
        syntheticApproval(),
      ),
    )
    assert.deepEqual(
      await readDatabaseSnapshot(db),
      snapshot,
      '기존 광주 자료가 있으면 적재를 거절하고 모두 보존한다',
    )
    assert.deepEqual(await compareGwangjuInventory(db, inventory), {
      matches: true,
      reason: 'match',
    })
    assert.deepEqual(
      await readDatabaseSnapshot(db),
      snapshot,
      '사전 대조는 전체 DB를 변경하지 않는다',
    )
    assert.equal(
      (
        await compareGwangjuInventory(db, {
          ...inventory,
          members: [...inventory.members, ...inventory.members],
        })
      ).matches,
      false,
    )
    assert.equal(
      (
        await compareGwangjuInventory(db, {
          ...inventory,
          members: [{ ...inventory.members[0], id: 'protected-suwon' }],
        })
      ).matches,
      false,
    )
    await db.prepare("UPDATE members SET version=version+1 WHERE id='target-member'").run()
    assert.equal((await compareGwangjuInventory(db, inventory)).reason, 'target_changed')
    await db.prepare("UPDATE members SET version=version-1 WHERE id='target-member'").run()
    await db
      .prepare("UPDATE members SET notes='변경된 보호 데이터' WHERE id='protected-gwangju'")
      .run()
    assert.equal((await compareGwangjuInventory(db, inventory)).reason, 'snapshot_changed')
    await db.prepare("UPDATE members SET notes='' WHERE id='protected-gwangju'").run()
    await db
      .prepare(
        `INSERT INTO attendances (id,dojo_id,member_id,attendance_date,checked_in_at,source,created_by_admin_id,reason,created_at,contract_period_id,contract_product_id,contract_type,weekly_attendance_days,attended_week_days)
      VALUES ('protected-attendance','rouge-suwon','protected-suwon','2026-10-07',?,'admin','synthetic-admin','합성 출석',?,'protected-period','target-product','months',7,1)`,
      )
      .bind(now, now)
      .run()
    const crossReference = await observeGwangjuInventory(db, ['target-member'], ['target-product'])
    assert(crossReference)
    assert.equal(
      (await compareGwangjuInventory(db, crossReference.inventory)).reason,
      'protected_reference',
    )
    await db.prepare("DELETE FROM attendances WHERE id='protected-attendance'").run()
    await db
      .prepare(
        "INSERT INTO audit_logs(id,actor_admin_id,operation,target_type,target_id,after_json,created_at) VALUES ('protected-audit','synthetic-admin','fixture','member','target-member','{}',?)",
      )
      .bind(now)
      .run()
    const auditReference = await observeGwangjuInventory(db, ['target-member'], ['target-product'])
    assert(auditReference)
    assert.equal(
      (await compareGwangjuInventory(db, auditReference.inventory)).reason,
      'protected_reference',
    )
    await db.prepare("DELETE FROM audit_logs WHERE id='protected-audit'").run()
    const nestedJson = JSON.stringify({ outer: [{ member: 'target-member' }] }).replace(
      'target',
      '\\u0074arget',
    )
    await db
      .prepare(
        "INSERT INTO audit_logs(id,actor_admin_id,operation,target_type,target_id,after_json,created_at) VALUES ('protected-json','synthetic-admin','fixture','other','other',?,?)",
      )
      .bind(nestedJson, now)
      .run()
    const jsonReference = await observeGwangjuInventory(db, ['target-member'], ['target-product'])
    assert(jsonReference)
    assert.equal(
      (await compareGwangjuInventory(db, jsonReference.inventory)).reason,
      'protected_reference',
    )
    await db.prepare("DELETE FROM audit_logs WHERE id='protected-json'").run()
    assert.deepEqual(await readDatabaseSnapshot(db), snapshot)
    // 오직 임시 합성 DB에서 필수 테이블 누락을 만들어 거절한다.
    await db.prepare('DROP TABLE kiosk_selection_tokens').run()
    assert.equal(await observeGwangjuInventory(db, ['target-member'], ['target-product']), null)
  })
  await verifyCleanupPreflight(directory)
  console.log(
    '합성 D1 읽기 전용 대조: 일치, 대상·보호자료 변조, 다른 지점 출석과 다형 감사 참조 차단 통과',
  )
} finally {
  await rm(directory, { recursive: true, force: true })
}
