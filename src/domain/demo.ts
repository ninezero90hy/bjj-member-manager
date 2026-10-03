import { addDays, todayInSeoul } from './membership'
import type { Member, MembershipProduct } from './types'

const today = todayInSeoul()

// Fictional sample records for the UI preview. No real member data is included.
// Keep the seed unchanged; create copies when implementing editable demo state.
export const membershipProducts: MembershipProduct[] = [
  { id: '30-days', name: '30일권', durationDays: 30, price: 150_000 },
  { id: '90-days', name: '90일권', durationDays: 90, price: 420_000 },
  { id: '180-days', name: '180일권', durationDays: 180, price: 780_000 },
]

export const demoMembers: Member[] = [
  {
    branchId: 'rouge-suwon',
    id: 'demo-01',
    name: '김도윤',
    phone: '01000001234',
    belt: '화이트',
    stripes: 2,
    note: '가상 회원 · 저녁 수업',
    membership: {
      productName: '90일권',
      startDate: addDays(today, -84),
      endDate: addDays(today, 5),
    },
  },
  {
    branchId: 'rouge-suwon',
    id: 'demo-02',
    name: '이서연',
    phone: '01000005678',
    belt: '블루',
    stripes: 1,
    note: '가상 회원 · 오전 수업',
    membership: {
      productName: '30일권',
      startDate: addDays(today, -9),
      endDate: addDays(today, 20),
    },
  },
  {
    branchId: 'rouge-suwon',
    id: 'demo-03',
    name: '박지호',
    phone: '01000009876',
    belt: '화이트',
    stripes: 0,
    note: '가상 회원 · 회원권 만료 예시',
    membership: {
      productName: '30일권',
      startDate: addDays(today, -36),
      endDate: addDays(today, -7),
    },
  },
  {
    branchId: 'rouge-suwon',
    id: 'demo-04',
    name: '최하린',
    phone: '01011111234',
    belt: '퍼플',
    stripes: 0,
    note: '가상 회원 · 휴회 및 뒤 4자리 중복 예시',
    membership: {
      productName: '90일권',
      startDate: addDays(today, -44),
      endDate: addDays(today, 45),
      paused: true,
    },
  },
  {
    branchId: 'rouge-suwon',
    id: 'demo-05',
    name: '정우진',
    phone: '01000002468',
    belt: '화이트',
    stripes: 0,
    note: '가상 회원 · 시작 전 회원권 예시',
    membership: {
      productName: '30일권',
      startDate: addDays(today, 3),
      endDate: addDays(today, 32),
    },
  },
  {
    branchId: 'rouge-suwon',
    id: 'demo-06',
    name: '한지안',
    phone: '01000000007',
    belt: '화이트',
    stripes: 0,
    note: '가상 회원 · 회원권 미등록 및 앞자리 0 유지 예시',
  },
]

// Independent fictional records: matching phone suffixes across branches are allowed.
demoMembers.push(
  {
    ...structuredClone(demoMembers[1]),
    id: 'gwangju-demo-01',
    branchId: 'rouge-gwangju',
    name: '윤가람',
  },
  {
    ...structuredClone(demoMembers[2]),
    id: 'seongnam-demo-01',
    branchId: '10thplanet-seongnam',
    name: '오하늘',
  },
)
