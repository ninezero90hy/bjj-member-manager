import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import type { D1PreparedStatement, D1SessionConstraint } from '@cloudflare/workers-types'
import {
  ATTENDANCE_MEMBERSHIP_REFUNDED,
  REFUNDED_ATTENDANCE_CORRECTION_MESSAGE,
  parseAttendanceList,
  parseAttendanceMemberRange,
  parseAttendanceMembers,
  parseAttendanceRange,
  parseAttendanceSummary,
} from '../../src/domain/adminAttendance.ts'
import { sortMembers } from '../../src/domain/memberSort.ts'
import {
  expectAttendanceResponse,
  REFUND_TEST_BRANCH as branch,
  REFUND_TEST_RANGE as range,
  withRefundAttendanceFixture,
  type RefundAttendanceFixture,
} from './refunded-attendance-fixture.ts'

const day = range.endDate
const refundDay = '2027-02-04'
const query = new URLSearchParams(range)
const memberPath = (id: string) => `/members/${id}/attendances`
const beforeRefund = ['2027-02-01', '2027-02-02', '2027-02-03']
const correction = (date: string) => ({
  version: 1,
  checkedInAt: date + 'T02:00:00.000Z',
  reason: '격리 검증 시간 정정',
})

async function roster(
  fixture: RefundAttendanceFixture,
  filters?: Record<string, string>,
  today = day,
) {
  const selection = { ...range, endDate: today < day ? today : day, ...filters }
  const parameters = new URLSearchParams(selection)
  const response = await fixture.request(`/attendances/members?${parameters}`, today)
  return parseAttendanceMembers(
    await expectAttendanceResponse(response),
    branch,
    { startDate: selection.startDate, endDate: selection.endDate },
    filters?.q ?? '',
    filters?.includeExpired !== 'false',
    filters?.selectedMemberId,
    filters?.productIds?.split(','),
  )
}

async function history(fixture: RefundAttendanceFixture, member: string) {
  return parseAttendanceList(
    await expectAttendanceResponse(await fixture.request(memberPath(member), day)),
    branch,
    member,
    null,
  )
}

async function period(fixture: RefundAttendanceFixture, member: string) {
  const response = await fixture.request(`${memberPath(member)}/range?${query}`, day)
  return parseAttendanceMemberRange(await expectAttendanceResponse(response), branch, member, range)
}

