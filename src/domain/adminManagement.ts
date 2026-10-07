import type { Branch } from '../config/branches.ts'
import type { AdminRole } from './admin.ts'

export type ManagedAdmin = {
  id: string
  email: string
  name: string
  role: AdminRole
  enabled: boolean
  version: number
  dojoIds: string[]
}

export type PendingAdminRequest = {
  id: string
  email: string
  name: string
  requestedAt: string
  expiresAt: string
}

export type AdminDirectory = {
  admins: ManagedAdmin[]
  requests: PendingAdminRequest[]
  dojos: Branch[]
  page: number
  pageSize: 20
  hasMore: boolean
}

export type AdminApproval = { requestId: string; role: AdminRole; dojoIds: string[] }
export type AdminUpdate = Pick<ManagedAdmin, 'version' | 'role' | 'enabled' | 'dojoIds'>
