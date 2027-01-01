import { expect, test, type BrowserContext, type Page, type TestInfo } from '@playwright/test'
import { expectUnchanged } from '../../scripts/membership-regression/businessState.ts'
import { adminAuthResponse } from '../../workers/auth/router.ts'
import { memberManagementResponse } from '../../workers/members/router.ts'
import { productManagementResponse } from '../../workers/products/router.ts'
import { adminAttendanceResponse } from '../../workers/attendance/admin-router.ts'
import {
  atNoon,
  INITIAL_DAY,
  FIRST_EXPIRY,
  openIsolatedPrepaidFixture,
  type PrepaidFixture,
} from '../../scripts/membership-regression/prepaid-fixture.ts'

const today = '2027-02-25'
const now = atNoon(today)
const reserve = '회원권 예약 구매'
const refund = '예약 회원권 환불'
const pause = '휴회 등록'
const pauseNow = '당일 휴회'
const currentRefund = '환불 처리'
const withdraw = '탈퇴 처리'
const adjust = '이용기간 변경'
type Action =
  | typeof reserve
  | typeof refund
  | typeof pause
  | typeof adjust
  | typeof pauseNow
  | typeof currentRefund
  | typeof withdraw

/** 두 페이지의 세션과 실제 업무 요청을 동일한 임시 D1에 전달한다. */
async function connectAdmin(
  context: BrowserContext,
  origin: string,
  fixture: PrepaidFixture,
  simultaneous = false,
  requestTime = () => now,
) {
  const { database, actor, branch } = fixture
  await database.batch([
    database
      .prepare("UPDATE admins SET display_name='가상 관리자',email='admin@example.test' WHERE id=?")
      .bind(actor.adminId),
    database
      .prepare("UPDATE dojos SET slug='local-test',name='가상 검증점' WHERE id=?")
      .bind(branch),
  ])
  await context.addCookies([
    { name: 'bjj_admin', value: actor.credential, url: origin, httpOnly: true },
  ])
  const env = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'isolated-prepaid-fixture',
    AUTH_ORIGIN: origin,
  }
  const clock = { now: () => new Date(requestTime()) }
  const waiting: Array<() => void> = []
  await context.route('**/api/admin/**', async (route) => {
    const outgoing = route.request()
    const url = new URL(outgoing.url())
    expect(url.origin).toBe(origin)
    const request = new Request(url, {
      method: outgoing.method(),
      headers: await outgoing.allHeaders(),
      body: outgoing.postData(),
    })
    // 두 제출을 모두 받은 뒤에야 같은 D1의 실제 업무 라우터로 넘긴다.
    if (
      simultaneous &&
      request.method === 'POST' &&
      /\/(purchases|reservation-refunds)$/.test(url.pathname)
    ) {
      await new Promise<void>((resume) => {
        waiting.push(resume)
        if (waiting.length < 2) return
        for (const release of waiting) release()
      })
    }
    const response = await (() => {
      if (!url.pathname.startsWith('/api/admin/dojos/'))
        return adminAuthResponse(request, env, clock)
      if (url.pathname.endsWith('/products')) return productManagementResponse(request, env, clock)
      if (url.pathname.includes('/attendances')) return adminAttendanceResponse(request, env, clock)
      return memberManagementResponse(request, env, clock)
    })()
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    })
  })
}