test('#371 환불 후 조회·상품 필터·원본 보존·정정 기록을 격리 D1에서 대조한다', async () => {
  await withRefundAttendanceFixture(async (fixture) => {
    const name = '가상 환불과재구매'
    const member = await fixture.addMember(name)
    const oldProduct = await fixture.product('가상 기존 개월권')
    const newProduct = await fixture.product('가상 새 개월권')
    const oldPeriod = await fixture.buy(member, oldProduct, beforeRefund[0])
    const oldIds = []
    for (const date of beforeRefund) oldIds.push(await fixture.attend(member, date))
    const oldRows = await fixture.rows(member)
    expect(oldRows.map((row) => row.contract_period_id)).toEqual(Array(3).fill(oldPeriod))
    expect(
      (await roster(fixture, { endDate: beforeRefund[2] }, beforeRefund[2])).members[0].count,
    ).toBe(3)
    const correctedPath = `${memberPath(member)}/${oldIds[0]}`
    const originalKey = crypto.randomUUID()
    const saved = await expectAttendanceResponse(
      await fixture.request(correctedPath, beforeRefund[2], 'PATCH', correction(beforeRefund[0]), {
        key: originalKey,
      }),
    )
    const original = await fixture.rows(member)
    await fixture.refund(member, refundDay)
    expect(await fixture.rows(member)).toEqual(original)
    expect((await roster(fixture, { includeExpired: 'true', q: name }, refundDay)).members).toEqual(
      [],
    )
    const replay = await expectAttendanceResponse(
      await fixture.request(correctedPath, day, 'PATCH', correction(beforeRefund[0]), {
        key: originalKey,
      }),
    )
    expect(replay).toEqual({ ...saved, replayed: true })

    const newPeriod = await fixture.buy(member, newProduct, day)
    const newId = await fixture.attend(member, day)
    expect((await fixture.rows(member)).map((row) => row.contract_period_id)).toEqual([
      oldPeriod,
      oldPeriod,
      oldPeriod,
      newPeriod,
    ])
    for (const productIds of [undefined, newProduct, [oldProduct, newProduct].join(',')]) {
      const result = await roster(fixture, productIds ? { productIds } : {})
      expect(result.members).toMatchObject([
        { memberId: member, count: 1, lastAttendanceDate: day },
      ])
    }
    expect((await roster(fixture, { productIds: oldProduct })).members).toEqual([])
    expect(
      (await roster(fixture, { endDate: beforeRefund[2], q: name, includeExpired: 'true' }))
        .members,
    ).toEqual([])
    expect((await period(fixture, member)).entries.map(({ id }) => id)).toEqual([newId])
    const entries = (await history(fixture, member)).entries
    expect(entries.map(({ id, refundedMembership }) => [id, refundedMembership === true])).toEqual([
      [newId, false],
      ...oldIds.toReversed().map((id) => [id, true]),
    ])
    const summary = parseAttendanceSummary(
      await expectAttendanceResponse(await fixture.request(`/attendances/summary?${query}`, day)),
      branch,
      range,
    )
    expect(summary.totalAttendances).toBe(4)
    const full = parseAttendanceRange(
      await expectAttendanceResponse(await fixture.request(`/attendances?${query}`, day)),
      branch,
      range,
    )
    expect(full.entries.map(({ id }) => id)).toEqual([newId, ...oldIds.toReversed()])
    expect(full.entries.every(({ refundedMembership }) => refundedMembership === undefined)).toBe(
      true,
    )

    const rejected = await expectAttendanceResponse(
      await fixture.request(
        `${memberPath(member)}/${oldIds[2]}`,
        day,
        'PATCH',
        correction(beforeRefund[2]),
      ),
      409,
    )
    expect(rejected.code).toBe(ATTENDANCE_MEMBERSHIP_REFUNDED)
    expect((await fixture.rows(member)).slice(0, 3)).toEqual(original)
    const audit = await expectAttendanceResponse(
      await fixture.request(`${memberPath(member)}/changes`, day),
    )
    expect(audit.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ operation: 'attendance.corrected', attendanceId: oldIds[0] }),
      ]),
    )
    expect(audit.entries).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ operation: 'attendance.corrected', attendanceId: oldIds[2] }),
      ]),
    )
    await expectAttendanceResponse(
      await fixture.request(`${memberPath(member)}/${newId}`, day, 'PATCH', correction(day)),
    )
  })
})

