import { addDays } from '../../src/domain/membership.ts'
import { parseMemberRegistration } from '../../src/domain/memberManagement.ts'

const EXPECTED_PRODUCTS = 19
const EXPECTED_CONTRACTS = 319
const EXPECTED_IMPORTED = 318
const EXPECTED_PURCHASES = 306
const EXPECTED_EXPIRED_WITHOUT_PURCHASE = 12
const ADJUSTMENT_REASON = '광주점 데이터 이관으로 기존 잔여 횟수 반영'

type Product = {
  sourceId: string
  name: string
  type: 'months' | 'sessions'
  durationMonths: number | null
  weeklyAttendanceDays: number | null
  totalSessions: number | null
}

type Contract = {
  sourceId: string
  name: string
  phone: string
  registeredDate: string
  note: string
  productSourceId: string
  startDate: string
  endDate: string
  excluded: boolean
  remainingSessions: number | null
  withoutPurchase: boolean
  weeklyEvidence: 'explicit' | 'branch_unlimited' | null
}

export type GwangjuMigrationPlan = {
  referenceDate: string
  approvalEvidence: string
  products: Product[]
  contracts: Contract[]
  excludedSourceId: string
  adjustmentReason: string
}

function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('이관 입력 형식이 올바르지 않습니다.')
  const entries = Object.entries(value)
  if (entries.length !== keys.length || entries.some(([key]) => !keys.includes(key)))
    throw new Error('허용하지 않거나 누락된 이관 입력 항목이 있습니다.')
  return Object.fromEntries(entries)
}

function text(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.includes('\0'))
    throw new Error('이관 입력의 문자열을 확인해주세요.')
  return value
}

function integer(value: unknown, min: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min)
    throw new Error('이관 입력의 숫자를 확인해주세요.')
  return value
}

function date(value: unknown): string {
  const result = text(value)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result)) throw new Error('이관 날짜를 확인해주세요.')
  try {
    if (addDays(result, 0) !== result) throw new Error('invalid')
  } catch {
    throw new Error('이관 날짜를 확인해주세요.')
  }
  return result
}

function flag(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new Error('이관 처리 구분을 확인해주세요.')
  return value
}

function product(value: unknown): Product {
  const item = object(value, [
    'sourceId',
    'name',
    'type',
    'durationMonths',
    'weeklyAttendanceDays',
    'totalSessions',
  ])
  const sourceId = text(item.sourceId)
  const name = text(item.name)
  if (item.type === 'months') {
    const durationMonths = integer(item.durationMonths, 1)
    const weeklyAttendanceDays = integer(item.weeklyAttendanceDays, 1)
    if (weeklyAttendanceDays > 7 || item.totalSessions !== null)
      throw new Error('개월권 상품 조건을 확인해주세요.')
    return {
      sourceId,
      name,
      type: 'months',
      durationMonths,
      weeklyAttendanceDays,
      totalSessions: null,
    }
  }
  if (item.type === 'sessions') {
    const totalSessions = integer(item.totalSessions, 1)
    if (item.durationMonths !== null || item.weeklyAttendanceDays !== null)
      throw new Error('횟수권 상품 조건을 확인해주세요.')
    return {
      sourceId,
      name,
      type: 'sessions',
      durationMonths: null,
      weeklyAttendanceDays: null,
      totalSessions,
    }
  }
  throw new Error('이관 상품 유형을 확인해주세요.')
}

function contract(value: unknown): Contract {
  const item = object(value, [
    'sourceId',
    'name',
    'phone',
    'registeredDate',
    'note',
    'productSourceId',
    'startDate',
    'endDate',
    'excluded',
    'remainingSessions',
    'withoutPurchase',
    'weeklyEvidence',
  ])
  const member = parseMemberRegistration({
    name: item.name,
    phone: item.phone,
    registeredDate: item.registeredDate,
    note: item.note,
  })
  if (
    item.weeklyEvidence !== null &&
    item.weeklyEvidence !== 'explicit' &&
    item.weeklyEvidence !== 'branch_unlimited'
  )
    throw new Error('주간 출석 한도 근거를 확인해주세요.')
  const startDate = date(item.startDate)
  const endDate = date(item.endDate)
  if (startDate > endDate) throw new Error('이관 이용기간을 확인해주세요.')
  return {
    sourceId: text(item.sourceId),
    ...member,
    productSourceId: text(item.productSourceId),
    startDate,
    endDate,
    excluded: flag(item.excluded),
    remainingSessions: item.remainingSessions === null ? null : integer(item.remainingSessions, 0),
    withoutPurchase: flag(item.withoutPurchase),
    weeklyEvidence: item.weeklyEvidence,
  }
}