async function prepare(page: Page, action: Action, productId: string) {
  if (action === withdraw) {
    await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
    await page.getByRole('dialog').getByRole('checkbox').check()
    return
  }
  const title = action === pauseNow ? pause : action
  if (action !== reserve) await page.getByText('다른 처리', { exact: true }).click()
  await page.getByRole('button', { name: title, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: title, exact: true })
  if (action === reserve) {
    await dialog.getByRole('combobox', { name: '상품' }).selectOption(productId)
    await expect(dialog.getByLabel('시작일', { exact: true })).toHaveValue('2027-03-01')
    await dialog.getByRole('checkbox').check()
  }
  if (action === pause) {
    await dialog.getByLabel('휴회 시작일', { exact: true }).fill('2027-02-26')
    await dialog.getByLabel('휴회 종료일', { exact: true }).fill('2027-02-26')
  }
  if (action === adjust) {
    await dialog.getByLabel('새 마지막 이용일').fill('2027-03-02')
    await dialog.getByLabel('변경 사유').fill('가상 이틀 연장')
  }
  if (action === pause || action === pauseNow || action === adjust)
    await dialog.getByRole('checkbox').check()
  if (action === refund || action === currentRefund) {
    await dialog.getByLabel('환불 사유').fill('가상 지급 완료')
    if (action === refund) await expect(dialog.getByLabel('실제 환불일')).toHaveValue(today)
    await dialog.getByRole('checkbox', { name: /지급 또는 카드 취소/ }).check()
  }
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toBeEnabled()
}

async function save(page: Page, action: Action | '회원 정보 수정') {
  const pending = page.waitForResponse(
    (response) => response.request().method() !== 'GET' && response.url().includes('/members/'),
  )
  await page
    .getByRole('dialog')
    .getByRole('button', { name: action === withdraw ? withdraw : '저장', exact: true })
    .click()
  return pending
}

async function submitTogether(pages: Page[], action: Action) {
  const responses = await Promise.all(pages.map((page) => save(page, action)))
  const keys = responses.map((response) => response.request().headers()['idempotency-key'])
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBeTruthy()
  expect(keys[0]).not.toBe(keys[1])
  expect(responses.map((r) => r.status()).sort()).toEqual([200, 409])
  return pages[responses.findIndex((r) => r.status() === 409)]
}

async function capture(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
}

async function verifyConflict(page: Page, info: TestInfo) {
  const dialog = page.getByRole('alertdialog', { name: '이번 변경은 저장되지 않았어요.' })
  const inline = page
    .getByRole('alert')
    .filter({ hasText: '다른 변경이 반영됐습니다. 최신 정보를 다시 불러온 뒤 확인해주세요.' })
  const notice = dialog.or(inline)
  await expect(notice).toBeVisible()
  await capture(page, info, 'blocked')
  const message = await notice.innerText()
  if (await dialog.isVisible()) {
    await dialog.getByRole('button').click()
    await expect(dialog).toHaveCount(0)
  }
  return message
}

async function verifyCounts(
  fixture: PrepaidFixture,
  memberId: string,
  total: number,
  pauses: number,
) {
  const counts = await fixture.database
    .prepare(
      `SELECT
  (SELECT count(*) FROM membership_periods WHERE member_id=?1) AS periods,
  (SELECT count(*) FROM membership_purchases WHERE member_id=?1) AS purchases,
  (SELECT count(*) FROM payments WHERE member_id=?1) AS payments,
  (SELECT count(*) FROM membership_pauses WHERE member_id=?1) AS pauses`,
    )
    .bind(memberId)
    .first()
  expect(counts).toEqual({ periods: total, purchases: total, payments: total, pauses })
}

const statusAfterSave: Record<Action, string> = {
  [reserve]: '이용 중',
  [refund]: '이용 중',
  [pause]: '이용 중',
  [pauseNow]: '휴회',
  [adjust]: '이용 중',
  [currentRefund]: '환불 · 이용 중지',
  [withdraw]: '탈퇴',
}

const scenarios: [Action, Action][] = [
  [reserve, reserve],
  [refund, refund],
]
for (const action of [pause, pauseNow, adjust, currentRefund, withdraw] as const) {
  scenarios.push([reserve, action], [action, reserve])
}