test('#371 상품 재구매·자연 만료·미연결 복원 자료에 환불 판정을 소급하지 않는다', async () => {
  await withRefundAttendanceFixture(async (fixture) => {
    const member = await fixture.addMember('가상 여러 회원권')
    const sessions = await fixture.product('가상 횟수권', 'sessions')
    const month = await fixture.product('가상 개월권')
    const oldPeriod = await fixture.buy(member, sessions, '2027-02-01', '2027-02-01')
    const oldId = await fixture.attend(member, '2027-02-01')
    const newPeriod = await fixture.buy(member, sessions, '2027-02-02', '2027-02-02')
    const validId = await fixture.attend(member, '2027-02-02')
    await fixture.buy(member, month, '2027-02-03')
    const latestId = await fixture.attend(member, '2027-02-03')
    expect(
      (await roster(fixture, { productIds: sessions }, beforeRefund[2])).members,
    ).toMatchObject([{ memberId: member, count: 3, lastAttendanceDate: '2027-02-03' }])
    const untouched = await fixture.rows(member)
    const future = 'future-cancelled-period'
    await fixture.database.batch([
      fixture.database
        .prepare(
          `INSERT INTO membership_periods(id,dojo_id,member_id,start_date,end_date,status,created_at,updated_at)
        VALUES(?,?,?,?,?,'refunded',?,?)`,
        )
        .bind(
          future,
          branch,
          member,
          '2027-03-03',
          '2027-04-02',
          '2027-02-03T03:00:00.000Z',
          '2027-02-04T03:00:00.000Z',
        ),
      fixture.database
        .prepare(
          `INSERT INTO membership_refunds(id,dojo_id,member_id,period_id,refund_date,reason,created_by_admin_id,created_at)
        VALUES(?,?,?,?,?,?,?,?)`,
        )
        .bind(
          'future-refund',
          branch,
          member,
          future,
          refundDay,
          '가상 시작 전 예약권 환불',
          fixture.actor.adminId,
          '2027-02-04T03:00:00.000Z',
        ),
    ])
    expect((await period(fixture, member)).entries.map(({ id }) => id)).toEqual([
      latestId,
      validId,
      oldId,
    ])
    expect((await roster(fixture, { productIds: month })).members).toMatchObject([
      { memberId: member, count: 3, status: 'active' },
    ])
    expect(await fixture.rows(member)).toEqual(untouched)

    await fixture.refund(member, refundDay)
    expect(await fixture.rows(member)).toEqual(untouched)
    expect((await roster(fixture, { productIds: sessions })).members).toMatchObject([
      { memberId: member, count: 2, lastAttendanceDate: '2027-02-02' },
    ])
    expect((await roster(fixture, { productIds: month })).members).toEqual([])
    expect((await period(fixture, member)).entries.map(({ id }) => id)).toEqual([validId, oldId])

    // 이전 권에 환불이 있는 과거 상태와 이용기간 연결이 없었던 출석을 따로 재현한다.
    await fixture.database.batch([
      fixture.database
        .prepare("UPDATE membership_periods SET status='refunded' WHERE id=?")
        .bind(oldPeriod),
      fixture.database
        .prepare(
          `INSERT INTO membership_refunds(id,dojo_id,member_id,period_id,refund_date,reason,created_by_admin_id,created_at)
        VALUES(?,?,?,?,?,?,?,?)`,
        )
        .bind(
          'legacy-refund',
          branch,
          member,
          oldPeriod,
          '2027-02-02',
          '가상 과거 환불',
          fixture.actor.adminId,
          '2027-02-02T03:00:00.000Z',
        ),
    ])
    expect((await roster(fixture, { productIds: sessions })).members).toMatchObject([
      { memberId: member, count: 1, lastAttendanceDate: '2027-02-02' },
    ])
    expect((await period(fixture, member)).entries.map(({ id }) => id)).toEqual([validId])
    expect((await fixture.rows(member)).find(({ id }) => id === validId)?.contract_period_id).toBe(
      newPeriod,
    )
    await fixture.database
      .prepare(
        `UPDATE attendances SET contract_period_id=NULL,contract_product_id=NULL,
      contract_type=NULL,remaining_sessions_after=NULL WHERE id=?`,
      )
      .bind(oldId)
      .run()
    expect((await period(fixture, member)).entries.map(({ id }) => id)).toEqual([validId, oldId])
    expect(
      (await history(fixture, member)).entries.map(({ id, refundedMembership }) => [
        id,
        refundedMembership === true,
      ]),
    ).toEqual([
      [latestId, true],
      [validId, false],
      [oldId, false],
    ])
  })
})

test('#371 정정 사전 조회 뒤 환불이 먼저 확정되면 저장과 감사 기록을 남기지 않는다', async () => {
  await withRefundAttendanceFixture(async (fixture) => {
    const member = await fixture.addMember('가상 경합 검증')
    const product = await fixture.product('가상 경합 개월권')
    await fixture.buy(member, product, beforeRefund[0])
    const attendance = await fixture.attend(member, beforeRefund[0])
    const snapshot = await fixture.rows(member)
    const database = fixture.database
    let refundCommittedBeforeWrite = false
    const racingDatabase = new Proxy(database, {
      get(target, property, receiver) {
        if (property !== 'withSession') return Reflect.get(target, property, receiver)
        return (constraint: D1SessionConstraint) => {
          const session = target.withSession(constraint)
          return new Proxy(session, {
            get(target, property, receiver) {
              if (property !== 'batch') return Reflect.get(target, property, receiver)
              return async (statements: D1PreparedStatement[]) => {
                if (statements.length > 2) {
                  expect(refundCommittedBeforeWrite).toBe(false)
                  await fixture.refund(member, refundDay)
                  refundCommittedBeforeWrite = true
                }
                return target.batch(statements)
              }
            },
          })
        }
      },
    })
    const key = crypto.randomUUID()
    await expectAttendanceResponse(
      await fixture.request(
        `${memberPath(member)}/${attendance}`,
        day,
        'PATCH',
        correction(beforeRefund[0]),
        { db: racingDatabase, key },
      ),
      409,
    )
    expect(refundCommittedBeforeWrite).toBe(true)
    expect(await fixture.rows(member)).toEqual(snapshot)
    expect(
      await database
        .prepare("SELECT id FROM audit_logs WHERE target_id=? AND operation='attendance.corrected'")
        .bind(attendance)
        .first(),
    ).toBeNull()
    expect(
      await database
        .prepare('SELECT id FROM idempotency_requests WHERE idempotency_key=?')
        .bind(key)
        .first(),
    ).toBeNull()
    expect((await history(fixture, member)).entries[0].refundedMembership).toBe(true)
  })
})

