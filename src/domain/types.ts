import type { SessionReservationTerm } from './membership.ts'

export type MembershipStatus = 'active' | 'expired' | 'paused' | 'upcoming' | 'none' | 'refunded'

export type MembershipPauseInterval = { startDate: string; endDate: string }

export type MembershipContractTerms =
  | { type: 'months'; weeklyAttendanceDays: number }
  | { type: 'sessions'; totalSessions: number; remainingSessions: number }

export type MembershipScheduleOption = {
  id: string
  productName: string | null
  durationMonths: number | null
  startDate: string
  endDate: string
  protectedEndDate: string
  isAdvance: boolean
  canCorrectStart?: boolean
  weeklyAttendanceDays?: number
}

export type CurrentMembership = {
  id: string
  productName: string | null
  startDate: string
  endDate: string
  status: 'active' | 'refunded'
  pauses: MembershipPauseInterval[]
  terms?: MembershipContractTerms
  attendedWeekDays?: number
  schedules?: MembershipScheduleOption[]
  sessionsEndedOn?: string
  refundEndedOn?: string
}

export type Member = import('./memberSort.ts').SortFields & {
  id: string
  branchId: string
  name: string
  phone: string
  belt: string
  stripes: number
  note: string
  membership?: CurrentMembership
}

export type MembershipProduct = {
  id: string
  name: string
  durationMonths: number
}

export type BranchPreviewData = {
  branchId: string
  members: Member[]
  products: MembershipProduct[]
  metadata: {
    source: 'd1'
    environment: 'development' | 'test'
    dataset: 'synthetic-v1'
    loadedAt: string
    referenceDate: string
    today: string
  }
}

export type MembershipPeriodHistory = Pick<
  CurrentMembership,
  'id' | 'startDate' | 'endDate' | 'status'
> & { type?: 'sessions' }

export type MembershipPurchaseHistory = {
  id: string
  periodId: string
  productName: string
  durationMonths: number | null
  totalSessions?: number
  initialRemainingSessions?: number
  initialRemainingReason?: string
  calculatedStartDate: string
  calculatedEndDate: string
  salesTerms: string
  purchasedAt: string | null
  salesTermsSnapshotJson?: string
  purchaseOrigin?:
    | { kind: 'afterExpiry' }
    | { kind: 'reservedMonths' }
    | { kind: 'reservedSessions'; term: SessionReservationTerm }
  endDateReason?: string
  weeklyAttendanceDays?: number
  cancellation?: {
    cancelledAt: string
    reason: string
    cancelledBy: string
  }
} & Partial<HistoryRecording>

export type PaymentDateChange = {
  sequence: number
  beforeDate: string | null
  afterDate: string
  reason: string
  recordedBy: string
  recordedById: string
  recordedAt: string
}

export type PaymentHistory = {
  note?: string
  id: string
  purchaseId: string
  method: 'cash' | 'card' | 'bank_transfer' | 'other'
  paidAt: string
  actualPaidDate?: string | null
  dateChanges?: PaymentDateChange[]
  cancelled?: boolean
} & Partial<HistoryRecording>

export type MembershipRefundHistory = {
  id: string
  periodId: string
  refundDate: string
  reservationPayment?: 'collected' | 'uncollected'
  endedOn?: string
  reason: string
} & Partial<HistoryRecording>

export type ScheduleHistoryDates = {
  id: string
  productName: string | null
  beforeStartDate: string
  beforeEndDate: string
  afterStartDate: string
  afterEndDate: string
}

export type MembershipPauseHistory = {
  registeredPurchaseCount?: number | null
  currentPurchaseCount?: number
  id: string
  periodId: string
  requestedStartDate: string
  requestedEndDate: string
  actualStartDate: string | null
  actualEndDate: string | null
  grantedDays: number
  recoveredDays: number
  reason: string
  status: 'registered' | 'cancelled' | 'returned'
  scheduledChanges?: ScheduleHistoryDates[]
  exhaustionCancelledAt?: string
  exhaustionReason?: string
  refundResolution?: 'cancelled' | 'ended'
  resolvedBy?: string | null
  resolvedById?: string | null
  resolvedAt?: string | null
} & Partial<HistoryRecording>

export type MembershipChangeKind =
  | 'registration'
  | 'extension'
  | 'pause'
  | 'pause_cancel'
  | 'pause_return'
  | 'compensation'
  | 'compensation_correction'
  | 'adjustment'
  | 'refund'

export type MembershipChangeHistory = {
  id: string
  periodId: string
  kind: MembershipChangeKind
  beforeStartDate: string | null
  beforeEndDate: string | null
  afterStartDate: string
  afterEndDate: string
  reason: string
  createdAt: string
  beforeStatus?: 'active' | 'refunded' | null
  afterStatus?: 'active' | 'refunded'
  durationMonths?: number | null
  daysDelta?: number | null
  pauseId?: string
  refundId?: string
  scheduledChanges?: ScheduleHistoryDates[]
  correction?: { originalChangeId: string; beforeAppliedDays: number; afterAppliedDays: number }
} & Partial<HistoryRecording>

export type HistoryRecording = {
  recordedBy: string
  recordedById: string
  recordedAt: string
}

export type MembershipSessionAdjustmentHistory = HistoryRecording & {
  id: string
  periodId: string
  beforeRemainingSessions: number
  afterRemainingSessions: number
  reason: string
}

export type AttendanceSessionHistory = {
  id: string
  periodId: string
  attendanceDate: string
  recordedAt: string
  recordedBy: string
  remainingSessions: number
}

export type MembershipSessionEndHistory = {
  id: string
  periodId: string
  beforeEndDate: string
  endedOn: string
  beforeRemainingSessions: number
  reason: string
  recordedAt: string
  recordedBy: string
} & (
  | { source: 'attendance'; attendanceId: string }
  | { source: 'adjustment'; adjustmentId: string; recordedById: string }
)

export type MemberHistory = {
  branchId: string
  memberId: string
  periods: MembershipPeriodHistory[]
  purchases: MembershipPurchaseHistory[]
  payments: PaymentHistory[]
  refunds: MembershipRefundHistory[]
  pauses: MembershipPauseHistory[]
  changes: MembershipChangeHistory[]
  correctionCandidate?: {
    originalChangeId: string
    originalDays: number
    appliedDays: number
  } | null
  sessionAdjustments?: MembershipSessionAdjustmentHistory[]
  sessionAttendances?: AttendanceSessionHistory[]
  sessionEnds?: MembershipSessionEndHistory[]
}