for (const [first, second] of scenarios) {
  test('#370 두 창 · ' + first + ' → ' + second, async ({ page, context, baseURL }, info) => {
    test.setTimeout(60000)
    if (!baseURL) throw new Error('로컬 주소가 없습니다.')
    const { fixture, dispose } = await openIsolatedPrepaidFixture()
    try {
      await connectAdmin(context, baseURL, fixture, first === second)
      const member = await fixture.addMember()
      const current = await fixture.product(7)
      const next = await fixture.product(3, 3)
      await fixture.buy(member, current, INITIAL_DAY)
      if (first === refund) await fixture.buy(member, next, today, { reserveNext: true })
      const [original, booked] = await fixture.purchaseRows(member)
      const other = await context.newPage()
      const pages = [page, other]
      await Promise.all(
        pages.map(async (p, index) => {
          await p.clock.setFixedTime(new Date(now))
          await p.goto('/admin/local-test/members/' + member.id)
          await prepare(p, index === 0 ? first : second, next.id)
          await capture(p, info, 'before-' + index)
        }),
      )
      const loser = await (async () => {
        if (first === second) return submitTogether(pages, first)
        expect((await save(page, first)).status()).toBe(200)
        const late = await expectUnchanged(fixture.database, first + ' → ' + second, () =>
          save(other, second),
        )
        expect(late.status()).toBe(409)
        return other
      })()
      const winner = loser === page ? other : page
      await expect(winner.getByRole('dialog')).toHaveCount(0)
      await capture(winner, info, 'success')
      const message = await verifyConflict(loser, info)
      const memberNow = await fixture.profile(member, today)
      const paid = await fixture.purchaseRows(member)
      const reserved = first === reserve
      expect(paid).toHaveLength(reserved || first === refund ? 2 : 1)
      expect(paid[0]).toEqual(original)
      await verifyCounts(
        fixture,
        member.id,
        paid.length,
        first === pause || first === pauseNow ? 1 : 0,
      )
      if (first === refund) expect(paid[1]).toEqual(booked)
      const { results: refunds } = await fixture.database
        .prepare('SELECT period_id FROM membership_refunds WHERE member_id=?')
        .bind(member.id)
        .all()
      const expectedRefunds = []
      if (first === refund) expectedRefunds.push({ period_id: booked.periodId })
      if (first === currentRefund) expectedRefunds.push({ period_id: original.periodId })
      expect(refunds).toEqual(expectedRefunds)
      if (reserved) {
        expect(memberNow.reservation).toMatchObject({
          type: 'membership',
          periodId: paid[1].periodId,
          startDate: '2027-03-01',
          endDate: '2027-05-31',
        })
      }
      if (!reserved) expect(memberNow.reservation?.type).not.toBe('membership')
      if (first === adjust) expect(memberNow.membership?.endDate).toBe('2027-03-02')
      if (first === pause)
        expect(memberNow.reservation).toMatchObject({
          type: 'pause',
          startDate: '2027-02-26',
          endDate: '2027-02-26',
        })
      if (first === pause || first === pauseNow)
        expect(memberNow.membership?.endDate).toBe('2027-03-01')
      if (first === pauseNow) expect(memberNow.status).toBe('paused')
      if (first === currentRefund) expect(memberNow.status).toBe('refunded')
      if (first === withdraw) expect(memberNow.status).toBe('withdrawn')
      if (first !== withdraw) expect(memberNow.membership?.id).toBe(original.periodId)
      if (reserved || first === refund) {
        expect(memberNow.membership?.endDate).toBe(FIRST_EXPIRY)
        expect(memberNow.status).toBe('active')
      }
      await loser.reload()
      const summary = loser.getByRole('region', { name: '회원 요약', exact: true })
      await expect(
        summary.getByRole('heading', { name: '합성 예약 검증 ' + member.lastFour, exact: true }),
      ).toBeVisible()
      await expect(summary.getByText(statusAfterSave[first], { exact: true })).toBeVisible()
      if (first === currentRefund)
        await expect(
          summary.getByRole('button', { name: '새 회원권 등록', exact: true }),
        ).toBeEnabled()
      if (first === withdraw)
        await expect(
          summary.getByRole('button', { name: /회원권 (예약 구매|등록|추가 구매)/ }),
        ).toHaveCount(0)
      if (first === pause || first === pauseNow)
        await expect(summary.getByRole('button', { name: reserve, exact: true })).toBeDisabled()
      await expect(loser.getByRole('heading', { name: '예약 회원권', exact: true })).toHaveCount(
        reserved ? 1 : 0,
      )
      if (reserved) {
        await expect(loser.getByRole('button', { name: reserve, exact: true })).toBeDisabled()
        await expect(summary.getByText('2027-05-31', { exact: true })).toBeVisible()
      }
      if (first === refund)
        await expect(loser.getByRole('button', { name: reserve, exact: true })).toBeEnabled()
      if (first === pause || first === pauseNow || first === adjust)
        await expect(
          summary.getByText(first === adjust ? '2027-03-02' : '2027-03-01', { exact: true }),
        ).toBeVisible()
      await capture(loser, info, 'reloaded')
      console.log(
        '#370 두 창',
        first,
        '→',
        second,
        200,
        409,
        memberNow.status,
        memberNow.membership?.endDate,
        '구매·결제',
        paid.length,
        '환불',
        refunds.length,
        message.replaceAll('\n', ' '),
      )
    } finally {
      await dispose()
    }
  })
}

