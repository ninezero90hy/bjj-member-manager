export type MembershipStatus = 'active' | 'expired' | 'paused' | 'upcoming' | 'none'

export type Member = {
  id: string
  branchId: string
  name: string
  phone: string
  belt: string
  stripes: number
  note: string
  membership?: {
    productName: string
    startDate: string
    endDate: string
    paused?: boolean
  }
}

export type MembershipProduct = {
  id: string
  name: string
  durationDays: number
  price: number
}
