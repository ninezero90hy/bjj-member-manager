import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import { createD1PreviewReader } from '../workers/preview.ts'

const DOJO = 'rouge-suwon'
const NOW = '2026-10-07T00:00:00.000Z'
const groups = [
  'periods',
  'purchases',
  'payments',
  'refunds',
  'pauses',
  'changes',
  'audit',
] as const
const terms = JSON.stringify({
  version: 'calendar-months-v1',
  startDayIncluded: true,
  weekendHolidayAutoExtension: false,
  minimumDaysGuaranteed: false,
  description: '가상 조건',
})

/** 독립 합성 회원별 경계 행을 삽입해 인증·가상 전체 조회의 순서와 범위를 대조한다. */
export async function verifyMemberHistoryBoundaries(database: D1Database, actor: MemberActor) {
  const history = createMemberHistoryStore(database)
  const preview = createD1PreviewReader(database)
  const audit = createMemberChangeStore(database)
  for (const group of groups) {
    const member = `qa79-${group}`
    const basePeriod = `${member}-base-period`
    const basePurchase = `${member}-base-purchase`
    await database
      .prepare(
        `INSERT INTO members (id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at) VALUES (?,?,?, '01012345678','5678','2026-10-01',?,?)`,
      )
      .bind(member, DOJO, member, NOW, NOW)
      .run()
    if (group === 'purchases' || group === 'payments' || group === 'pauses' || group === 'changes')
      await database
        .prepare(
          `INSERT INTO membership_periods (id,dojo_id,member_id,start_date,end_date,created_at,updated_at) VALUES (?,?,?,'2026-10-01','2026-10-31',?,?)`,
        )
        .bind(basePeriod, DOJO, member, NOW, NOW)
        .run()
    if (group === 'payments')
      await database
        .prepare(
          `INSERT INTO membership_purchases (id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at) VALUES (?,?,?,?,?,'가상 상품',1,?,'2026-10-01','2026-10-31',?,?,?)`,
        )
        .bind(
          basePurchase,
          DOJO,
          member,
          basePeriod,
          'rouge-suwon-month-1',
          terms,
          actor.adminId,
          NOW,
          NOW,
        )
        .run()
    for (let count = 0; count <= 21; count += 1) {
      if (count > 0) {
        const id = `${member}-${String(count).padStart(2, '0')}`
        const period = group === 'refunds' ? `${id}-period` : basePeriod
        if (group === 'periods' || group === 'refunds') {
          const periodId = group === 'periods' ? id : period
          await database
            .prepare(
              `INSERT INTO membership_periods (id,dojo_id,member_id,start_date,end_date,status,created_at,updated_at) VALUES (?,?,?,'2026-10-01','2026-10-31',?,?,?)`,
            )
            .bind(periodId, DOJO, member, group === 'refunds' ? 'refunded' : 'active', NOW, NOW)
            .run()
        }
        if (group === 'purchases')
          await database
            .prepare(
              `INSERT INTO membership_purchases (id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at) VALUES (?,?,?,?,?,?,1,?,'2026-10-01','2026-10-31',?,?,?)`,
            )
            .bind(
              id,
              DOJO,
              member,
              period,
              'rouge-suwon-month-1',
              id,
              terms,
              actor.adminId,
              NOW,
              NOW,
            )
            .run()
        if (group === 'payments')
          await database
            .prepare(
              `INSERT INTO payments (id,dojo_id,member_id,period_id,purchase_id,method,paid_at,notes,created_by_admin_id,created_at) VALUES (?,?,?,?,?,'cash',?,?,?,?)`,
            )
            .bind(id, DOJO, member, period, basePurchase, NOW, id, actor.adminId, NOW)
            .run()
        if (group === 'refunds')
          await database
            .prepare(
              `INSERT INTO membership_refunds (id,dojo_id,member_id,period_id,refund_date,reason,created_by_admin_id,created_at) VALUES (?,?,?,?,'2026-10-07',?,?,?)`,
            )
            .bind(id, DOJO, member, period, id, actor.adminId, NOW)
            .run()
        if (group === 'pauses')
          await database
            .prepare(
              `INSERT INTO membership_pauses (id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,granted_days,recovered_days,reason,status,created_by_admin_id,created_at,resolved_by_admin_id,resolved_at) VALUES (?,?,?,?,'2026-10-02','2026-10-02',1,1,?,'cancelled',?,?,?,?)`,
            )
            .bind(id, DOJO, member, period, id, actor.adminId, NOW, actor.adminId, NOW)
            .run()
        if (group === 'changes')
          await database
            .prepare(
              `INSERT INTO membership_period_changes (id,dojo_id,member_id,period_id,kind,before_start_date,before_end_date,after_start_date,after_end_date,before_status,after_status,days_delta,reason,created_by_admin_id,created_at) VALUES (?,?,?,?,'adjustment','2026-10-01','2026-10-31','2026-10-01','2026-10-31','active','active',0,?,?,?)`,
            )
            .bind(id, DOJO, member, period, id, actor.adminId, NOW)
            .run()
        if (group === 'audit')
          await database
            .prepare(
              `INSERT INTO audit_logs (id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,created_at) VALUES (?,?,?,?,'member_edit','member',?,?,?,?)`,
            )
            .bind(
              id,
              DOJO,
              member,
              actor.adminId,
              member,
              JSON.stringify({ name: id }),
              JSON.stringify({ name: `${id}-after` }),
              NOW,
            )
            .run()
      }
      if (![0, 20, 21].includes(count)) continue
      const expected = Array.from(
        { length: count },
        (_, index) => `${member}-${String(count - index).padStart(2, '0')}`,
      )
      if (group === 'audit') {
        const result = await audit.history(actor, DOJO, member, 1, NOW)
        assert.deepEqual(
          result.entries.map((row) => row.id),
          expected,
        )
        assert.equal(result.entries.at(-1)?.recordedBy, count ? '가상 회원 관리자' : undefined)
        if (count)
          assert.equal(result.entries.at(-1)?.beforeJson, JSON.stringify({ name: expected.at(-1) }))
        continue
      }
      const actual = await history.read(actor, DOJO, member, 1, NOW)
      const virtual = await preview.history(DOJO, member, 1)
      assert(actual && virtual)
      assert.deepEqual(
        actual[group].map((row) => row.id),
        expected,
      )
      assert.deepEqual(
        virtual[group].map((row) => row.id),
        expected,
      )
      assert.equal(new Set(actual[group].map((row) => row.id)).size, count)
      assert.deepEqual(await history.read(actor, DOJO, member, 2, NOW), actual)
      assert.equal(await history.read(actor, 'rouge-gwangju', member, 1, NOW), undefined)
      if (count && group === 'purchases')
        assert.equal(actual.purchases.at(-1)?.productName, expected.at(-1))
      if (count && group === 'payments') assert.equal(actual.payments.at(-1)?.note, expected.at(-1))
      if (count && group === 'refunds') assert.equal(actual.refunds.at(-1)?.reason, expected.at(-1))
      if (count && group === 'pauses') assert.equal(actual.pauses.at(-1)?.reason, expected.at(-1))
      if (count && group === 'changes') assert.equal(actual.changes.at(-1)?.reason, expected.at(-1))
    }
  }
}