test('#370 두 창 · 환불 후 동일 상품을 다시 예약해도 이전 창이 새 예약을 환불할 수 없다', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.setTimeout(60000)
  if (!baseURL) throw new Error('로컬 주소가 없습니다.')
  const { fixture, dispose } = await openIsolatedPrepaidFixture()
  try {
    await connectAdmin(context, baseURL, fixture)
    const member = await fixture.addMember()
    const next = await fixture.product(3, 3)
    await fixture.buy(member, await fixture.product(7), INITIAL_DAY)
    await fixture.buy(member, next, today, { reserveNext: true })
    const before = await fixture.purchaseRows(member)
    const other = await context.newPage()
    for (const [index, window] of [page, other].entries()) {
      await window.clock.setFixedTime(new Date(now))
      await window.goto('/admin/local-test/members/' + member.id)
      await prepare(window, refund, next.id)
      await capture(window, info, 'before-' + index)
    }
    expect((await save(page, refund)).status()).toBe(200)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await prepare(page, reserve, next.id)
    expect((await save(page, reserve)).status()).toBe(200)
    await expect(page.getByRole('heading', { name: '예약 회원권', exact: true })).toBeVisible()
    await capture(page, info, 'success')
    const failed = await expectUnchanged(fixture.database, '구 예약권 재환불', () =>
      save(other, refund),
    )
    expect(failed.status()).toBe(409)
    const message = await verifyConflict(other, info)
    await other.reload()
    await expect(other.getByRole('heading', { name: '예약 회원권', exact: true })).toBeVisible()
    await expect(other.getByRole('button', { name: reserve, exact: true })).toBeDisabled()
    await capture(other, info, 'reloaded')
    const paid = await fixture.purchaseRows(member)
    expect(paid.slice(0, 2)).toEqual(before)
    expect(paid).toHaveLength(3)
    const [, old, rebooked] = paid
    expect(rebooked.productId).toBe(old.productId)
    expect(rebooked.periodId).not.toBe(old.periodId)
    expect([rebooked.startDate, rebooked.endDate]).toEqual([old.startDate, old.endDate])
    expect((await fixture.profile(member, today)).reservation).toMatchObject({
      type: 'membership',
      periodId: rebooked.periodId,
    })
    const refunds = await fixture.database
      .prepare('SELECT period_id FROM membership_refunds WHERE member_id=?')
      .bind(member.id)
      .all()
    expect(refunds.results).toEqual([{ period_id: old.periodId }])
    await verifyCounts(fixture, member.id, 3, 0)
    console.log(
      '#370 두 창 재예약',
      '환불된 기간',
      old.periodId,
      '보존된 새 예약',
      rebooked.periodId,
      message.replaceAll('\n', ' '),
    )
  } finally {
    await dispose()
  }
})

