import type { Branch } from '../config/branches.ts'

export type AdminRole = 'super_admin' | 'branch_admin'

export type AdminSession = {
  admin: { id: string; name: string; email: string; role: AdminRole; version: number }
  dojos: Branch[]
  csrfToken: string
  expiresAt: string
}

export type AdminAuthConfiguration = {
  enabled: boolean
  configured: boolean
  previewEnabled: boolean
  clientId?: string
}

export type AdminLoginChallenge = { nonce: string; clientId: string }
