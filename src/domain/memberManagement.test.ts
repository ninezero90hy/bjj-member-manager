import { describe, expect, it } from 'vitest'
import {
  parseMemberListSearch,
  parseMemberRegistration,
  parseMemberSearch,
} from './memberManagement.ts'

const registration = {
  name: ' 가상 회원 ',
  phone: '010-1234-5678',
  registeredDate: '2026-10-07',
  note: ' 가상 메모 ',
}

describe('회원 등록 입력', () => {
  it('이름·메모를 정리하고 공유 가능한 전화번호를 숫자로 정규화한다', () => {
    expect(parseMemberRegistration(registration)).toEqual({
      name: '가상 회원',
      phone: '01012345678',
      registeredDate: '2026-10-07',
      note: '가상 메모',
    })
  })
  it.each([
    null,
    [],
    { ...registration, name: '' },
    { ...registration, name: 'a'.repeat(101) },
    { ...registration, phone: '010hello12345678' },
    { ...registration, phone: '123' },
    { ...registration, registeredDate: '2026-02-29' },
    { ...registration, registeredDate: '2026-1-1' },
    { ...registration, note: 'a'.repeat(2001) },
    { ...registration, dojoId: 'other-dojo' },
    { ...registration, membership: { startDate: '2026-10-07' } },
  ])('외부 무효 입력과 범위 밖 필드를 거절한다', (value) => {
    expect(() => parseMemberRegistration(value)).toThrow(RangeError)
  })
})

describe('서버 회원 검색 조건', () => {
  it('유효한 이전 페이지 조건을 검증하고 목록 검색에서 제외한다', () => {
    expect(parseMemberListSearch(new URLSearchParams('q=+가상+&status=none&page=2'))).toEqual({
      q: '가상',
      status: 'none',
    })
  })
  it('상품 ID를 중복 제거하고 다른 검색 조건을 보존한다', () => {
    expect(
      parseMemberListSearch(new URLSearchParams('q=kim&status=expired&productIds=p2,p1,p2')),
    ).toEqual({
      q: 'kim',
      status: 'expired',
      productIds: ['p2', 'p1'],
    })
  })
  it.each([
    'productIds=',
    'productIds=a,,b',
    'productIds=a%20b',
    'productIds=a&productIds=b',
    `productIds=${Array.from({ length: 51 }, (_, index) => `p${index}`).join(',')}`,
  ])('잘못된 상품 조건과 선택 한도 초과를 거절한다', (query) => {
    expect(() => parseMemberListSearch(new URLSearchParams(query))).toThrow(RangeError)
  })
  it('검색어·상태·페이지를 정리한다', () => {
    expect(parseMemberSearch(new URLSearchParams('q=+가상+&status=withdrawn&page=2'))).toEqual({
      q: '가상',
      status: 'withdrawn',
      page: 2,
    })
    expect(parseMemberSearch(new URLSearchParams())).toEqual({ q: '', status: 'all', page: 1 })
  })
  it.each([
    'page=0',
    'page=1001',
    'page=1.5',
    'page=1&page=2',
    'q=a&q=b',
    'status=invalid',
    'dojoId=other',
    `q=${'a'.repeat(101)}`,
  ])('무제한·중복·미지원 조건을 거절한다', (query) => {
    expect(() => parseMemberSearch(new URLSearchParams(query))).toThrow(RangeError)
    expect(() => parseMemberListSearch(new URLSearchParams(query))).toThrow(RangeError)
  })
})
