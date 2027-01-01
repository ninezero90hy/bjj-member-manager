import assert from 'node:assert/strict'
import type { D1Database } from '@cloudflare/workers-types'
import { parseKioskLookup, parseKioskSelection } from '../src/domain/kioskLookup.ts'
import { parseKioskAttendance } from '../src/domain/kioskAttendance.ts'
import { createMemberRegistrationStore, type MemberActor } from '../workers/members/registration.ts'
import { createMemberChangeStore } from '../workers/members/changes.ts'
import { createMemberQueryStore } from '../workers/members/queries.ts'
import { createMemberHistoryStore } from '../workers/members/history.ts'
import { createProductStore } from '../workers/products/store.ts'
import { createMembershipPurchaseStore } from '../workers/memberships/purchases.ts'
import { createMembershipPauseResolutionStore } from '../workers/memberships/pause-resolutions.ts'
import { createMembershipPauseStore } from '../workers/memberships/pauses.ts'
import { createDeviceStore } from '../workers/devices/store.ts'
import { rotateDeviceCredential } from '../workers/devices/credentials.ts'
import { kioskSessionResponse } from '../workers/devices/session-router.ts'
import { AuthError, randomCredential } from '../workers/auth/http.ts'
import type { AuthEnvironment } from '../workers/auth/http.ts'
import { kioskLookupResponse } from '../workers/kiosk/router.ts'
import { kioskAttendanceResponse } from '../workers/attendance/router.ts'
import { readAdminAttendance } from '../workers/attendance/admin-queries.ts'

const DOJO = 'rouge-suwon'
const NOW = '2026-10-07T00:00:00.000Z'
const TODAY = '2026-10-07'
const ORIGIN = 'http://localhost:5173'
const FAMILY_PHONE = '01099008866'

type WorkflowTestEnvironment = AuthEnvironment & {
  APP_ENV: 'test'
  TEST_TODAY: string
}