test('#370 예약 환불은 수정한 날짜와 자정을 넘긴 날을 실제 환불일로 기록한다', async ({
  page,
  context,
  baseURL,
}, info) => {
  test.setTimeout(60000)
  if (!baseURL) throw new Error('로컬 주소가 없습니다.')
  const { fixture, dispose } = await openIsolatedPrepaidFixture()
  try {
    let instant = now
    await connectAdmin(context, baseURL, fixture, false, () => instant)
    const member = await fixture.addMember()
    const next = await fixture.product(3, 3)
    await fixture.buy(member, await fixture.product(7), INITIAL_DAY)
    const paidRefundDate = '2027-02-24'
    await fixture.buy(member, next, paidRefundDate, { reserveNext: true })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.clock.setFixedTime(new Date(now))
    await page.goto('/admin/local-test/members/' + member.id)

    const dialog = page.getByRole('dialog', { name: refund, exact: true })
    const date = dialog.getByLabel('실제 환불일', { exact: true })
    const reason = dialog.getByLabel('환불 사유')
    const confirmation = dialog.getByRole('checkbox', { name: /지급 또는 카드 취소/ })
    const saveButton = dialog.getByRole('button', { name: '저장', exact: true })
    const paidReason = '가상 카드 취소 완료'
    const todayReason = '가상 당일 환불 완료'
    await page.getByText('다른 처리', { exact: true }).click()
    await page.getByRole('button', { name: refund, exact: true }).click()
    await expect(date).toHaveValue(today)
    await expect(confirmation).not.toBeChecked()
    await dialog.screenshot({ path: info.outputPath('reservation-refund-default-date.png') })
    await reason.fill(paidReason)
    await date.fill(paidRefundDate)
    await expect(saveButton).toBeDisabled()
    await confirmation.check()
    await expect(saveButton).toBeEnabled()
    await dialog.screenshot({ path: info.outputPath('reservation-refund-with-payment.png') })
    expect((await save(page, refund)).status()).toBe(200)
    await expect(dialog).toHaveCount(0)

    await prepare(page, reserve, next.id)
    expect((await save(page, reserve)).status()).toBe(200)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    const before = await fixture.purchaseRows(member)
    await expect(page.getByRole('heading', { name: '예약 회원권', exact: true })).toBeVisible()
    const nextDay = '2027-02-26'
    instant = '2027-02-25T15:00:00.000Z'
    await page.clock.setFixedTime(new Date(instant))
    await page.getByText('다른 처리', { exact: true }).click()
    await page.getByRole('button', { name: refund, exact: true }).click()
    await expect(date).toHaveValue(nextDay)
    await reason.fill(todayReason)
    await date.fill('')
    await confirmation.check()
    await expect(saveButton).toBeDisabled()
    await date.fill(nextDay)
    await expect(confirmation).not.toBeChecked()
    await confirmation.check()
    expect((await save(page, refund)).status()).toBe(200)
    await expect(dialog).toHaveCount(0)
    expect(await fixture.purchaseRows(member)).toEqual(before)
    expect((await fixture.profile(member, today)).membership?.id).toBe(before[0].periodId)

    const rows = await fixture.database
      .prepare(
        'SELECT period_id, reservation_payment, refund_date, reason FROM membership_refunds WHERE member_id=? ORDER BY refund_date',
      )
      .bind(member.id)
      .all()
    expect(rows.results).toEqual([
      {
        period_id: before[1].periodId,
        reservation_payment: 'collected',
        refund_date: paidRefundDate,
        reason: paidReason,
      },
      {
        period_id: before[2].periodId,
        reservation_payment: 'collected',
        refund_date: nextDay,
        reason: todayReason,
      },
    ])

    const history = page.getByRole('region', { name: '회원권 이력', exact: true })
    await history.getByRole('tab', { name: '환불 이력', exact: true }).click()
    const table = history.getByRole('table', { name: '환불 이력', exact: true })
    for (const [entryReason, expectedDate] of [
      [paidReason, paidRefundDate],
      [todayReason, nextDay],
    ]) {
      const row = table.getByRole('row').filter({ hasText: entryReason })
      await expect(row.getByRole('cell').nth(0)).toHaveText(refund)
      await expect(row.getByRole('cell').nth(2)).toHaveText(expectedDate)
    }
    await table.screenshot({ path: info.outputPath('reservation-refund-history.png') })
  } finally {
    await dispose()
  }
})

