import { describe, expect, it } from 'vitest'
import { planGwangjuMigration } from './plan.ts'

import { syntheticInput } from './synthetic.ts'
import { syntheticApproval } from './synthetic-approval.ts'

describe('광주 이관 입력 대조', () => {
  it('독립 승인 명세와 다른 제외 대상 또는 개별 상품 교환을 거절한다', () => {
    const switchedExclusion = syntheticInput()
    switchedExclusion.contracts[21].excluded = true
    switchedExclusion.contracts[318].excluded = false
    expect(() => planGwangjuMigration(switchedExclusion, syntheticApproval())).toThrow()
  })

  it('합계가 같은 주3·주7 상품 교환을 거절한다', () => {
    const switchedProduct = syntheticInput()
    const first = switchedProduct.contracts[21].productSourceId
    switchedProduct.contracts[21].productSourceId = switchedProduct.contracts[171].productSourceId
    switchedProduct.contracts[171].productSourceId = first
    expect(() => planGwangjuMigration(switchedProduct, syntheticApproval())).toThrow()
  })

  it('같은 만료 상품의 잔여와 구매 여부 교환을 거절한다', () => {
    const changed = syntheticInput()
    ;[changed.contracts[0].remainingSessions, changed.contracts[17].remainingSessions] = [
      changed.contracts[17].remainingSessions,
      changed.contracts[0].remainingSessions,
    ]
    ;[changed.contracts[0].withoutPurchase, changed.contracts[17].withoutPurchase] = [
      changed.contracts[17].withoutPurchase,
      changed.contracts[0].withoutPurchase,
    ]
    expect(() => planGwangjuMigration(changed, syntheticApproval())).toThrow()
  })

  it('승인 명세 누락, 중복, 상품 조건 교환을 거절한다', () => {
    expect(() => planGwangjuMigration(syntheticInput(), undefined)).toThrow()
    const approval = syntheticApproval()
    approval.contracts[0] = { ...approval.contracts[1] }
    expect(() => planGwangjuMigration(syntheticInput(), approval)).toThrow()
    const altered = syntheticInput()
    altered.products[0].weeklyAttendanceDays = 7
    altered.products[7].weeklyAttendanceDays = 3
    expect(() => planGwangjuMigration(altered, syntheticApproval())).toThrow()
  })

  it('합성 319건에서 318건과 제외 1건, 무구매 12건과 사유를 보존한다', () => {
    const plan = planGwangjuMigration(syntheticInput(), syntheticApproval())
    expect(plan.products).toHaveLength(19)
    expect(plan.contracts).toHaveLength(318)
    expect(plan.excludedSourceId).toBe('contract-318')
    expect(plan.contracts.filter((item) => item.withoutPurchase)).toHaveLength(12)
    expect(plan.adjustmentReason).toBe('광주점 데이터 이관으로 기존 잔여 횟수 반영')
    expect(plan.contracts.find((item) => item.sourceId === 'contract-12')?.remainingSessions).toBe(
      6,
    )
    expect(plan.contracts.find((item) => item.sourceId === 'contract-13')?.remainingSessions).toBe(
      26,
    )
  })

  it('금지 열, 중복 계약, 미확인 상품을 거절한다', () => {
    const forbidden = syntheticInput()
    expect(() =>
      planGwangjuMigration({ ...forbidden, birthDate: '2026-01-01' }, syntheticApproval()),
    ).toThrow()
    expect(() =>
      planGwangjuMigration(
        {
          ...forbidden,
          contracts: forbidden.contracts.map((item, index) =>
            index === 0 ? { ...item, lastVisitDate: '2026-01-01' } : item,
          ),
        },
        syntheticApproval(),
      ),
    ).toThrow()
    const duplicate = syntheticInput()
    duplicate.contracts[1].sourceId = duplicate.contracts[0].sourceId
    expect(() => planGwangjuMigration(duplicate, syntheticApproval())).toThrow()
    const missingProduct = syntheticInput()
    missingProduct.contracts[0].productSourceId = 'unknown'
    expect(() => planGwangjuMigration(missingProduct, syntheticApproval())).toThrow()
  })

  it('만료 0회 무구매와 정확한 두 조정이 아니면 거절한다', () => {
    const notExpired = syntheticInput()
    notExpired.contracts[0].endDate = notExpired.referenceDate
    const notExpiredApproval = syntheticApproval()
    notExpiredApproval.contracts[0].endDate = notExpired.referenceDate
    expect(() => planGwangjuMigration(notExpired, notExpiredApproval)).toThrow(
      '무구매 계약은 만료된 잔여 0회여야 합니다.',
    )
    const remaining = syntheticInput()
    remaining.contracts[12].remainingSessions = 7
    const remainingApproval = syntheticApproval()
    remainingApproval.contracts[12].remainingSessions = 7
    expect(() => planGwangjuMigration(remaining, remainingApproval)).toThrow(
      '구매·무구매 또는 초과 잔여 집계가 일치하지 않습니다.',
    )
    const invalidDate = syntheticInput()
    invalidDate.contracts[0].startDate = '2026-02-30'
    expect(() => planGwangjuMigration(invalidDate, syntheticApproval())).toThrow(
      '이관 날짜를 확인해주세요.',
    )
  })
})