/** 같은 가상 회원의 등록·구매·기기 출석·연장·휴회·관리자 보존 조회를 격리 D1에서 이어 검증한다. */
export async function verifyOperationalWorkflow(database: D1Database, actor: MemberActor) {
  const registration = createMemberRegistrationStore(database)
  const member = await registration.register(
    actor,
    DOJO,
    {
      name: '검증가',
      phone: FAMILY_PHONE,
      registeredDate: TODAY,
      note: '합성 운영 흐름',
    },
    'operational-member-first',
    NOW,
  )
  const family = await registration.register(
    actor,
    DOJO,
    {
      name: '검증나',
      phone: FAMILY_PHONE,
      registeredDate: TODAY,
      note: '같은 전화번호의 다른 ID',
    },
    'operational-member-family',
    NOW,
  )
  assert.notEqual(member.id, family.id)
  await assert.rejects(
    () =>
      registration.register(
        actor,
        DOJO,
        { name: member.name, phone: member.phone, registeredDate: TODAY, note: '' },
        'operational-duplicate-member',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.code === 'DUPLICATE_MEMBER',
  )
  const product = await createProductStore(database).create(
    actor,
    DOJO,
    {
      name: '통합 검증 1개월',
      durationMonths: 1,
      isActive: true,
      salesTerms: '시작·종료일 포함, 달력 개월',
    },
    'operational-product-create',
    NOW,
  )
  const profile = async () => {
    const current = await createMemberQueryStore(database).find(actor, DOJO, member.id, TODAY, NOW)
    assert(current)
    return current
  }
  const purchase = async (key: string) => {
    const current = await profile()
    await createMembershipPurchaseStore(database, 'request').purchase(
      actor,
      DOJO,
      member.id,
      {
        productId: product.targetId,
        productVersion: 1,
        memberVersion: current.version,
        periodId: current.membership?.id ?? null,
        periodVersion: current.currentPeriodVersion ?? null,
        method: 'cash',
        note: '가상 수기 결제',
        expectedToday: TODAY,
        actualPaidDate: TODAY,
        termsConfirmed: true,
      },
      key,
      NOW,
    )
  }
  await purchase('operational-purchase-first')
  const firstPeriod = await profile()
  assert(firstPeriod.membership)
  assert.equal(firstPeriod.membership.startDate, TODAY)
  assert.equal(firstPeriod.membership.endDate, '2026-11-06')
  const history = () => createMemberHistoryStore(database).read(actor, DOJO, member.id, 1, NOW)
  const originalHistory = await history()
  assert(originalHistory)
  assert.equal(originalHistory.purchases.length, 1)
  assert.equal(originalHistory.payments.length, 1)
  await assert.rejects(() => purchase('operational-purchase-advance-rejected'), {
    code: 'MEMBERSHIP_ADVANCE_PURCHASE_BLOCKED',
  })
  assert.deepEqual(await profile(), firstPeriod)
  assert.deepEqual(await history(), originalHistory)

  const devices = createDeviceStore(database)
  const device = await devices.register(
    actor,
    DOJO,
    { name: '가상 통합 태블릿' },
    'operational-device-register',
    NOW,
  )
  const credential = randomCredential()
  await rotateDeviceCredential(
    database,
    actor,
    DOJO,
    device.targetId,
    { version: 1, credential },
    'operational-device-credential',
    NOW,
  )
  const environment = {
    DB: database,
    APP_ENV: 'test',
    AUTH_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'local-test',
    AUTH_ORIGIN: ORIGIN,
    TEST_TODAY: TODAY,
  } satisfies WorkflowTestEnvironment
  const kioskRequest = (path: string, body: unknown, key?: string) =>
    new Request(`${ORIGIN}/api/kiosk/${path}?branchId=${DOJO}`, {
      method: 'POST',
      headers: {
        Origin: ORIGIN,
        'Content-Type': 'application/json',
        Cookie: `bjj_kiosk=${credential}`,
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify(body),
    })
  const connection = await kioskSessionResponse(
    kioskRequest('session', { credential }),
    environment,
    NOW,
  )
  assert.equal(connection.status, 200)
  assert(connection.headers.get('Set-Cookie')?.includes('HttpOnly'))
  assert(connection.headers.get('Set-Cookie')?.includes('Max-Age=31536000'))
  const lookup = await kioskLookupResponse(
    kioskRequest('member-lookups', { lastFour: '8866' }),
    environment,
    NOW,
  )
  assert.equal(lookup.status, 200)
  assert(lookup.headers.get('Set-Cookie')?.includes('Max-Age=31536000'))
  const candidates = parseKioskLookup(await lookup.json())
  assert.equal(candidates.outcome, 'choose')
  assert.equal(candidates.candidates.length, 2)
  const candidate = candidates.candidates.find((entry) => entry.displayName === '검증가')
  assert(candidate)
  const selectedBody = { selectionToken: candidate.selectionToken }
  const select = () =>
    kioskLookupResponse(kioskRequest('member-selections', selectedBody), environment, NOW)
  const selected = await select()
  assert.equal(selected.status, 200)
  assert(selected.headers.get('Set-Cookie')?.includes('Max-Age=31536000'))
  const selectedMember = parseKioskSelection(await selected.json())
  assert.equal(selectedMember.today, TODAY)
  assert.equal(
    selectedMember.endDate,
    '2026-11-06',
    '키오스크에는 오늘 이용 중인 회원권의 종료일을 표시합니다.',
  )
  const checkIn = (key: string, body = selectedBody) =>
    kioskAttendanceResponse(kioskRequest('check-ins', body, key), environment, NOW)
  const stored = await checkIn('operational-attendance-first')
  assert.equal(stored.status, 200)
  assert(stored.headers.get('Set-Cookie')?.includes('Max-Age=31536000'))
  assert.equal(stored.headers.get('Cache-Control'), 'no-store')
  const receipt = parseKioskAttendance(await stored.json())
  assert.equal(receipt.outcome, 'created')
  assert.equal(receipt.replayed, false)
  assert.equal(receipt.attendanceDate, TODAY)
  const repeated = await checkIn('operational-attendance-first')
  assert.equal(repeated.status, 200)
  assert.deepEqual(parseKioskAttendance(await repeated.json()), { ...receipt, replayed: true })

  const pauseStore = createMembershipPauseStore(database, 'request')
  const pauseDay = '2026-10-08'
  const pauseNow = '2026-10-07T15:00:01.000Z'
  const pauseRequest = {
    memberVersion: firstPeriod.version,
    periodId: firstPeriod.membership.id,
    periodVersion: firstPeriod.currentPeriodVersion ?? 0,
    startDate: pauseDay,
    endDate: '2026-10-10',
    reason: '통합 흐름 가상 휴회',
    expectedToday: TODAY,
  }
  await assert.rejects(
    () =>
      pauseStore.register(
        actor,
        DOJO,
        member.id,
        { ...pauseRequest, startDate: TODAY },
        'operational-pause-attended',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  await pauseStore.register(actor, DOJO, member.id, pauseRequest, 'operational-pause-register', NOW)
  const paused = await profile()
  assert.equal(paused.status, 'active')
  const pauseEnvironment = { ...environment, TEST_TODAY: pauseDay }
  assert.equal(paused.membership?.endDate, '2026-11-09')
  assert.equal((await select()).status, 409)
  const freshLookup = await kioskLookupResponse(
    kioskRequest('member-lookups', { lastFour: '8866' }),
    pauseEnvironment,
    pauseNow,
  )
  assert.equal(freshLookup.status, 200)
  const freshCandidate = parseKioskLookup(await freshLookup.json()).candidates.find(
    (entry) => entry.displayName === '검증가',
  )
  assert(freshCandidate)
  const freshBody = { selectionToken: freshCandidate.selectionToken }
  const pausedSelection = await kioskLookupResponse(
    kioskRequest('member-selections', freshBody),
    pauseEnvironment,
    pauseNow,
  )
  assert.equal(pausedSelection.status, 200)
  assert.equal(parseKioskSelection(await pausedSelection.json()).status, 'paused')
  const denied = await kioskAttendanceResponse(
    kioskRequest('check-ins', freshBody, 'operational-attendance-new-paused'),
    pauseEnvironment,
    pauseNow,
  )
  assert.equal(denied.status, 409)
  assert.equal(denied.headers.get('Set-Cookie'), null)
  assert.deepEqual(await denied.json(), {
    code: 'MEMBERSHIP_PAUSED',
    message: '현재 회원권으로 출석할 수 없습니다.',
  })
  const oldResult = await kioskAttendanceResponse(
    kioskRequest('check-ins', selectedBody, 'operational-attendance-first'),
    pauseEnvironment,
    pauseNow,
  )
  assert.equal(oldResult.status, 200)
  assert.deepEqual(parseKioskAttendance(await oldResult.json()), { ...receipt, replayed: true })
  const finalHistory = await history()
  assert(finalHistory)
  assert.deepEqual(finalHistory.purchases, originalHistory.purchases)
  assert.deepEqual(finalHistory.payments, originalHistory.payments)
  assert.equal(finalHistory.pauses.length, 1)
  assert.equal(finalHistory.pauses[0]?.grantedDays, 3)
  const attendance = await readAdminAttendance(database, actor, DOJO, member.id, TODAY, TODAY, NOW)
  assert.equal(attendance.entries.length, 1)
  assert.equal(attendance.entries[0]?.id, receipt.attendanceId)
  assert.equal(attendance.entries[0]?.checkedInAt, receipt.checkedInAt)
  const rejoin = { name: member.name, phone: member.phone, registeredDate: TODAY, note: '' }
  await assert.rejects(
    () => registration.register(actor, DOJO, rejoin, 'operational-paused-duplicate', NOW),
    (error: unknown) => error instanceof AuthError && error.code === 'DUPLICATE_MEMBER',
  )
  const changes = createMemberChangeStore(database, 'request')
  await assert.rejects(
    () =>
      changes.withdraw(
        actor,
        DOJO,
        member.id,
        { version: paused.version },
        'operational-pause-withdraw',
        NOW,
      ),
    (error: unknown) => error instanceof AuthError && error.status === 409,
  )
  const booked = finalHistory.pauses[0]
  assert(booked && paused.currentPeriodVersion)
  await createMembershipPauseResolutionStore(database, 'request').resolve(
    actor,
    DOJO,
    member.id,
    booked.id,
    'cancel',
    {
      memberVersion: paused.version,
      periodId: booked.periodId,
      periodVersion: paused.currentPeriodVersion,
      expectedToday: TODAY,
      reason: '탈퇴 전 예약 취소',
    },
    'operational-before-withdraw-cancel',
    NOW,
  )
  await changes.withdraw(
    actor,
    DOJO,
    member.id,
    { version: (await profile()).version },
    'operational-old-id-withdraw',
    NOW,
  )
  const rejoined = await registration.register(actor, DOJO, rejoin, 'operational-new-member', NOW)
  assert.notEqual(rejoined.id, member.id)
  await createMembershipPurchaseStore(database, 'request').purchase(
    actor,
    DOJO,
    rejoined.id,
    {
      productId: product.targetId,
      productVersion: product.version,
      memberVersion: rejoined.version,
      periodId: null,
      periodVersion: null,
      method: 'cash',
      note: '재가입 합성 구매',
      expectedToday: TODAY,
      actualPaidDate: TODAY,
      termsConfirmed: true,
    },
    'operational-rejoin-purchase',
    NOW,
  )
  const rejoinedLookup = await kioskLookupResponse(
    kioskRequest('member-lookups', { lastFour: '8866' }),
    environment,
    NOW,
  )
  assert.equal(rejoinedLookup.status, 200)
  const rejoinedCandidates = parseKioskLookup(await rejoinedLookup.json())
  assert.equal(rejoinedCandidates.outcome, 'choose')
  assert.equal(rejoinedCandidates.candidates.length, 2)
  const rejoinedToken = rejoinedCandidates.candidates.find(
    (entry) => entry.displayName === rejoined.name,
  )?.selectionToken
  assert(rejoinedToken)
  const rejoinedCheckIn = await checkIn('operational-rejoined-attendance', {
    selectionToken: rejoinedToken,
  })
  assert.equal(rejoinedCheckIn.status, 200)
  const rejoinedReceipt = parseKioskAttendance(await rejoinedCheckIn.json())
  assert.notEqual(rejoinedReceipt.attendanceId, receipt.attendanceId)
  const rejoinedAttendance = await readAdminAttendance(
    database,
    actor,
    DOJO,
    rejoined.id,
    TODAY,
    TODAY,
    NOW,
  )
  assert.equal(rejoinedAttendance.entries[0]?.id, rejoinedReceipt.attendanceId)
  const oldAttendance = await readAdminAttendance(
    database,
    actor,
    DOJO,
    member.id,
    TODAY,
    TODAY,
    NOW,
  )
  assert.deepEqual(oldAttendance.entries, attendance.entries)
  const oldHistory = await history()
  assert.deepEqual(oldHistory?.purchases, finalHistory.purchases)
  assert.deepEqual(oldHistory?.payments, finalHistory.payments)
  await devices.revoke(
    actor,
    DOJO,
    device.targetId,
    { version: 2 },
    'operational-device-revoke',
    NOW,
  )
  assert.equal((await checkIn('operational-attendance-first')).status, 401)
  console.info(
    '격리 D1 동일 회원의 등록·공유 번호·달력 구매/연장·기기 연결·출석 재확인·휴회·원결제/최초 출석 보존·기기 해제 통합 흐름 통과. 실기기·원격 CPU 검증 아님.',
  )
  console.info(
    '정확한 중복 거절 뒤 공유 번호 후보 유지, 탈퇴·재가입의 신규 출석과 이전 이력 보존 검증 통과.',
  )
}
