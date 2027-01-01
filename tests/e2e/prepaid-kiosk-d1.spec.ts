import { expect, test, type Page } from '@playwright/test'
import { kioskAttendanceResponse } from '../../workers/attendance/router.ts'
import { kioskLookupResponse } from '../../workers/kiosk/router.ts'
import { kioskSessionResponse } from '../../workers/devices/session-router.ts'
import {
  atNoon,
  FIRST_EXPIRY,
  INITIAL_DAY,
  NEXT_START,
  openIsolatedPrepaidFixture,
  responseBody,
} from '../../scripts/membership-regression/prepaid-fixture.ts'
import { parseKioskAttendance } from '../../src/domain/kioskAttendance.ts'
import { observeKioskSounds } from './kiosk-sound-fixture.ts'

async function enterMember(page: Page, digits: string) {
  for (const digit of digits)
    await page.getByRole('button', { name: `숫자 ${digit}`, exact: true }).click()
  await page.getByRole('button', { name: '회원 확인', exact: true }).click()
}

test('#370 등록 키오스크 저장에서 확인한 출석 ID의 격리 D1 이용권을 대조한다', async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000)
  if (!baseURL) throw new Error('격리 브라우저 주소가 없습니다.')
  const { fixture, dispose } = await openIsolatedPrepaidFixture()
  try {
    const {
      addMember,
      buy,
      database,
      branch,
      device,
      product,
      purchaseRows,
      assertAttendance,
      send,
      refundBody,
    } = fixture
    let now = atNoon('2027-02-25')
    const environment = {
      DB: database,
      APP_ENV: 'test',
      AUTH_ENABLED: 'true',
      GOOGLE_CLIENT_ID: 'isolated-prepaid-fixture',
      AUTH_ORIGIN: baseURL,
    }
    await observeKioskSounds(page)
    async function registerTerminal() {
      const terminal = await device()
      await context.addCookies([
        { name: 'bjj_kiosk', value: terminal.credential, url: baseURL, httpOnly: true },
      ])
      return terminal.id
    }
    await page.route('**/api/admin/auth/config', (route) =>
      route.fulfill({
        json: {
          enabled: true,
          configured: true,
          previewEnabled: false,
          clientId: 'isolated-prepaid-fixture',
        },
      }),
    )
    await page.route('**/api/admin/me', (route) =>
      route.fulfill({ status: 401, json: { code: 'UNAUTHENTICATED' } }),
    )
    await page.route('**/api/kiosk/**', async (route) => {
      const outgoing = route.request()
      const url = new URL(outgoing.url())
      expect(url.searchParams.get('branchId')).toBe(branch)
      const headers = new Headers(await outgoing.allHeaders())
      if (!headers.has('origin')) headers.set('Origin', baseURL)
      const request = new Request(url, {
        method: outgoing.method(),
        headers,
        body: outgoing.postData(),
      })
      const response = await (() => {
        if (url.pathname === '/api/kiosk/session')
          return kioskSessionResponse(request, environment, now)
        if (url.pathname === '/api/kiosk/check-ins')
          return kioskAttendanceResponse(request, environment, now)
        return kioskLookupResponse(request, environment, now)
      })()
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: await response.text(),
      })
    })
    const seven = await product(7)
    const three = await product(3, 3)
    const paid = '2027-02-25'
    const before = FIRST_EXPIRY + 'T14:54:59.000Z'
    const activation = FIRST_EXPIRY + 'T15:00:00.000Z'
    await page.clock.install({ time: new Date(now) })
    await page.clock.pauseAt(new Date(Date.parse(now) + 5000))

    async function begin(at: string, lastFour: string) {
      now = at
      await page.clock.setSystemTime(new Date(now))
      await page.goto('/kiosk/suwon')
      await enterMember(page, lastFour)
    }

    async function checkIn(at: string, lastFour: string) {
      const responsePromise = page.waitForResponse((response) =>
        response.url().includes('/api/kiosk/check-ins'),
      )
      await begin(at, lastFour)
      const response = await responsePromise
      expect(response.status()).toBe(200)
      const receipt = parseKioskAttendance(await response.json())
      await expect(page.getByRole('heading', { name: '출석이 저장되었습니다.' })).toBeVisible()
      await page.getByRole('button', { name: '처음으로', exact: true }).click()
      await expect(page.getByRole('button', { name: '회원 확인', exact: true })).toBeVisible()
      return receipt.attendanceId
    }

    await test.step('#382 휴회 시작 전 마지막 출석과 휴회 당일 차단', async () => {
      await registerTerminal()
      for (const remaining of [1, 2]) {
        const member = await fixture.sessionMember(remaining)
        const version = await fixture.versions(member, paid)
        await responseBody(
          await send(member, '/pauses', paid, {
            ...version,
            expectedToday: paid,
            startDate: '2027-02-26',
            endDate: '2027-02-27',
          }),
        )
        if (remaining === 2) {
          await begin(atNoon('2027-02-26'), member.lastFour)
          await expect(page.getByText('휴회', { exact: true })).toBeVisible()
          await expect(
            page.getByText('이 회원권으로 출석할 수 없습니다.', { exact: true }),
          ).toBeVisible()
          expect(
            await database
              .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
              .bind(member.id)
              .first('total'),
          ).toBe(0)
          await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toHaveCount(0)
          await page.screenshot({ path: test.info().outputPath('paused.png') })
          continue
        }
        await begin(atNoon(paid), member.lastFour)
        await expect(page.getByRole('heading', { name: '출석이 저장되었습니다.' })).toBeVisible()
        await page.screenshot({ path: test.info().outputPath('final-session.png') })
        const result = await database
          .prepare(
            `SELECT a.contract_period_id AS period,p.remaining_sessions AS remaining,p.end_date AS endDate,
           h.status,h.actual_start_date AS actualStart,h.actual_end_date AS actualEnd
           FROM attendances a JOIN membership_periods p ON p.id=a.contract_period_id
           JOIN membership_pauses h ON h.period_id=p.id WHERE a.member_id=?`,
          )
          .bind(member.id)
          .all()
        expect(result.results).toEqual([
          {
            period: version.periodId,
            remaining: 0,
            endDate: paid,
            status: 'cancelled',
            actualStart: null,
            actualEnd: null,
          },
        ])
      }
    })

    for (const selected of [three, seven]) {
      const deviceId = await registerTerminal()
      const member = await addMember()
      await buy(member, seven, INITIAL_DAY)
      await buy(member, selected, paid, { reserveNext: true })
      const [a, b] = await purchaseRows(member)
      const firstId = await checkIn(before, member.lastFour)
      await assertAttendance(member, firstId, FIRST_EXPIRY, a, 1, deviceId)
      await assertAttendance(
        member,
        await checkIn(activation, member.lastFour),
        NEXT_START,
        b,
        1,
        deviceId,
      )
      await assertAttendance(
        member,
        await checkIn(atNoon('2027-03-02'), member.lastFour),
        '2027-03-02',
        b,
        2,
        deviceId,
      )
      await assertAttendance(member, firstId, FIRST_EXPIRY, a, 1, deviceId)
    }

    const refundedDeviceId = await registerTerminal()
    const refunded = await addMember()
    await buy(refunded, seven, INITIAL_DAY)
    await buy(refunded, three, paid, { reserveNext: true })
    const [original, refundedOnly] = await purchaseRows(refunded)
    const originalId = await checkIn(atNoon(paid), refunded.lastFour)
    const refundDay = '2027-02-26'
    await responseBody(
      await send(
        refunded,
        '/reservation-refunds',
        refundDay,
        await refundBody(refunded, refundDay),
      ),
    )
    await assertAttendance(
      refunded,
      await checkIn(atNoon('2027-02-27'), refunded.lastFour),
      '2027-02-27',
      original,
      2,
      refundedDeviceId,
    )
    await begin(activation, refunded.lastFour)
    await expect(page.getByRole('button', { name: '출석 저장', exact: true })).toHaveCount(0)
    await expect(page.getByText('이 회원권으로 출석할 수 없습니다.', { exact: true })).toBeVisible()
    await assertAttendance(refunded, originalId, paid, original, 1, refundedDeviceId)
    expect(
      await database
        .prepare('SELECT count(*) AS total FROM attendances WHERE contract_period_id=?')
        .bind(refundedOnly.periodId)
        .first('total'),
    ).toBe(0)
    expect(
      await database
        .prepare('SELECT count(*) AS total FROM attendances WHERE member_id=?')
        .bind(refunded.id)
        .first('total'),
    ).toBe(2)

    const rebookedDeviceId = await registerTerminal()
    const rebooked = await addMember()
    await buy(rebooked, seven, INITIAL_DAY)
    await buy(rebooked, three, paid, { reserveNext: true })
    await responseBody(
      await send(
        rebooked,
        '/reservation-refunds',
        refundDay,
        await refundBody(rebooked, refundDay),
      ),
    )
    await database
      .prepare('UPDATE membership_products SET name=?, version=version+1 WHERE id=?')
      .bind('합성 재예약 상품', three.id)
      .run()
    await buy(rebooked, { id: three.id, version: 2 }, refundDay, { reserveNext: true })
    const [, b, c] = await purchaseRows(rebooked)
    expect(c.productId).toBe(b.productId)
    expect(c.id).not.toBe(b.id)
    expect([c.startDate, c.endDate]).toEqual([b.startDate, b.endDate])
    await assertAttendance(
      rebooked,
      await checkIn(activation, rebooked.lastFour),
      NEXT_START,
      c,
      1,
      rebookedDeviceId,
    )
    expect(
      await database
        .prepare('SELECT count(*) AS total FROM attendances WHERE contract_period_id=?')
        .bind(b.periodId)
        .first('total'),
    ).toBe(0)
  } finally {
    await dispose()
  }
})
