import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { D1Database } from '@cloudflare/workers-types'
import {
  LEGACY_PURCHASE_ID,
  LEGACY_PURCHASE_NOTES,
  legacyMigrationSources,
  legacyMoneyStatements,
} from './legacy-money.ts'
import {
  prepareBackupBusiness,
  readBackupBusinessViews,
  verifyRestoredBusiness,
} from './backup-business.ts'
import {
  createLocalBackupTarget,
  exportLocalBackup,
  readDatabaseSnapshot,
  restoreLocalBackup,
  runLocalBackupCommand,
  verifyDatabaseIntegrity,
  withLocalBackupDatabase,
} from './local-backup.ts'

/** 전환 전후 공통 업무 열과 모든 원본 행을 값 노출 없이 대조한다. */
async function nonfinancialSnapshot(database: D1Database) {
  const tables = (await readDatabaseSnapshot(database)).tables.filter(
    (table) =>
      ![
        'd1_migrations',
        'sqlite_sequence',
        'kiosk_credential_activation',
        'gwangju_import_runs',
        'gwangju_import_contracts',
        'membership_session_ends',
        'membership_compensation_origins',
        'membership_compensation_corrections',
        'membership_schedules',
        'membership_schedule_changes',
        'payment_date_corrections',
        'production_maintenance',
        'production_maintenance_requests',
        'production_maintenance_worker_versions',
      ].includes(table.name),
  )
  const snapshots: { name: string; sha256: string }[] = []
  for (const { name } of tables) {
    const columns = await database.prepare(`PRAGMA table_info(${name})`).all<{ name: string }>()
    const projection = columns.results
      .filter(
        (column) =>
          !(name === 'dojos' && column.name === 'dashboard_expiry_days') &&
          !(
            name === 'members' &&
            ['reserved_period_id', 'reserved_start_date'].includes(column.name)
          ) &&
          !(name === 'membership_refunds' && column.name === 'reservation_payment') &&
          !(
            name === 'attendances' &&
            [
              'contract_period_id',
              'contract_product_id',
              'contract_type',
              'weekly_attendance_days',
              'attended_week_days',
              'remaining_sessions_after',
              'contract_receipt_json',
            ].includes(column.name)
          ) &&
          ![
            'price_krw',
            'amount_krw',
            'credential_no_expiry',
            'credential_confirmed_version',
            'purchase_date_unknown',
            'actual_paid_date',
            'weekly_attendance_floor',
            'end_date_reason',
          ].includes(column.name) &&
          !(
            ['membership_products', 'membership_periods', 'membership_purchases'].includes(name) &&
            [
              'membership_type',
              'weekly_attendance_days',
              'total_sessions',
              'remaining_sessions',
              'sessions_ended_on',
              'import_source',
              'import_total_sessions',
              'import_initial_remaining_sessions',
              'initial_remaining_sessions',
              'initial_remaining_reason',
            ].includes(column.name)
          ),
      )
      .map((column) => {
        if (column.name === 'sales_terms_snapshot_json')
          return `json_remove(${column.name},'$.priceKrw') AS ${column.name}`
        if (name === 'audit_logs' && ['before_json', 'after_json'].includes(column.name))
          return `json_remove(${column.name},'$.price','$.amount') AS ${column.name}`
        return column.name
      })
    const rows = await database
      .prepare(`SELECT ${projection.join(',')} FROM ${name}`)
      .all<Record<string, unknown>>()
    const canonical = rows.results
      .map((row) =>
        JSON.stringify(
          Object.fromEntries(
            Object.entries(row).sort(([left], [right]) => left.localeCompare(right)),
          ),
        ),
      )
      .sort()
    snapshots.push({
      name,
      sha256: createHash('sha256').update(JSON.stringify(canonical)).digest('hex'),
    })
  }
  return snapshots
}

