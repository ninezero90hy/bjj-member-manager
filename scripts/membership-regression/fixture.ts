import type { D1Database } from '@cloudflare/workers-types'
import type { MemberActor } from '../../workers/members/registration.ts'
import type { createProductStore } from '../../workers/products/store.ts'
import type { readSchedules } from '../../workers/memberships/schedules.ts'
import type { attendanceFixture } from '../verify-kiosk-attendance.ts'

export const BRANCH = 'rouge-suwon'
export const ORIGIN = 'http://localhost:5173'
export const MEMBER_URL = `${ORIGIN}/api/admin/dojos/${BRANCH}/members`
export const FIRST_DAY = '2026-10-07'
export const nowAt = (day: string) => `${day}T00:00:00.000Z`

type Reply = { status: number; body: unknown }
type Terminal = Awaited<ReturnType<typeof attendanceFixture>>

export type RegressionFixture = {
  database: D1Database
  actor: MemberActor
  products: ReturnType<typeof createProductStore>
  offered: Array<{ targetId: string }>
  addMember: (label: string, phone: string) => Promise<string>
  mutate: (
    memberId: string,
    path: string,
    day: string,
    input: object,
    method?: string,
    key?: string,
  ) => Promise<Reply>
  version: (
    memberId: string,
    day: string,
  ) => Promise<{
    memberVersion: number
    periodId: string | null
    periodVersion: number | null
  }>
  buy: (memberId: string, productId: string, day?: string, dates?: object) => Promise<Reply>
  change: (memberId: string, day: string, dates: object) => Promise<Reply>
  assertCode: (response: Reply, status: number, code?: string) => Promise<void>
  attend: (
    memberId: string,
    day: string,
    kiosk: boolean,
    terminal?: Terminal,
    instant?: string,
  ) => Promise<Reply>
  legacyAdvance: (memberId: string, productId: string, day?: string) => Promise<void>
  getRows: (memberId: string, day?: string) => ReturnType<typeof readSchedules>
  device: Terminal
  environment: {
    DB: D1Database
    APP_ENV: string
    AUTH_ENABLED: string
    GOOGLE_CLIENT_ID: string
    AUTH_ORIGIN: string
  }
  adminHeaders: Record<string, string>
}
