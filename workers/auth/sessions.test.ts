import type { D1Database, D1PreparedStatement } from '@cloudflare/workers-types'
import { describe, expect, it, vi } from 'vitest'
import { credentialHash, randomCredential } from './http.ts'
import { createAdminSessionStore } from './sessions.ts'

const NOW = '2026-10-05T00:00:00.000Z'
const EXPIRES_AT = '2026-10-05T08:00:00.000Z'
const ACCOUNT = {
  id: 'test-admin',
  googleSub: 'test-subject',
  email: 'admin@example.invalid',
  name: '테스트 관리자',
  role: 'branch_admin',
  disabledAt: null,
  version: 1,
}

/** 조회용 D1 응답만 제공하며 세션 확인 중 쓰기나 replica 기본 조회는 즉시 실패시킨다. */
function readOnlyDatabase(rows: Record<string, unknown>[]) {
  const statement: D1PreparedStatement = {
    bind: vi.fn(() => statement),
    async all() {
      throw new Error('검증 결과가 설정되지 않았습니다.')
    },
    async first() {
      throw new Error('세션 권한은 전체 행 조회로 확인합니다.')
    },
    async raw() {
      throw new Error('raw 조회를 허용하지 않습니다.')
    },
    async run() {
      throw new Error('세션 조회 중 쓰기를 허용하지 않습니다.')
    },
  }
  const all = vi.spyOn(statement, 'all')
  const queryResult = (results: Record<string, unknown>[]) => ({
    success: true as const,
    results,
    meta: {
      rows_read: results.length,
      rows_written: 0,
      duration: 0,
      size_after: 0,
      last_row_id: 0,
      changed_db: false,
      changes: 0,
    },
  })
  all.mockResolvedValue(queryResult(rows))
  const primary = {
    prepare: vi.fn(() => statement),
    async batch() {
      throw new Error('조회 중 batch 쓰기를 허용하지 않습니다.')
    },
    getBookmark: () => null,
  }
  const database = {
    prepare: vi.fn<D1Database['prepare']>(() => {
      throw new Error('현재 권한은 primary 세션에서 읽어야 합니다.')
    }),
    async batch() {
      throw new Error('조회 중 batch 쓰기를 허용하지 않습니다.')
    },
    async exec() {
      throw new Error('exec 쓰기를 허용하지 않습니다.')
    },
    async dump() {
      throw new Error('DB 내보내기를 허용하지 않습니다.')
    },
    withSession: vi.fn<D1Database['withSession']>(() => primary),
  } satisfies D1Database
  return { database, primary, statement, all, queryResult }
}

describe('관리자 세션 조회', () => {
  it.each(['', 'short', 'a'.repeat(44), '!'.repeat(43)])(
    '비정상 자격 증명 %j는 D1에 조회하거나 폐기하지 않는다',
    async (credential) => {
      const { database } = readOnlyDatabase([])
      const sessions = createAdminSessionStore(database)
      expect(await sessions.read(credential, NOW)).toBeUndefined()
      await sessions.revoke(credential, NOW)
      expect(database.prepare).not.toHaveBeenCalled()
      expect(database.withSession).not.toHaveBeenCalled()
    },
  )

  it('현재 권한을 primary에서 읽고 허용 지점만 반환한다', async () => {
    const { database, statement } = readOnlyDatabase([
      { ...ACCOUNT, expiresAt: EXPIRES_AT, dojoId: 'suwon', dojoSlug: 'suwon', dojoName: '수원' },
      {
        ...ACCOUNT,
        expiresAt: EXPIRES_AT,
        dojoId: 'gwangju',
        dojoSlug: 'gwangju',
        dojoName: '광주',
      },
    ])
    const credential = randomCredential()
    expect(await createAdminSessionStore(database).read(credential, NOW)).toEqual({
      admin: ACCOUNT,
      dojos: [
        { id: 'suwon', slug: 'suwon', name: '수원' },
        { id: 'gwangju', slug: 'gwangju', name: '광주' },
      ],
      expiresAt: EXPIRES_AT,
    })
    expect(database.withSession).toHaveBeenCalledWith('first-primary')
    expect(statement.bind).toHaveBeenCalledWith(await credentialHash(credential), NOW)
  })

  it('권한 없는 관리자의 세션은 유지하되 지점 목록은 빈 값으로 반환한다', async () => {
    const { database } = readOnlyDatabase([
      { ...ACCOUNT, expiresAt: EXPIRES_AT, dojoId: null, dojoSlug: null, dojoName: null },
    ])
    const session = await createAdminSessionStore(database).read(randomCredential(), NOW)
    expect(session?.dojos).toEqual([])
    expect(session?.admin).toEqual(ACCOUNT)
  })

  it('매번 새로 조회하므로 폐기·비활성화 이후에는 이전 결과를 재사용하지 않는다', async () => {
    const { database, all, queryResult } = readOnlyDatabase([
      { ...ACCOUNT, expiresAt: EXPIRES_AT, dojoId: null, dojoSlug: null, dojoName: null },
    ])
    const sessions = createAdminSessionStore(database)
    const credential = randomCredential()
    expect(await sessions.read(credential, NOW)).toBeDefined()
    all.mockResolvedValue(queryResult([]))
    expect(await sessions.read(credential, NOW)).toBeUndefined()
    expect(database.withSession).toHaveBeenCalledTimes(2)
  })

  it('D1 장애를 로그아웃 또는 빈 권한 상태로 숨기지 않는다', async () => {
    const { database, all } = readOnlyDatabase([])
    all.mockRejectedValue(new Error('D1 unavailable'))
    await expect(createAdminSessionStore(database).read(randomCredential(), NOW)).rejects.toThrow(
      'D1 unavailable',
    )
  })
})