/** 복원된 구버전 금액과 JSON 가격이 실제로 제거되고 결제 원문은 남았는지 확인한다. */
async function verifyMoneyRemoval(database: D1Database) {
  for (const table of [
    'membership_products',
    'membership_purchases',
    'payments',
    'membership_refunds',
  ]) {
    const columns = await database.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()
    assert(columns.results.every((column) => !['price_krw', 'amount_krw'].includes(column.name)))
  }
  const snapshots = await database
    .prepare(
      "SELECT count(*) AS total FROM membership_purchases WHERE json_type(sales_terms_snapshot_json,'$.priceKrw') IS NOT NULL",
    )
    .first<{ total: number }>()
  assert.equal(snapshots?.total, 0)
  const audits = await database
    .prepare(
      "SELECT count(*) AS total FROM audit_logs WHERE json_type(before_json,'$.price') IS NOT NULL OR json_type(before_json,'$.amount') IS NOT NULL OR json_type(after_json,'$.price') IS NOT NULL OR json_type(after_json,'$.amount') IS NOT NULL",
    )
    .first<{ total: number }>()
  assert.equal(audits?.total, 0)
  const notes = await database
    .prepare('SELECT notes FROM payments WHERE purchase_id=? ORDER BY paid_at,created_at,id')
    .bind(LEGACY_PURCHASE_ID)
    .all<{ notes: string }>()
  assert.deepEqual(
    notes.results.map((row) => row.notes),
    LEGACY_PURCHASE_NOTES,
  )
  const audit = await database
    .prepare(
      "SELECT json_extract(after_json,'$.paymentId') AS paymentId FROM audit_logs WHERE id=?",
    )
    .bind(`legacy-purchase-${LEGACY_PURCHASE_ID}`)
    .first<{ paymentId: string }>()
  assert.equal(audit?.paymentId, `${LEGACY_PURCHASE_ID}-payment`)
  await verifyDatabaseIntegrity(database)
}

