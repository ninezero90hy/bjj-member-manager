import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../workers/members/registration.ts'
import { readAdminDashboard } from '../workers/dashboard/queries.ts'
import { assertRawAdminDashboard } from './verify-admin-dashboard-raw.ts'

/** 다지점·동명·같은 뒤4에서 현재 기간 최신 구매 한 행과 집계 불변을 검사한다. */
export async function verifyDashboardDisplay(database: D1Database, actor: MemberActor) {
  const today = '2026-10-07'
  const now = `${today}T00:00:00.000Z`
  const fixtures: { memberId: string; periodId: string; dojoId: string }[] = []
  for (const dojoId of ['rouge-suwon', 'rouge-gwangju']) {
    const productId = crypto.randomUUID()
    await database
      .prepare(
        `INSERT INTO membership_products(id,dojo_id,name,duration_months,sales_terms,created_at,updated_at)
       VALUES(?,?,?,1,'{}',?,?)`,
      )
      .bind(productId, dojoId, '현재 카탈로그 이름', now, now)
      .run()
    for (let index = 0; index < 2; index += 1) {
      const memberId = crypto.randomUUID(),
        periodId = crypto.randomUUID()
      fixtures.push({ memberId, periodId, dojoId })
      await database.batch([
        database
          .prepare(
            `INSERT INTO members(id,dojo_id,name,phone,phone_last4,registered_date,created_at,updated_at)
          VALUES(?,?,'동명 합성회원','01012340000','0000','2024-02-29',?,?)`,
          )
          .bind(memberId, dojoId, now, now),
        database
          .prepare(
            `INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,created_at,updated_at)
          VALUES(?,?,?,'2026-10-01',?,?,?)`,
          )
          .bind(periodId, dojoId, memberId, today, now, now),
        database
          .prepare('UPDATE members SET current_period_id=? WHERE id=? AND dojo_id=?')
          .bind(periodId, memberId, dojoId),
      ])
      if (index === 1) continue
      const oldPeriod = crypto.randomUUID()
      await database
        .prepare(
          `INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,created_at,updated_at)
        VALUES(?,?,?,'2026-09-01','2026-09-30',?,?)`,
        )
        .bind(oldPeriod, dojoId, memberId, now, now)
        .run()
      for (const [suffix, period, stamp, name] of [
        ['a', periodId, now, '동시각 이전 스냅샷'],
        ['b', periodId, now, `${dojoId} 판매 당시 이름`],
        ['z', periodId, '2026-10-06T00:00:00.000Z', '이전시각 큰 ID'],
        ['other', oldPeriod, '2026-10-08T00:00:00.000Z', '과거기간 더 최신 구매'],
      ]) {
        await database
          .prepare(
            `INSERT INTO membership_purchases(
          id,dojo_id,member_id,period_id,product_id,product_name_snapshot,duration_months_snapshot,
          sales_terms_snapshot_json,calculated_start_date,calculated_end_date,created_by_admin_id,purchased_at,created_at)
          VALUES(?,?,?,?,?,?,1,'{}','2026-10-01',?,?,?,?)`,
          )
          .bind(
            `${memberId}-${suffix}`,
            dojoId,
            memberId,
            period,
            productId,
            name,
            today,
            actor.adminId,
            stamp,
            stamp,
          )
          .run()
      }
    }
  }
  for (const dojoId of ['rouge-suwon', 'rouge-gwangju']) {
    const result = await readAdminDashboard(database, actor, dojoId, today, now)
    assertRawAdminDashboard(result)
    const own = fixtures.filter((fixture) => fixture.dojoId === dojoId)
    for (const [index, fixture] of own.entries()) {
      assert.deepEqual(
        result.members.find((member) => member.id === fixture.memberId),
        {
          id: fixture.memberId,
          name: '동명 합성회원',
          endDate: today,
          phone: '01012340000',
          phoneLast4: '0000',
          registeredDate: '2024-02-29',
          updatedAt: now,
          lastAttendanceDate: null,
          attendanceCount: 0,
          productName: index === 0 ? `${dojoId} 판매 당시 이름` : null,
        },
      )
    }
    for (const foreign of fixtures.filter((fixture) => fixture.dojoId !== dojoId))
      assert(!result.members.some((member) => member.id === foreign.memberId))
    assert.equal(result.members.length, result.expiringCount)
    assert.equal(new Set(result.members.map((member) => member.id)).size, result.expiringCount)
  }
  for (const fixture of fixtures)
    await database
      .prepare('UPDATE members SET withdrawn_at=? WHERE id=? AND dojo_id=?')
      .bind(now, fixture.memberId, fixture.dojoId)
      .run()
  console.log(
    '현황 표시: 다지점·동명/같은 뒤4·선행0·현재기간 최신시각/ID·구매없음·카탈로그 분리 통과.',
  )
}