async function connectAdmin(
  context: BrowserContext,
  origin: string,
  fixture: RefundAttendanceFixture,
  beforeDispatch?: (url: URL) => Promise<void>,
) {
  await context.addCookies([
    { name: 'bjj_admin', value: fixture.actor.credential, url: origin, httpOnly: true },
  ])
  await context.route('**/api/admin/**', async (route) => {
    const outgoing = route.request()
    const url = new URL(outgoing.url())
    expect(url.origin).toBe(origin)
    await beforeDispatch?.(url)
    const response = await fixture.dispatch(
      new Request(url, {
        method: outgoing.method(),
        headers: await outgoing.allHeaders(),
        body: outgoing.postData(),
      }),
      day,
    )
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    })
  })
}

async function openMemberAttendance(page: Page, member: string) {
  await page.goto(`/admin/${branch}/members/${member}`)
  await page.getByRole('tab', { name: '출석', exact: true }).click()
}

for (const width of [1440, 390]) {
  test(`#371 실제 관리자 화면 ${width}px에서 환불 후 목록과 회원 이력을 구분한다`, async ({
    page,
    context,
    baseURL,
  }, info) => {
    await withRefundAttendanceFixture(async (fixture) => {
      const name = '가상 출석 환불 회원'
      const member = await fixture.addMember(name)
      const item = await fixture.product('가상 1개월권')
      await fixture.buy(member, item, beforeRefund[0])
      for (const date of beforeRefund) await fixture.attend(member, date)
      await page.setViewportSize({ width, height: 950 })
      await page.clock.setFixedTime(new Date(day + 'T03:00:00.000Z'))
      expect(baseURL).toBeTruthy()
      await connectAdmin(context, String(baseURL), fixture)
      await openMemberAttendance(page, member)
      await page
        .getByRole('button', { name: beforeRefund[2] + ' 출석 시각 정정', exact: true })
        .click()
      const dialog = page.getByRole('dialog', { name: '출석 시각 정정' })
      await dialog.getByLabel('정정할 한국 시각').fill('11:30:00')
      await dialog.getByLabel('출석 정정 사유').fill('가상 관리자 정정')
      await fixture.refund(member, refundDay)
      await fixture.buy(member, item, day)
      await fixture.attend(member, day)
      await dialog.getByRole('button', { name: '저장', exact: true }).click()
      await expect(dialog.getByRole('alert')).toHaveText(REFUNDED_ATTENDANCE_CORRECTION_MESSAGE)
      await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeDisabled()
      await dialog.getByRole('button', { name: '취소', exact: true }).click()

      const table = page.getByRole('region', { name: '출석 기록 표', exact: true })
      await expect(table.getByText('환불된 회원권', { exact: true })).toHaveCount(3)
      for (const date of beforeRefund) {
        await expect(table.getByRole('button', { name: date + ' 출석 시각 정정' })).toBeDisabled()
      }
      await expect(table.getByRole('button', { name: day + ' 출석 시각 정정' })).toBeEnabled()
      const refundTag = table
        .getByRole('row')
        .filter({ hasText: beforeRefund[2] })
        .getByText('환불된 회원권', { exact: true })
      await refundTag.scrollIntoViewIfNeeded()
      await expect(refundTag).toBeInViewport()
      await page.screenshot({ path: info.outputPath('member-history.png') })
      await page.goto(`/admin/${branch}/attendance`)
      await page.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
      await page.getByRole('button', { name: name + ' 출석 기록 보기', exact: true }).click()
      const details = page.getByRole('region', { name: '선택 회원 출석 기록' })
      await expect(details).toContainText('기간 전체 총 1회')
      await expect(details.getByRole('cell', { name: day + ', 출석', exact: true })).toBeVisible()
      for (const date of beforeRefund)
        await expect(
          details.getByRole('cell', { name: date + ', 출석 없음', exact: true }),
        ).toBeVisible()
      await details.getByRole('button', { name: '상세 기록 보기' }).click()
      const records = page.getByRole('dialog', { name: '상세 출석 기록' })
      await expect(records.getByRole('row')).toHaveCount(2)
      await expect(records.getByRole('cell', { name: day, exact: true })).toBeVisible()
      for (const date of beforeRefund)
        await expect(records.getByRole('cell', { name: date, exact: true })).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('attendance-records.png') })
    })
  })
}