/** 과거 SQL 격리 복원·금액 삭제 후 신규 업무가 섞인 백업을 다시 복원한다. */
export async function verifyLegacyMoneyBackup(rehearsalRoot: string) {
  const migrationsDirectory = join(rehearsalRoot, 'legacy-migrations')
  await mkdir(migrationsDirectory, { mode: 0o700 })
  for (const source of await legacyMigrationSources())
    await writeFile(join(migrationsDirectory, source.name), source.sql, { mode: 0o600, flag: 'wx' })
  const legacy = await createLocalBackupTarget(
    join(rehearsalRoot, 'legacy-source'),
    migrationsDirectory,
  )
  const migrated = await createLocalBackupTarget(join(rehearsalRoot, 'legacy-restored'))
  await runLocalBackupCommand(legacy, ['migrations', 'apply', 'DB'])
  const before = await withLocalBackupDatabase(legacy, async (database) => {
    await database.batch((await legacyMoneyStatements()).map((sql) => database.prepare(sql)))
    // The only recorded paid purchase for this legacy member is a future extension.
    await database.batch([
      database.prepare(`UPDATE membership_periods SET start_date='2027-01-01'
        WHERE id='fixture-suwon-month-end-period'`),
      database.prepare(`UPDATE membership_period_changes
        SET kind='extension', before_start_date='2027-01-01', before_end_date='2027-01-30',
          before_status='active', after_start_date='2027-01-01'
        WHERE id='fixture-suwon-month-end-purchase-change'`),
    ])
    await verifyDatabaseIntegrity(database)
    return {
      snapshot: await readDatabaseSnapshot(database),
      nonfinancial: await nonfinancialSnapshot(database),
    }
  })
  const legacyPath = join(rehearsalRoot, 'protected-legacy-backup', 'legacy.sql')
  const legacyDigest = await exportLocalBackup(legacy, legacyPath)
  await restoreLocalBackup(legacy, migrated, legacyPath, legacyDigest)
  assert.deepEqual(await withLocalBackupDatabase(migrated, readDatabaseSnapshot), before.snapshot)
  await runLocalBackupCommand(migrated, ['migrations', 'apply', 'DB'])
  const mixed = await withLocalBackupDatabase(migrated, async (database) => {
    await verifyMoneyRemoval(database)
    const invalidSchedules = await database
      .prepare(
        `
      SELECT count(*) AS total FROM membership_schedules schedule
      JOIN membership_periods period ON period.id=schedule.period_id
      WHERE schedule.start_date<period.start_date OR schedule.end_date>period.end_date
    `,
      )
      .first<{ total: number }>()
    const backfilledSchedules = await database
      .prepare('SELECT count(*) AS total FROM membership_schedules')
      .first<{ total: number }>()
    assert.equal(invalidSchedules?.total, 0)
    assert(backfilledSchedules && backfilledSchedules.total > 0)
    const legacySchedule = await database
      .prepare(
        `
      SELECT purchase_id AS purchase, start_date AS start, end_date AS end, is_advance AS advance
      FROM membership_schedules WHERE period_id='fixture-suwon-month-end-period' ORDER BY start_date
    `,
      )
      .all()
    assert.deepEqual(legacySchedule.results, [
      { purchase: null, start: '2027-01-01', end: '2027-01-30', advance: 0 },
      {
        purchase: 'fixture-suwon-month-end-purchase',
        start: '2027-01-31',
        end: '2027-02-28',
        advance: 1,
      },
    ])
    const activation = await database
      .prepare('SELECT count(*) AS total FROM kiosk_credential_activation')
      .first<{ total: number }>()
    assert.equal(activation?.total, 0)
    for (const table of ['gwangju_import_runs', 'gwangju_import_contracts']) {
      const imported = await database
        .prepare(`SELECT count(*) AS total FROM ${table}`)
        .first<{ total: number }>()
      assert.equal(imported?.total, 0)
    }
    for (const table of [
      'membership_session_ends',
      'membership_compensation_origins',
      'membership_compensation_corrections',
    ]) {
      const rows = await database
        .prepare(`SELECT count(*) AS total FROM ${table}`)
        .first<{ total: number }>()
      assert.equal(rows?.total, 0, table)
    }
    const endedPeriods = await database
      .prepare('SELECT count(sessions_ended_on) AS total FROM membership_periods')
      .first<{ total: number }>()
    assert.equal(endedPeriods?.total, 0)
    const unknownDates = await database
      .prepare('SELECT count(*) AS total FROM membership_purchases WHERE purchase_date_unknown<>0')
      .first<{ total: number }>()
    assert.equal(unknownDates?.total, 0)
    const verifiedPayments = await database
      .prepare('SELECT count(actual_paid_date) AS total FROM payments')
      .first<{ total: number }>()
    assert.equal(verifiedPayments?.total, 0)
    const changed = await database
      .prepare(
        'SELECT count(*) AS total FROM kiosk_devices WHERE credential_no_expiry<>0 OR credential_confirmed_version IS NOT NULL',
      )
      .first<{ total: number }>()
    assert.equal(changed?.total, 0)
    const maintenance = await database
      .prepare(
        'SELECT id, phase, operation_id, workflow_run, worker_version FROM production_maintenance',
      )
      .all()
    assert.deepEqual(maintenance.results, [
      { id: 1, phase: 'open', operation_id: null, workflow_run: null, worker_version: null },
    ])
    for (const table of [
      'production_maintenance_requests',
      'production_maintenance_worker_versions',
    ]) {
      const rows = await database
        .prepare(`SELECT count(*) AS total FROM ${table}`)
        .first<{ total: number }>()
      assert.equal(rows?.total, 0, table)
    }
    const unexpectedExpiryDefaults = await database
      .prepare('SELECT count(*) AS total FROM dojos WHERE dashboard_expiry_days IS NOT 7')
      .first<{ total: number }>()
    assert.equal(unexpectedExpiryDefaults?.total, 0)
    const reservationDefaults = await database.batch<{ total: number }>([
      database.prepare(`SELECT count(*) AS total FROM members
        WHERE reserved_period_id IS NOT NULL OR reserved_start_date IS NOT NULL`),
      database.prepare(`SELECT count(*) AS total FROM membership_refunds
        WHERE reservation_payment IS NOT NULL`),
    ])
    assert.deepEqual(
      reservationDefaults.map(({ results }) => results[0]?.total),
      [0, 0],
    )
    assert.deepEqual(await nonfinancialSnapshot(database), before.nonfinancial)
    for (const table of ['membership_products', 'membership_periods', 'membership_purchases']) {
      const converted = await database
        .prepare(
          `SELECT count(*) AS total,
             sum(CASE WHEN membership_type = 'months' AND weekly_attendance_days = 7 THEN 1 ELSE 0 END) AS converted
           FROM ${table}`,
        )
        .first<{ total: number; converted: number }>()
      assert(converted && converted.total > 0)
      assert.equal(converted.converted, converted.total)
    }
    const sessionTotals = await database
      .prepare('SELECT count(total_sessions) AS total FROM membership_products')
      .first<{ total: number }>()
    assert.equal(sessionTotals?.total, 0)
    const priorAttendance = await database
      .prepare('SELECT count(contract_type) AS total FROM attendances')
      .first<{ total: number }>()
    assert.equal(priorAttendance?.total, 0)
    const business = await prepareBackupBusiness(database)
    await verifyMoneyRemoval(database)
    const operationId = 'acb21afb-9741-4953-b281-4f9964c391ea'
    await database.batch([
      database.prepare("UPDATE dojos SET dashboard_expiry_days = 14 WHERE id = 'rouge-suwon'"),
      database
        .prepare(
          `UPDATE production_maintenance SET phase = 'failed', operation_id = ?,
                  workflow_run = '333' WHERE id = 1`,
        )
        .bind(operationId),
      database.prepare(`INSERT INTO production_maintenance_requests (id, kind, outcome)
                  VALUES ('fixture-maintenance-request', 'kiosk-attendance', 'unknown')`),
      database
        .prepare('INSERT INTO production_maintenance_worker_versions (id) VALUES (?)')
        .bind('e60d6ff6-a268-476a-8923-bf3aef3c662d'),
    ])
    return {
      snapshot: await readDatabaseSnapshot(database),
      business,
      views: await readBackupBusinessViews(database, business.actor),
    }
  })
  const mixedPath = join(rehearsalRoot, 'protected-mixed-backup', 'mixed.sql')
  const mixedDigest = await exportLocalBackup(migrated, mixedPath)
  const restored = await createLocalBackupTarget(join(rehearsalRoot, 'mixed-restored'))
  await restoreLocalBackup(migrated, restored, mixedPath, mixedDigest)
  await runLocalBackupCommand(restored, ['migrations', 'apply', 'DB'])
  await withLocalBackupDatabase(restored, async (database) => {
    assert.deepEqual(await readDatabaseSnapshot(database), mixed.snapshot)
    const expiryDays = await database
      .prepare("SELECT dashboard_expiry_days FROM dojos WHERE id = 'rouge-suwon'")
      .first('dashboard_expiry_days')
    assert.equal(expiryDays, 14)
    await verifyMoneyRemoval(database)
    assert.equal(await readBackupBusinessViews(database, mixed.business.actor), mixed.views)
    await verifyRestoredBusiness(database, mixed.business)
    await verifyDatabaseIntegrity(database)
  })
  assert.deepEqual(await withLocalBackupDatabase(legacy, readDatabaseSnapshot), before.snapshot)
  console.log(
    '구금액 SQL 복원→금액 4열·JSON 삭제, 모든 지점 결제 원문·멱등 영수증 보존, 신규 업무 혼합 백업 재복원·환불 이용 중지·출석 재확인 통과. 원격 실행 없음.',
  )
}