test('#382 횟수권 휴회 등록과 마지막 출석 후 취소 이력', async ({
  page,
  context,
  baseURL,
}, info) => {
  if (!baseURL) throw new Error('로컬 주소가 없습니다.')
  const { fixture, dispose } = await openIsolatedPrepaidFixture()
  try {
    await connectAdmin(context, baseURL, fixture)
    const member = await fixture.sessionMember()
    await page.clock.setFixedTime(new Date(now))
    await page.goto('/admin/local-test/members/' + member.id)
    await prepare(page, pause, '')
    const notice = page.getByText(
      '휴회 시작 전에 남은 횟수를 모두 사용하면 휴회 예약이 자동 취소됩니다.',
    )
    await expect(notice).toBeVisible()
    await capture(page, info, 'pause-form')
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(notice).toBeVisible()
    await capture(page, info, 'pause-mobile')
    await page.setViewportSize({ width: 1440, height: 900 })
    expect((await save(page, pause)).status()).toBe(200)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect(page.getByRole('button', { name: reserve, exact: true })).toBeDisabled()
    await page.getByText('다른 처리', { exact: true }).click()
    for (const name of [pause, adjust, '남은 횟수 변경'])
      await expect(page.getByRole('button', { name, exact: true })).toBeDisabled()
    await expect(page.getByText(/^예약 휴회\(/).first()).toBeVisible()
    await fixture.manual(member, now)
    await page.reload()
    await expect(page.getByRole('button', { name: '새 회원권 등록', exact: true })).toBeEnabled()
    await expect(page.getByText(/^예약 휴회\(/)).toHaveCount(0)
    await page.getByText('다른 처리', { exact: true }).click()
    await expect(page.getByRole('button', { name: adjust, exact: true })).toBeDisabled()
    await page.keyboard.press('Escape')
    await page.getByRole('tab', { name: '휴회 이력', exact: true }).click()
    const table = page.getByRole('table', { name: '휴회 이력' })
    for (const label of [
      '횟수권 만료로 인한 취소',
      '시스템',
      '1일 (연장 미적용)',
      '휴회 시작 전 마지막 출석으로 잔여 횟수가 0회가 되었습니다.',
    ])
      await expect(table.getByText(label, { exact: true })).toBeVisible()
    await capture(page, info, 'pause-cancelled')
    await page.getByRole('tab', { name: '횟수권 통합 이력', exact: true }).click()
    await expect(
      page
        .getByRole('tabpanel', { name: '횟수권 통합 이력', exact: true })
        .getByText('횟수 소진으로 만료', { exact: true }),
    ).toBeVisible()
    await expect(
      page
        .getByRole('tabpanel', { name: '횟수권 통합 이력', exact: true })
        .getByText('출석 차감', { exact: true }),
    ).toBeVisible()
    await capture(page, info, 'session-history')
  } finally {
    await dispose()
  }
})

test('#382 두 창 · 한 창에서 휴회 예약 후 기존 창의 탈퇴 저장 차단', async ({
  page,
  context,
  baseURL,
}, info) => {
  if (!baseURL) throw new Error('로컬 주소가 없습니다.')
  const { fixture, dispose } = await openIsolatedPrepaidFixture()
  try {
    await connectAdmin(context, baseURL, fixture)
    const member = await fixture.sessionMember(2)
    const other = await context.newPage()
    for (const tab of [page, other]) {
      await tab.clock.setFixedTime(new Date(now))
      await tab.goto('/admin/local-test/members/' + member.id)
    }
    await prepare(page, withdraw, '')
    await prepare(other, pause, '')
    expect((await save(other, pause)).status()).toBe(200)
    const late = await expectUnchanged(fixture.database, '휴회 예약 후 기존 창 탈퇴', () =>
      save(page, withdraw),
    )
    expect(late.status()).toBe(409)
    await verifyConflict(page, info)
    expect((await fixture.profile(member, today)).reservation?.type).toBe('pause')
  } finally {
    await dispose()
  }
})

const withdrawalCases = [
  ['예약', '취소'],
  ['예약', '환불'],
  ['진행', '조기 복귀'],
  ['진행', '환불'],
  ['진행', '자연 종료'],
] as const

for (const type of ['개월권', '횟수권']) {
  for (const [phase, resolution] of withdrawalCases) {
    test(`#382 ${type} 휴회 ${phase} 중 탈퇴 차단 · ${resolution} 뒤 허용`, async ({
      page,
      context,
      baseURL,
    }, info) => {
      if (!baseURL) throw new Error('로컬 주소가 없습니다.')
      const { fixture, dispose } = await openIsolatedPrepaidFixture()
      try {
        let day = today
        await connectAdmin(context, baseURL, fixture, false, () => atNoon(day))
        const member =
          type === '횟수권' ? await fixture.sessionMember(2) : await fixture.addMember()
        if (type === '개월권') await fixture.buy(member, await fixture.product(3), INITIAL_DAY)
        const bookedOn = '2027-02-15'
        const pending = phase === '예약'
        const registered = await fixture.send(member, '/pauses', bookedOn, {
          ...(await fixture.versions(member, bookedOn)),
          expectedToday: bookedOn,
          startDate: pending ? '2027-02-26' : '2027-02-23',
          endDate: '2027-02-27',
          reason: '합성 휴회',
        })
        expect(registered.status).toBe(200)
        if (resolution === '자연 종료') day = '2027-02-27'
        await page.clock.setFixedTime(new Date(atNoon(day)))
        if (type === '횟수권') await page.setViewportSize({ width: 390, height: 844 })
        await page.goto('/admin/local-test/members/' + member.id)
        await page.getByRole('button', { name: '회원 정보 수정', exact: true }).click()
        const dialog = page.getByRole('dialog')
        await expect(dialog.getByRole('checkbox')).toBeDisabled()
        await expect(dialog.getByRole('button', { name: withdraw })).toBeDisabled()
        await expect(
          dialog.getByText(pending ? /예약한 휴회를 취소/ : /휴회 조기 복귀/),
        ).toBeVisible()
        await capture(page, info, 'withdrawal-blocked')
        await dialog.getByLabel('메모').fill('휴회 중 정보 수정')
        expect((await save(page, '회원 정보 수정')).status()).toBe(200)
        await expect(dialog).toHaveCount(0)
        const current = await fixture.profile(member, day)
        expect(current.note).toBe('휴회 중 정보 수정')
        const denied = await expectUnchanged(fixture.database, '휴회 중 탈퇴', () =>
          fixture.send(member, '/withdraw', day, { version: current.version }),
        )
        expect(denied.status).toBe(409)
        expect(await denied.json()).toMatchObject({ code: 'CONFLICT' })
        const versions = await fixture.versions(member, day)
        if (resolution === '환불') {
          const result = await fixture.send(member, '/refunds', day, {
            ...versions,
            refundDate: day,
            reason: '가상 환불',
          })
          expect(result.status).toBe(200)
        }
        if (resolution === '취소' || resolution === '조기 복귀') {
          const id = await fixture.database
            .prepare('SELECT id FROM membership_pauses WHERE member_id=?')
            .bind(member.id)
            .first<string>('id')
          const action = resolution === '취소' ? 'cancel' : 'return'
          const result = await fixture.send(member, `/pauses/${id}/${action}`, day, {
            ...versions,
            expectedToday: day,
            reason: '가상 처리',
          })
          expect(result.status).toBe(200)
        }
        if (resolution === '자연 종료') {
          day = '2027-02-28'
          await page.clock.setFixedTime(new Date(atNoon(day)))
        }
        await page.reload()
        await prepare(page, withdraw, '')
        expect((await save(page, withdraw)).status()).toBe(200)
        await expect(dialog).toHaveCount(0)
        expect((await fixture.profile(member, day)).status).toBe('withdrawn')
        expect(
          await fixture.database
            .prepare(
              "SELECT count(*) FROM audit_logs WHERE member_id=? AND operation='member_withdraw'",
            )
            .bind(member.id)
            .first('count(*)'),
        ).toBe(1)
      } finally {
        await dispose()
      }
    })
  }
}
