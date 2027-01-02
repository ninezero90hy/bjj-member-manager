import assert from 'node:assert/strict'
import type { RegressionFixture } from './fixture.ts'
import { adminAttendanceResponse } from '../../workers/attendance/admin-router.ts'
import { kioskAttendanceResponse } from '../../workers/attendance/router.ts'
import { credentialHash, isRecord, randomCredential } from '../../workers/auth/http.ts'
import { sessionCsrf } from '../../workers/auth/access.ts'
import { createAdminSessionStore } from '../../workers/auth/sessions.ts'
import { BRANCH, FIRST_DAY, MEMBER_URL, ORIGIN, nowAt } from './fixture.ts'
import { memberManagementResponse } from '../../workers/members/router.ts'
import { rejectionCases } from './rejectionCases.ts'
import { expectUnchanged } from './businessState.ts'

export async function verifyRejections({
  database,
  actor,
  products,
  offered,
  addMember,
  mutate,
  version,
  change,
  assertCode,
  attend,
  legacyAdvance,
  getRows,
  device,
  environment,
  adminHeaders,
}: RegressionFixture) {
  const day = '2026-10-10'
  const priorDay = '2026-10-09'
  const futureDay = '2026-10-12'
  const after = '2026-11-08'
  const monthly = offered[0].targetId
  const unlimited = offered[1].targetId
  const countProduct = (
    await products.create(
      actor,
      BRANCH,
      {
        name: '거절 검증 횟수권',
        type: 'sessions',
        totalSessions: 5,
        isActive: true,
        salesTerms: '',
      },
      crypto.randomUUID(),
      nowAt(FIRST_DAY),
    )
  ).targetId
  const disabledProduct = (
    await products.create(
      actor,
      BRANCH,
      {
        name: '거절 검증 판매 중지',
        type: 'months',
        durationMonths: 1,
        weeklyAttendanceDays: 3,
        isActive: false,
        salesTerms: '',
      },
      crypto.randomUUID(),
      nowAt(FIRST_DAY),
    )
  ).targetId
  const reason = '격리 환경의 문서 기준 대조'
  let phone = 7300
  const mk = (label: string) => addMember(label, `010771${phone++}0`)
  async function purchase(id: string, productId: string, at: string, fields: object = {}) {
    return mutate(id, 'purchases', at, {
      ...(await version(id, at)),
      productId,
      productVersion: 1,
      method: 'cash',
      note: '',
      actualPaidDate: at,
      termsConfirmed: true,
      expectedToday: at,
      ...fields,
    })
  }
  const countTerms = (start = FIRST_DAY, end = '2026-11-06', initial?: number) => ({
    sessionPurchase: {
      startDate: start,
      endDate: end,
      ...(initial === undefined
        ? {}
        : { initialRemainingSessions: initial, initialRemainingReason: reason }),
    },
  })
  async function mkMonthly(label: string, fields: object = {}) {
    const id = await mk(label)
    await assertCode(await purchase(id, monthly, FIRST_DAY, fields), 200)
    return id
  }
  async function mkCount(label: string, start = FIRST_DAY, end = '2026-11-06', initial?: number) {
    const id = await mk(label)
    await assertCode(
      await purchase(id, countProduct, FIRST_DAY, countTerms(start, end, initial)),
      200,
    )
    return id
  }
  const pause = async (id: string, at: string, start: string, end: string, fields: object = {}) =>
    mutate(id, 'pauses', at, {
      ...(await version(id, at)),
      expectedToday: at,
      startDate: start,
      endDate: end,
      reason,
      ...fields,
    })
  const refund = async (id: string, at: string, fields: object = {}) =>
    mutate(id, 'refunds', at, { ...(await version(id, at)), refundDate: at, reason, ...fields })
  const remaining = async (id: string, at: string, count: unknown, fields: object = {}) =>
    mutate(id, 'session-adjustments', at, {
      ...(await version(id, at)),
      remainingSessions: count,
      reason,
      ...fields,
    })
  const readId = async (table: string, id: string) => {
    const value = await database
      .prepare(`SELECT id FROM ${table} WHERE member_id=? ORDER BY id LIMIT 1`)
      .bind(id)
      .first<string>('id')
    assert(value)
    return value
  }
  async function cancel(id: string, at: string, fields: object = {}) {
    const { memberVersion, periodVersion } = await version(id, at)
    return mutate(id, `purchases/${await readId('membership_purchases', id)}/cancel`, at, {
      memberVersion,
      periodVersion,
      reason,
      paymentNotReceived: true,
      ...fields,
    })
  }
  async function payDate(id: string, at: string, fields: object = {}) {
    return mutate(id, `payments/${await readId('payments', id)}/date`, at, {
      date: priorDay,
      sequence: 0,
      reason,
      ...fields,
    })
  }
  const pendingCases = new Map<string, (typeof rejectionCases)[number]>(
    rejectionCases.map((row) => [row[1], row]),
  )
  assert.equal(pendingCases.size, rejectionCases.length)
  async function deny(
    label: string,
    status: number,
    request: () => Promise<{ status: number; body: unknown }>,
    code?: string,
  ) {
    const expected = pendingCases.get(label)
    assert(expected, label)
    pendingCases.delete(label)
    const [id, , expectedStatus, expectedCode] = expected
    assert.equal(status, expectedStatus, id)
    if (code) assert.equal(code, expectedCode, id)
    const reply = await expectUnchanged(database, id + ' ' + label, request)
    assert.equal(reply.status, expectedStatus, id + ' ' + label)
    assert(isRecord(reply.body), id)
    if (expectedCode) assert.equal(reply.body.code, expectedCode, id)
    assert(typeof reply.body.message === 'string' && reply.body.message.trim().length > 0, id)
  }

  const empty = await mk('회원권 없음')
  const active = await mkMonthly('이용 중 개월권')
  const activeSeven = await mk('이용 중 주 7일')
  await assertCode(await purchase(activeSeven, unlimited, FIRST_DAY), 200)
  const pending = await mkMonthly('시작 전 개월권', { startDate: futureDay })
  const usedPending = await mkMonthly('수납일 미확인 시작 전', { startDate: futureDay })
  await database
    .prepare('UPDATE payments SET actual_paid_date=NULL WHERE member_id=?')
    .bind(usedPending)
    .run()
  const expired = await mkMonthly('날짜 만료 개월권')
  const reserved = await mkMonthly('예약 휴회 개월권')
  await assertCode(await pause(reserved, day, futureDay, '2026-10-14'), 200)
  const paused = await mkMonthly('휴회 진행 개월권')
  await assertCode(await pause(paused, day, day, '2026-10-13'), 200)
  const returned = await mkMonthly('휴회 복귀 완료')
  await assertCode(await pause(returned, day, day, '2026-10-13'), 200)
  await assertCode(
    await mutate(returned, `pauses/${await readId('membership_pauses', returned)}/return`, day, {
      ...(await version(returned, day)),
      expectedToday: day,
      reason,
    }),
    200,
  )
  const refunded = await mkMonthly('환불 개월권')
  await assertCode(await refund(refunded, day), 200)
  const withdrew = await mkMonthly('탈퇴 개월권')
  await assertCode(
    await mutate(withdrew, 'withdraw', day, {
      version: (await version(withdrew, day)).memberVersion,
    }),
    200,
  )
  const withdrawnVersions = await database
    .prepare(
      `SELECT m.version AS memberVersion,p.id AS periodId,p.version AS periodVersion
      FROM members m JOIN membership_periods p ON p.id=m.current_period_id WHERE m.id=?`,
    )
    .bind(withdrew)
    .first<{ memberVersion: number; periodId: string; periodVersion: number }>()
  assert(withdrawnVersions)
  async function withdrawRequest(path: string, fields: object = {}, method = 'POST') {
    return mutate(withdrew, path, day, { ...withdrawnVersions, ...fields }, method)
  }
  const count = await mkCount('이용 중 횟수권')
  const countPending = await mkCount('시작 전 횟수권', futureDay)
  const countExpired = await mkCount('잔여 양수이나 자연 만료 횟수권')
  const countZero = await mkCount('이관 초기 0회', FIRST_DAY, '2026-11-06', 0)
  const countSpent = await mkCount('당일 조정 소진')
  await assertCode(await remaining(countSpent, day, 0), 200)
  const countRefunded = await mkCount('환불 횟수권')
  await assertCode(await refund(countRefunded, day), 200)
  const used = await mkMonthly('출석 이력이 있는 개월권')
  await assertCode(await attend(used, priorDay, false), 200)

  for (const [id, statusLabel, expected] of [
    [active, '개월권 이용 중', 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED'],
    [pending, '개월권 시작 전', 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED'],
    [count, '횟수권 이용 중', 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED'],
    [countPending, '횟수권 시작 전', 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED'],
    [countZero, '이관 초기 0회 기간 내', 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED'],
    [reserved, '휴회 예약', 'MEMBERSHIP_PAUSED'],
    [paused, '휴회 진행', 'MEMBERSHIP_PAUSED'],
  ]) {
    await deny(`구매 | ${statusLabel} → 개월권`, 409, () => purchase(id, monthly, day), expected)
    await deny(
      `구매 | ${statusLabel} → 횟수권`,
      409,
      () => purchase(id, countProduct, day, countTerms(day)),
      expected,
    )
  }
  await deny('구매 | 탈퇴 회원', 409, () =>
    withdrawRequest('purchases', {
      productId: monthly,
      productVersion: 1,
      method: 'cash',
      note: '',
      actualPaidDate: day,
      termsConfirmed: true,
      expectedToday: day,
    }),
  )
  for (const [label, product, fields, expected] of [
    ['판매 중지', disabledProduct, {}, 400],
    ['상품 버전 불일치', monthly, { productVersion: 88 }, 409],
    ['회원 버전 불일치', monthly, { memberVersion: 88 }, 409],
    ['자정 전 날짜 초안', monthly, { expectedToday: priorDay }, 409],
    ['실제 결제일 누락', monthly, { actualPaidDate: undefined }, 400],
    ['실제 결제일 미래', monthly, { actualPaidDate: futureDay }, 400],
    ['실제 결제일 잘못된 달력 날짜', monthly, { actualPaidDate: '2026-02-30' }, 400],
    ['계약 조건 미확인', monthly, { termsConfirmed: false }, 400],
    ['개월권에 횟수권 입력', monthly, countTerms(), 400],
    ['횟수권 기간 누락', countProduct, {}, 400],
    [
      '개월권 마지막 이용일을 어제로 설정',
      monthly,
      { endDate: priorDay, endDateReason: reason },
      400,
    ],
    [
      '개월권 시작보다 앞선 종료일',
      monthly,
      { startDate: futureDay, endDate: day, endDateReason: reason },
      400,
    ],
    ['개월권 자동 계산 종료일 변경 사유 누락', monthly, { endDate: futureDay }, 400],
    [
      '횟수권 초기 횟수 상품 총 횟수 초과',
      countProduct,
      countTerms(FIRST_DAY, '2026-11-06', 6),
      400,
    ],
    [
      '횟수권 초기 횟수 기본값 변경 사유 누락',
      countProduct,
      {
        sessionPurchase: {
          startDate: FIRST_DAY,
          endDate: '2026-11-06',
          initialRemainingSessions: 2,
        },
      },
      400,
    ],
  ] as const)
    await deny(`구매 | ${label}`, expected, () => purchase(empty, product, day, fields))
  await deny(
    '구매 | 만료 재등록 시 이전 종료일과 같은 시작일',
    409,
    () => purchase(expired, monthly, after, { startDate: '2026-11-06' }),
    'MEMBERSHIP_PURCHASE_START_OVERLAP',
  )
  await deny(
    '구매 | 소진 당일 새 횟수권의 당일 시작',
    409,
    () => purchase(countSpent, countProduct, day, countTerms(day)),
    'MEMBERSHIP_PURCHASE_START_OVERLAP',
  )

  const otherSchedule = (await getRows(activeSeven, day))[0]
  assert(otherSchedule)
  for (const [label, id, at, fields, expected] of [
    ['시작 전 횟수권', countPending, day, {}, 409],
    ['이관 초기 0회', countZero, day, {}, 409],
    ['실제 소진 횟수권', countSpent, day, {}, 409],
    ['자연 만료 횟수권', countExpired, after, {}, 409],
    ['자연 만료 개월권', expired, after, {}, 409],
    ['환불 개월권', refunded, day, {}, 409],
    ['환불 횟수권', countRefunded, day, {}, 409],
    ['휴회 예약 개월권', reserved, day, {}, 409],
    ['휴회 중 개월권', paused, day, {}, 409],
    ['수납 미확인인 시작 전 개월권', usedPending, day, { startDate: '2026-10-15' }, 409],
    ['출석 후 개월권 시작일 정정', used, day, { startDate: '2026-10-15' }, 409],
    ['종료일이 오늘보다 앞섬', active, day, { endDate: priorDay }, 400],
    ['동일 종료일을 다시 저장', active, day, { endDate: '2026-11-06' }, 400],
    ['횟수권을 단축', count, day, { endDate: '2026-11-01' }, 400],
    ['횟수권 시작일 변경', count, day, { startDate: '2026-10-08' }, 409],
    ['사유 공백', active, day, { reason: ' ' }, 400],
    ['오래 열린 창의 기간 버전 불일치', active, day, { periodVersion: 88 }, 409],
    ['다른 회원권 일정 지정', active, day, { scheduleId: otherSchedule.id }, 409],
  ] as const)
    await deny(`기간 변경 | ${label}`, expected, () =>
      change(id, at, { endDate: '2026-11-15', ...fields }),
    )
  await deny('기간 변경 | 탈퇴 회원', 409, () =>
    withdrawRequest('membership-schedule', { endDate: '2026-11-15', reason }, 'PATCH'),
  )

  for (const [label, id, at, quantity, fields, expected] of [
    ['개월권의 잔여 변경', active, day, 2, {}, 409],
    ['시작 전 0회로 변경', countPending, day, 0, {}, 409],
    ['실제 소진 0회를 양수로 복구', countSpent, day, 2, {}, 409],
    ['이관 초기 0회를 양수로 복구', countZero, day, 2, {}, 409],
    ['자연 만료 이후 잔여 변경', countExpired, after, 1, {}, 409],
    ['환불 후 잔여 변경', countRefunded, day, 1, {}, 409],
    ['음수', count, day, -1, {}, 400],
    ['소수', count, day, 1.5, {}, 400],
    ['안전한 정수 범위 초과', count, day, 9007199254740992, {}, 400],
    ['문자열', count, day, '2', {}, 400],
    ['사유 공백', count, day, 1, { reason: ' ' }, 400],
    ['다른 관리자 저장으로 버전 달라짐', count, day, 1, { periodVersion: 88 }, 409],
  ] as const)
    await deny(`잔여 변경 | ${label}`, expected, () => remaining(id, at, quantity, fields))
  await deny('잔여 변경 | 탈퇴 회원', 409, () =>
    withdrawRequest('session-adjustments', { remainingSessions: 1, reason }),
  )

  for (const [label, id, at, start, end, expected] of [
    ['잔여 0회 횟수권', countZero, day, day, day, 409],
    ['시작 전 개월권', pending, day, futureDay, futureDay, 409],
    ['날짜 만료 개월권', expired, after, after, after, 409],
    ['환불 개월권', refunded, day, day, day, 409],
    ['예약 휴회 중복', reserved, day, '2026-10-16', '2026-10-17', 409],
    ['진행 휴회 중복', paused, day, '2026-10-16', '2026-10-17', 409],
    ['어제부터 신청', active, day, priorDay, day, 409],
    ['종료가 시작보다 먼저', active, day, futureDay, day, 400],
    ['현재권 마지막 이용일 다음 날까지 신청', active, day, '2026-11-06', '2026-11-07', 409],
    ['이미 출석한 날과 겹침', used, priorDay, priorDay, day, 409],
  ] as const)
    await deny(`휴회 등록 | ${label}`, expected, () => pause(id, at, start, end))
  await deny('휴회 등록 | 탈퇴 회원', 409, () =>
    withdrawRequest('pauses', { expectedToday: day, startDate: day, endDate: day, reason }),
  )
  for (const [label, id, at, op] of [
    ['진행 중 휴회를 취소', paused, day, 'cancel'],
    ['아직 시작하지 않은 예약에 조기 복귀', reserved, day, 'return'],
    ['자연 종료된 휴회에서 조기 복귀', reserved, '2026-10-15', 'return'],
    ['이미 복귀한 휴회에 다시 복귀', returned, day, 'return'],
  ] as const)
    await deny(`휴회 처리 | ${label}`, 409, async () => {
      const idPause = await readId('membership_pauses', id)
      return mutate(id, `pauses/${idPause}/${op}`, at, {
        ...(await version(id, at)),
        expectedToday: at,
        reason,
      })
    })

  for (const [label, id, at, fields, expected] of [
    ['이미 환불된 개월권', refunded, day, {}, 409],
    ['이미 환불된 횟수권', countRefunded, day, {}, 409],
    ['실제 결제일보다 이른 환불일', active, day, { refundDate: '2026-10-06' }, 400],
    ['환불 사유 공백', active, day, { reason: ' ' }, 400],
    ['기간 버전 충돌', active, day, { periodVersion: 88 }, 409],
    ['회원권 없음', empty, day, { periodId: 'missing', periodVersion: 1 }, 409],
  ] as const)
    await deny(`환불 | ${label}`, expected, () => refund(id, at, fields))
  await deny('환불 | 탈퇴 회원', 409, () => withdrawRequest('refunds', { refundDate: day, reason }))

  for (const [label, id, fields, expected] of [
    ['미수납 미확인 개월권', active, { paymentNotReceived: false }, 400],
    ['미수납 미확인 횟수권', count, { paymentNotReceived: false }, 400],
    ['사유 공백', active, { reason: ' ' }, 400],
    ['이미 출석한 구매', used, {}, 409],
    ['휴회 예약한 구매', reserved, {}, 409],
    ['이미 환불한 구매', refunded, {}, 409],
    ['오래 열린 창의 버전', active, { memberVersion: 88 }, 409],
  ] as const)
    await deny(`구매 취소 | ${label}`, expected, () => cancel(id, day, fields))

  for (const [label, id, fields, expected, code] of [
    ['현재 실제 결제일과 동일한 날짜', active, { date: FIRST_DAY }, 400, 'INVALID_INPUT'],
    ['환불일보다 늦은 결제일', refunded, { date: futureDay }, 400, 'PAYMENT_AFTER_REFUND'],
    ['결제일 정정 사유 공백', active, { reason: ' ' }, 400, 'INVALID_INPUT'],
    ['정정 순번 충돌', active, { sequence: 5 }, 409, 'CONFLICT'],
    ['미래 결제일', active, { date: futureDay }, 400, 'INVALID_INPUT'],
    ['잘못된 달력 날짜', active, { date: '2026-02-30' }, 400, 'INVALID_INPUT'],
  ] as const)
    await deny(`결제일 정정 | ${label}`, expected, () => payDate(id, day, fields), code)

  for (const [id, at, label, aCode] of [
    [empty, day, '회원권 없음', 'INVALID_INPUT'],
    [pending, day, '이용 시작 전', 'MEMBERSHIP_NOT_STARTED'],
    [countPending, day, '횟수권 시작 전', 'MEMBERSHIP_NOT_STARTED'],
    [expired, after, '개월권 날짜 만료', 'MEMBERSHIP_EXPIRED'],
    [countExpired, after, '횟수권 잔여 양수 날짜 만료', 'MEMBERSHIP_EXPIRED'],
    [countZero, day, '이관 초기 0회', 'MEMBERSHIP_SESSIONS_EXHAUSTED'],
    [countSpent, day, '실제 소진 0회', 'MEMBERSHIP_SESSIONS_EXHAUSTED'],
    [paused, day, '휴회 중', 'MEMBERSHIP_PAUSED'],
    [refunded, day, '환불된 개월권', 'MEMBERSHIP_REFUNDED'],
    [countRefunded, day, '환불된 횟수권', 'MEMBERSHIP_REFUNDED'],
  ] as const) {
    await deny(`키오스크 출석 | ${label}`, 409, () => attend(id, at, true), aCode)
    await deny(`관리자 API 출석 | ${label}`, 409, () => attend(id, at, false), aCode)
  }
  const quota = await mkMonthly('주간 한도 도달')
  for (const date of [FIRST_DAY, '2026-10-08', priorDay])
    await assertCode(await attend(quota, date, false), 200)
  await deny(
    '키오스크 출석 | 주 3일 초과',
    409,
    () => attend(quota, day, true),
    'MEMBERSHIP_WEEKLY_LIMIT',
  )
  await deny(
    '관리자 API 출석 | 주 3일 초과',
    409,
    () => attend(quota, day, false),
    'MEMBERSHIP_WEEKLY_LIMIT',
  )

  const legacy = await mkMonthly('기존 예약권 두 건')
  await legacyAdvance(legacy, unlimited, FIRST_DAY)
  await legacyAdvance(legacy, monthly, '2026-11-07')
  const legacyRows = await getRows(legacy, day)
  assert.equal(legacyRows.length, 3)
  const [, next, third] = legacyRows
  await deny('예약권 변경 | 앞 예약권을 뒤 예약권 뒤로 이동', 409, () =>
    change(legacy, day, { scheduleId: next.id, startDate: '2027-01-12', endDate: '2027-02-11' }),
  )
  await deny('예약권 변경 | 뒤 예약권을 앞 예약권 앞으로 이동', 409, () =>
    change(legacy, day, { scheduleId: third.id, startDate: '2026-10-08', endDate: '2026-11-07' }),
  )
  await deny('예약권 변경 | 구매한 한 달 전부가 다음 권 전에 들어가지 않음', 409, () =>
    change(legacy, day, { scheduleId: next.id, startDate: '2026-11-08', endDate: '2026-12-06' }),
  )
  await deny('예약권 변경 | 시작일 유지하면서 보호 종료일 하루 전으로 단축', 400, () =>
    change(legacy, day, { scheduleId: next.id, endDate: '2026-12-05' }),
  )
  await deny('예약권 변경 | 실제 시작 뒤 오래 열린 창의 시작일 저장', 409, () =>
    change(legacy, '2026-11-07', {
      scheduleId: next.id,
      startDate: '2026-11-09',
      endDate: '2026-12-08',
      expectedPending: true,
    }),
  )
  await deny('기간 변경 | 현재권 종료일이 다음 권 시작일과 같음', 409, () =>
    change(legacy, day, { endDate: '2026-11-07' }),
  )
  await deny('휴회 등록 | 두 회원권 날짜에 걸쳐 신청', 409, () =>
    pause(legacy, day, '2026-11-06', '2026-11-07'),
  )
  await deny('휴회 등록 | 미리 구매한 다음 권에만 신청', 409, () =>
    pause(legacy, day, '2026-11-07', '2026-11-08'),
  )
  await assertCode(await change(legacy, day, { endDate: '2026-10-20' }), 200)
  const gapDay = '2026-10-21'
  await deny(
    '키오스크 출석 | 현재권과 예약권 사이 공백',
    409,
    () => attend(legacy, gapDay, true),
    'MEMBERSHIP_NOT_STARTED',
  )
  await deny(
    '관리자 API 출석 | 현재권과 예약권 사이 공백',
    409,
    () => attend(legacy, gapDay, false),
    'MEMBERSHIP_NOT_STARTED',
  )
  await deny(
    '구매 | 현재권과 예약권 사이 공백',
    409,
    () => purchase(legacy, monthly, gapDay),
    'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  )
  await deny('구매 취소 | 복수 구매가 있는 원구매', 409, () => cancel(legacy, day))

  const oldPausedCount = await mkCount('기존 횟수권 휴회 보존')
  await database
    .prepare(
      `INSERT INTO membership_pauses
    (id,dojo_id,member_id,period_id,requested_start_date,requested_end_date,actual_start_date,actual_end_date,granted_days,reason,created_by_admin_id,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      crypto.randomUUID(),
      BRANCH,
      oldPausedCount,
      (await version(oldPausedCount, day)).periodId,
      '2026-10-11',
      '2026-10-12',
      '2026-10-11',
      '2026-10-12',
      2,
      reason,
      actor.adminId,
      nowAt(FIRST_DAY),
    )
    .run()
  for (const at of [day, '2026-10-11']) {
    await deny(`잔여 변경 | 기존 횟수권 휴회 ${at === day ? '예약' : '진행'} 중 조정`, 409, () =>
      remaining(oldPausedCount, at, 2),
    )
    await deny(`기간 변경 | 기존 횟수권 휴회 ${at === day ? '예약' : '진행'} 중 조정`, 409, () =>
      change(oldPausedCount, at, { endDate: '2026-11-15' }),
    )
  }
  await deny(
    '키오스크 출석 | 기존 횟수권 휴회 진행',
    409,
    () => attend(oldPausedCount, '2026-10-11', true),
    'MEMBERSHIP_PAUSED',
  )

  const newlyWithdrawn = await mkMonthly('출석 뒤 탈퇴')
  await assertCode(await attend(newlyWithdrawn, priorDay, false), 200)
  const attendanceId = await readId('attendances', newlyWithdrawn)
  await assertCode(
    await mutate(newlyWithdrawn, 'withdraw', day, {
      version: (await version(newlyWithdrawn, day)).memberVersion,
    }),
    200,
  )
  function adminAttendanceRequest(
    id: string,
    path: string,
    method: string,
    body: object,
    headers = adminHeaders,
  ) {
    return adminAttendanceResponse(
      new Request(`${ORIGIN}/api/admin/dojos/${BRANCH}/members/${id}/attendances${path}`, {
        method,
        headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
        body: JSON.stringify(body),
      }),
      { ...environment, TEST_TODAY: day },
      { now: () => new Date(nowAt(day)) },
    ).then(async (response) => ({ status: response.status, body: await response.json() }))
  }
  const attendanceOfUsed = await readId('attendances', used)
  const attendanceCorrection = { checkedInAt: '2026-10-09T03:00:00.000Z', reason, version: 1 }
  await deny(
    '출석 정정 | 탈퇴 회원의 출석 정정',
    404,
    () => adminAttendanceRequest(newlyWithdrawn, `/${attendanceId}`, 'PATCH', attendanceCorrection),
    'ATTENDANCE_MEMBER_WITHDRAWN',
  )
  await deny(
    '관리자 API 출석 | 탈퇴한 회원',
    404,
    () => adminAttendanceRequest(newlyWithdrawn, '', 'POST', { reason }),
    'MEMBER_NOT_FOUND',
  )
  await deny(
    '출석 정정 | 다른 회원의 기록',
    404,
    () => adminAttendanceRequest(active, `/${attendanceOfUsed}`, 'PATCH', attendanceCorrection),
    'NOT_FOUND',
  )
  await deny(
    '출석 정정 | 한국 날짜를 다음 날로 변경',
    409,
    () =>
      adminAttendanceRequest(used, `/${attendanceOfUsed}`, 'PATCH', {
        ...attendanceCorrection,
        checkedInAt: nowAt(day),
      }),
    'CONFLICT',
  )
  await deny(
    '출석 정정 | 정정 사유 공백',
    400,
    () =>
      adminAttendanceRequest(used, `/${attendanceOfUsed}`, 'PATCH', {
        ...attendanceCorrection,
        reason: ' ',
      }),
    'INVALID_INPUT',
  )
  await deny(
    '출석 정정 | 오래 열린 창의 버전',
    409,
    () =>
      adminAttendanceRequest(used, `/${attendanceOfUsed}`, 'PATCH', {
        ...attendanceCorrection,
        version: 88,
      }),
    'CONFLICT',
  )
  const checkInToken = randomCredential()
  const ephemeralSelection = await version(used, day)
  await database
    .prepare(
      `INSERT INTO kiosk_selection_tokens(token_hash,device_id,dojo_id,device_version,lookup_id,member_id,expires_at,member_version)
    VALUES(?,?,?,1,?,?,?,?)`,
    )
    .bind(
      await credentialHash(checkInToken),
      device.deviceId,
      BRANCH,
      crypto.randomUUID(),
      used,
      '2026-10-10T00:00:00.000Z',
      ephemeralSelection.memberVersion,
    )
    .run()
  await deny(
    '키오스크 출석 | 선택 유효시간이 끝난 뒤 저장',
    409,
    () =>
      kioskAttendanceResponse(
        new Request(`${ORIGIN}/api/kiosk/check-ins?branchId=${BRANCH}`, {
          method: 'POST',
          headers: {
            Origin: ORIGIN,
            Cookie: `bjj_kiosk=${device.credential}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': crypto.randomUUID(),
          },
          body: JSON.stringify({ selectionToken: checkInToken }),
        }),
        { ...environment, TEST_TODAY: day },
        nowAt(day),
      ).then(async (result) => ({ status: result.status, body: await result.json() })),
    'SELECTION_EXPIRED',
  )

  const unauthorizedAdmin = 'branch-no-permission-negative'
  await database
    .prepare(
      `INSERT INTO admins(id,google_sub,role,created_at,updated_at) VALUES (?,?,'branch_admin',?,?)`,
    )
    .bind(unauthorizedAdmin, unauthorizedAdmin, nowAt(day), nowAt(day))
    .run()
  const { credential } = await createAdminSessionStore(database).issue(
    unauthorizedAdmin,
    nowAt(day),
  )
  const noBranchHeaders = {
    ...adminHeaders,
    Cookie: `bjj_admin=${credential}`,
    'X-CSRF-Token': await sessionCsrf(credential),
  }
  const activeVersion = await version(active, day)
  async function direct(
    id: string,
    path: string,
    method: string,
    body: object,
    headers: Record<string, string>,
    at = day,
    key = crypto.randomUUID(),
  ) {
    const result = await memberManagementResponse(
      new Request(`${MEMBER_URL}/${id}/${path}`, {
        method,
        headers: { ...headers, 'Idempotency-Key': key },
        body: JSON.stringify(body),
      }),
      { ...environment, TEST_TODAY: at },
      { now: () => new Date(nowAt(at)) },
    )
    return { status: result.status, body: await result.json() }
  }
  const paidId = await readId('payments', active)
  const purchaseId = await readId('membership_purchases', active)
  for (const [label, path, method, fields] of [
    [
      '구매',
      'purchases',
      'POST',
      {
        ...activeVersion,
        productId: monthly,
        productVersion: 1,
        method: 'cash',
        note: '',
        actualPaidDate: day,
        termsConfirmed: true,
        expectedToday: day,
      },
    ],
    [
      '기간 변경',
      'membership-schedule',
      'PATCH',
      { ...activeVersion, endDate: '2026-11-15', reason },
    ],
    [
      '잔여 조정',
      'session-adjustments',
      'POST',
      { ...(await version(count, day)), remainingSessions: 3, reason },
    ],
    [
      '휴회',
      'pauses',
      'POST',
      { ...activeVersion, expectedToday: day, startDate: day, endDate: day, reason },
    ],
    ['환불', 'refunds', 'POST', { ...activeVersion, refundDate: day, reason }],
    [
      '구매 취소',
      `purchases/${purchaseId}/cancel`,
      'POST',
      {
        memberVersion: activeVersion.memberVersion,
        periodVersion: activeVersion.periodVersion,
        reason,
        paymentNotReceived: true,
      },
    ],
    ['결제일 정정', `payments/${paidId}/date`, 'POST', { date: day, sequence: 0, reason }],
  ] as const) {
    await deny(
      `지점 권한 없음 | ${label}`,
      403,
      () => direct(label === '잔여 조정' ? count : active, path, method, fields, noBranchHeaders),
      'FORBIDDEN',
    )
  }
  await deny(
    '지점 권한 없음 | 관리자 출석',
    403,
    () => adminAttendanceRequest(active, '', 'POST', { reason }, noBranchHeaders),
    'FORBIDDEN',
  )
  await deny(
    '구매 | 부분 금액을 포함한 구형 요청',
    422,
    () => purchase(empty, monthly, day, { amount: 1234 }),
    'REQUEST_CONTRACT_CHANGED',
  )
  await deny(
    '환불 | 부분 금액을 포함한 구형 요청',
    422,
    () => refund(active, day, { amount: 1234 }),
    'REQUEST_CONTRACT_CHANGED',
  )
  const usedKey = crypto.randomUUID()
  const emptyVersion = await version(empty, day)
  const validPurchase = {
    ...emptyVersion,
    productId: monthly,
    productVersion: 1,
    method: 'cash',
    note: '',
    actualPaidDate: day,
    termsConfirmed: true,
    expectedToday: day,
  }
  await assertCode(
    await direct(empty, 'purchases', 'POST', validPurchase, adminHeaders, day, usedKey),
    200,
  )
  await deny(
    '저장 재확인 | 이미 확정된 키에 다른 구매 내용',
    409,
    () =>
      direct(
        empty,
        'purchases',
        'POST',
        { ...validPurchase, note: '두 번째 내용' },
        adminHeaders,
        day,
        usedKey,
      ),
    'CONFLICT',
  )

  const cancelled = await mkMonthly('구매 취소된 기록')
  const cancelledVersions = await version(cancelled, day)
  const cancelledPurchase = await readId('membership_purchases', cancelled)
  await assertCode(await cancel(cancelled, day), 200)
  await deny('구매 취소 | 이미 취소된 구매를 새 요청으로 또 취소', 409, () =>
    direct(
      cancelled,
      `purchases/${cancelledPurchase}/cancel`,
      'POST',
      {
        memberVersion: cancelledVersions.memberVersion,
        periodVersion: cancelledVersions.periodVersion,
        reason,
        paymentNotReceived: true,
      },
      adminHeaders,
    ),
  )
  await deny('결제일 정정 | 취소된 구매에 연결된 결제', 404, () => payDate(cancelled, day))
  await deny('결제일 정정 | 탈퇴 회원 결제', 404, () => payDate(newlyWithdrawn, day))
  const paidOther = await readId('payments', used)
  await deny('결제일 정정 | 다른 회원의 결제 번호', 404, () =>
    direct(
      active,
      `payments/${paidOther}/date`,
      'POST',
      { date: priorDay, sequence: 0, reason },
      adminHeaders,
    ),
  )
  const afterRefundPurchase = await mkMonthly('환불된 보관 기간')
  const refundedVersion = await version(afterRefundPurchase, day)
  await assertCode(await refund(afterRefundPurchase, day), 200)
  await assertCode(await purchase(afterRefundPurchase, monthly, day, { startDate: day }), 200)
  await deny('환불 | 새 기간이 등록된 뒤 보관 기간 재환불', 409, () =>
    refund(afterRefundPurchase, day, { periodId: refundedVersion.periodId }),
  )

  const authenticated = { adminId: actor.adminId }
  const invalidDates = await expectUnchanged(
    database,
    'P04 마지막 이용일이 시작일보다 앞섬',
    () => purchase(cancelled, countProduct, day, countTerms(futureDay, day)),
    { memberId: cancelled, requester: authenticated },
  )
  await assertCode(invalidDates, 400, 'INVALID_INPUT')

  for (const firstDay of [priorDay, day, futureDay]) {
    const memberId = await mk('P04 첫 횟수권 시작 ' + firstDay)
    await assertCode(await purchase(memberId, countProduct, day, countTerms(firstDay)), 200)
    const period = await database
      .prepare('SELECT start_date, end_date FROM membership_periods WHERE member_id=?')
      .bind(memberId)
      .first()
    assert.deepEqual(period, { start_date: firstDay, end_date: '2026-11-06' }, 'P04 ' + firstDay)
  }

  const pendingContract = () =>
    database
      .prepare(
        'SELECT id, start_date, end_date, remaining_sessions, sessions_ended_on FROM membership_periods WHERE member_id=?',
      )
      .bind(countPending)
      .first()
  const originals = async () =>
    (
      await database
        .prepare(
          'SELECT q.*, p.id AS payment_id, p.actual_paid_date, p.paid_at FROM membership_purchases q JOIN payments p ON p.purchase_id=q.id WHERE q.member_id=?',
        )
        .bind(countPending)
        .all()
    ).results
  const originalContract = await pendingContract()
  const originalRecords = await originals()
  assert(originalContract)
  assert.equal(originalContract.start_date, futureDay)
  assert.equal(originalContract.remaining_sessions, 5)
  assert.equal(originalRecords.length, 1)
  await assertCode(await remaining(countPending, day, 4), 200)
  assert.deepEqual(await pendingContract(), { ...originalContract, remaining_sessions: 4 }, 'R02')
  assert.deepEqual(await originals(), originalRecords, 'R02')
  const audit = await database
    .prepare(
      `SELECT actor_admin_id, target_id, json_extract(before_json,'$.remainingSessions') AS before,
      json_extract(after_json,'$.remainingSessions') AS after, reason, created_at
      FROM audit_logs WHERE member_id=? AND operation='membership_session_adjustment'`,
    )
    .bind(countPending)
    .all()
  assert.deepEqual(
    audit.results,
    [
      {
        actor_admin_id: actor.adminId,
        target_id: originalContract.id,
        before: 5,
        after: 4,
        reason,
        created_at: nowAt(day),
      },
    ],
    'R02 양수 정정 이력',
  )

  assert.deepEqual([...pendingCases.keys()], [], '미실행 차단 케이스')
}