/** 승인된 광주 집계와 허용 열을 대조한다. 입력값을 출력하거나 DB를 변경하지 않는다. */
export function planGwangjuMigration(value: unknown, approved: unknown): GwangjuMigrationPlan {
  const input = object(value, ['referenceDate', 'products', 'contracts'])
  const referenceDate = date(input.referenceDate)
  if (!Array.isArray(input.products) || !Array.isArray(input.contracts))
    throw new Error('이관 상품과 계약 목록을 확인해주세요.')
  const products = input.products.map(product)
  const contracts = input.contracts.map(contract)
  const productIds = new Set(products.map((item) => item.sourceId))
  const contractIds = new Set(contracts.map((item) => item.sourceId))
  if (
    products.length !== EXPECTED_PRODUCTS ||
    productIds.size !== EXPECTED_PRODUCTS ||
    products.filter((item) => item.type === 'months').length !== 10 ||
    contracts.length !== EXPECTED_CONTRACTS ||
    contractIds.size !== EXPECTED_CONTRACTS
  )
    throw new Error('원본 상품 또는 계약 집계가 일치하지 않습니다.')
  // 승인 명세는 입력과 별개로 제공한다. 호출자 자료의 신뢰성 자체를 증명하지는 않는다.
  const approval = object(approved, ['excludedSourceId', 'contracts', 'products'])
  if (!Array.isArray(approval.contracts) || !Array.isArray(approval.products))
    throw new Error('별도 승인 명세를 확인해주세요.')
  const approvedProducts = approval.products.map(product)
  if (
    approvedProducts.length !== EXPECTED_PRODUCTS ||
    new Set(approvedProducts.map((item) => item.sourceId)).size !== EXPECTED_PRODUCTS
  )
    throw new Error('승인 상품 명세를 확인해주세요.')
  const expectedProducts = new Map(approvedProducts.map((item) => [item.sourceId, item]))
  for (const actual of products) {
    const expected = expectedProducts.get(actual.sourceId)
    if (!expected || JSON.stringify(expected) !== JSON.stringify(actual))
      throw new Error('원본 상품과 승인 상품 명세가 일치하지 않습니다.')
  }
  const approvedContracts = approval.contracts.map((entry) =>
    object(entry, [
      'sourceId',
      'status',
      'productSourceId',
      'startDate',
      'endDate',
      'productType',
      'durationMonths',
      'weeklyAttendanceDays',
      'totalSessions',
      'remainingSessions',
      'withoutPurchase',
      'weeklyEvidence',
    ]),
  )
  if (
    approvedContracts.length !== EXPECTED_CONTRACTS ||
    new Set(approvedContracts.map((item) => item.sourceId)).size !== EXPECTED_CONTRACTS ||
    approvedContracts.filter((item) => item.status === 'suspended').length !== 1 ||
    approvedContracts.some((item) => item.status !== 'suspended' && item.status !== 'eligible') ||
    approvedContracts.find((item) => item.status === 'suspended')?.sourceId !==
      approval.excludedSourceId
  )
    throw new Error('승인 대상 명세를 확인해주세요.')
  const expectedContracts = new Map(approvedContracts.map((item) => [item.sourceId, item]))
  for (const item of contracts) {
    const expected = expectedContracts.get(item.sourceId)
    const terms = expectedProducts.get(item.productSourceId)
    if (
      !expected ||
      !terms ||
      expected.status !== (item.excluded ? 'suspended' : 'eligible') ||
      expected.productSourceId !== item.productSourceId ||
      expected.startDate !== item.startDate ||
      expected.endDate !== item.endDate ||
      expected.productType !== terms.type ||
      expected.durationMonths !== terms.durationMonths ||
      expected.weeklyAttendanceDays !== terms.weeklyAttendanceDays ||
      expected.totalSessions !== terms.totalSessions ||
      expected.remainingSessions !== item.remainingSessions ||
      expected.withoutPurchase !== item.withoutPurchase ||
      expected.weeklyEvidence !== item.weeklyEvidence
    )
      throw new Error('개별 계약과 승인 명세가 일치하지 않습니다.')
  }
  const excluded = contracts.filter((item) => item.excluded)
  const included = contracts.filter((item) => !item.excluded)
  if (excluded.length !== 1 || included.length !== EXPECTED_IMPORTED)
    throw new Error('정지 제외와 적재 대상 집계가 일치하지 않습니다.')
  const productsById = new Map(products.map((item) => [item.sourceId, item]))
  const adjustments: string[] = []
  for (const item of contracts) {
    const terms = productsById.get(item.productSourceId)
    if (!terms) throw new Error('계약에 대응하는 상품이 없습니다.')
    if (
      terms.type === 'months' &&
      (item.remainingSessions !== null || item.withoutPurchase || item.weeklyEvidence === null)
    )
      throw new Error('개월권 계약의 잔여 또는 구매 구분을 확인해주세요.')
    if (
      terms.type === 'sessions' &&
      (item.remainingSessions === null || item.weeklyEvidence !== null)
    )
      throw new Error('횟수권 계약의 잔여를 확인해주세요.')
    if (item.excluded) continue
    if (item.withoutPurchase && (item.remainingSessions !== 0 || item.endDate >= referenceDate))
      throw new Error('무구매 계약은 만료된 잔여 0회여야 합니다.')
    if (
      terms.totalSessions !== null &&
      item.remainingSessions !== null &&
      item.remainingSessions > terms.totalSessions
    )
      adjustments.push(`${terms.totalSessions}:${item.remainingSessions}`)
  }
  const monthContracts = contracts.filter(
    (item) => productsById.get(item.productSourceId)?.type === 'months',
  )
  const countMonths = (days: number) =>
    monthContracts.filter(
      (item) => productsById.get(item.productSourceId)?.weeklyAttendanceDays === days,
    ).length
  const confirmed = monthContracts.filter((item) => item.weeklyEvidence === 'branch_unlimited')
  const confirmedCount = (months: number) =>
    confirmed.filter((item) => {
      const terms = productsById.get(item.productSourceId)
      return terms?.durationMonths === months && terms.weeklyAttendanceDays === 7
    }).length
  if (
    monthContracts.length !== 298 ||
    countMonths(3) !== 102 ||
    countMonths(7) !== 196 ||
    confirmed.length !== 48 ||
    confirmedCount(1) !== 30 ||
    confirmedCount(3) !== 18
  )
    throw new Error('원본 개월권 주간 한도와 지점 확인 집계가 일치하지 않습니다.')
  if (
    included.filter((item) => item.withoutPurchase).length !== EXPECTED_EXPIRED_WITHOUT_PURCHASE ||
    included.filter((item) => !item.withoutPurchase).length !== EXPECTED_PURCHASES ||
    adjustments.sort().join(',') !== '15:26,5:6'
  )
    throw new Error('구매·무구매 또는 초과 잔여 집계가 일치하지 않습니다.')
  return {
    referenceDate,
    approvalEvidence: JSON.stringify({
      excludedSourceId: approval.excludedSourceId,
      products: approvedProducts.slice().sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
      contracts: approvedContracts
        .map((item) =>
          Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, item[key]]),
          ),
        )
        .sort((a, b) => String(a.sourceId).localeCompare(String(b.sourceId))),
    }),
    products: products.slice().sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
    contracts: included.slice().sort((a, b) => a.sourceId.localeCompare(b.sourceId)),
    excludedSourceId: excluded[0].sourceId,
    adjustmentReason: ADJUSTMENT_REASON,
  }
}