test('#371 목록을 연 뒤 환불되면 과거 목록과 선택 상세를 같이 갱신한다', async ({
  page,
  context,
  baseURL,
}) => {
  await withRefundAttendanceFixture(async (fixture) => {
    const name = '가상 조회 중 환불 회원'
    const member = await fixture.addMember(name)
    const product = await fixture.product('가상 조회 검증 상품')
    await fixture.buy(member, product, beforeRefund[0])
    await fixture.attend(member, beforeRefund[0])
    await page.clock.setFixedTime(new Date(day + 'T03:00:00.000Z'))
    expect(baseURL).toBeTruthy()
    let committed: Promise<void> | undefined
    await connectAdmin(context, String(baseURL), fixture, async (url) => {
      if (!url.pathname.endsWith(`${memberPath(member)}/range`)) return
      committed ??= fixture.refund(member, refundDay)
      await committed
    })
    await page.goto(`/admin/${branch}/attendance`)
    await page.getByRole('combobox', { name: '조회 기간', exact: true }).selectOption('1m')
    const chooser = page.getByRole('button', { name: name + ' 출석 기록 보기' })
    await chooser.click()
    await expect(chooser).toHaveCount(0)
    await expect(page.getByText('검색 결과가 없습니다.', { exact: true })).toBeVisible()
    await expect(page.getByRole('region', { name: '선택 회원 출석 기록' })).toHaveCount(0)
    expect(committed).toBeDefined()
    expect(await fixture.rows(member)).toHaveLength(1)
  })
})

test('#371 환불 후 다른 두 상품의 출석을 합산하고 최근일·횟수 순서를 갱신한다', async () => {
  await withRefundAttendanceFixture(async (fixture) => {
    const member = await fixture.addMember('가상 여러 상품 이용')
    const peer = await fixture.addMember('가상 정렬 비교')
    const first = await fixture.product('가상 상품 A')
    const second = await fixture.product('가상 상품 B', 'sessions')
    const third = await fixture.product('가상 상품 C')
    await fixture.buy(member, first, '2027-02-01')
    await fixture.attend(member, '2027-02-01')
    await fixture.refund(member, '2027-02-02')
    await fixture.buy(member, second, '2027-02-03', '2027-02-03')
    const secondId = await fixture.attend(member, '2027-02-03')
    await fixture.buy(member, third, '2027-02-04')
    const thirdIds = [
      await fixture.attend(member, '2027-02-05'),
      await fixture.attend(member, '2027-02-04'),
    ]
    await fixture.buy(peer, third, '2027-02-02')
    await fixture.attend(peer, '2027-02-02')
    await fixture.attend(peer, '2027-02-04')
    expect((await roster(fixture, { productIds: first })).members).toEqual([])
    expect((await roster(fixture, { productIds: second })).members).toMatchObject([
      { memberId: member, count: 3, lastAttendanceDate: '2027-02-05' },
    ])
    expect((await period(fixture, member)).entries.map(({ id }) => id)).toEqual([
      ...thirdIds,
      secondId,
    ])
    const ranks = async (today: string) => {
      const result = await roster(fixture, undefined, today)
      const sortable = result.members.map((entry) => ({
        ...entry,
        id: entry.memberId,
        attendanceCount: entry.count,
      }))
      return (['count', 'recent'] as const).map((sort) =>
        sortMembers(sortable, sort, today).map(({ id }) => id),
      )
    }
    expect(await ranks(day)).toEqual([
      [member, peer],
      [member, peer],
    ])
    await fixture.refund(member, '2027-02-06')
    expect(await ranks('2027-02-06')).toEqual([
      [peer, member],
      [peer, member],
    ])
    expect((await roster(fixture, undefined, '2027-02-06')).members).toMatchObject([
      { memberId: peer, count: 2, lastAttendanceDate: '2027-02-04' },
      { memberId: member, count: 1, lastAttendanceDate: '2027-02-03' },
    ])
  })
})
