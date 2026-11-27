import { afterEach, expect, it, vi } from 'vitest'
import { adminAuth } from './adminAuth'
import { adminSession } from './adminSession'
import { requestApi } from './apiRequest'

const session = {
  admin: {
    id: 'synthetic',
    name: '가상 관리자',
    email: 'admin@example.test',
    role: 'branch_admin' as const,
    version: 1,
  },
  dojos: [{ id: 'synthetic', slug: 'suwon', name: '가상 지점' }],
  csrfToken: 'synthetic',
  expiresAt: '2099-01-01T00:00:00.000Z',
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('현재 저장은 성공하고 이동 전 범위의 지연 저장 성공은 소비하지 않는다', async () => {
  vi.spyOn(adminAuth, 'configuration').mockResolvedValue({
    enabled: true,
    configured: true,
    previewEnabled: false,
  })
  let releaseVerification: (value: typeof session) => void = () => undefined
  const verification = new Promise<typeof session>((resolve) => {
    releaseVerification = resolve
  })
  const check = vi
    .spyOn(adminAuth, 'session')
    .mockResolvedValueOnce(session)
    .mockReturnValueOnce(verification)
  await adminSession.refreshSession()
  let releaseWrite: (response: Response) => void = () => undefined
  const lateWrite = new Promise<Response>((resolve) => {
    releaseWrite = resolve
  })
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ id: 'current' }, { status: 201 }))
    .mockReturnValueOnce(lateWrite)
  vi.stubGlobal('fetch', fetch)
  const path = '/api/admin/dojos/synthetic/members'
  expect((await requestApi(path, { method: 'POST' })).response.status).toBe(201)
  const completed = vi.fn()
  const previousScope = adminSession.getScopeSignal()
  const stale = requestApi(path, { method: 'POST' }).then(completed)
  const rejected = expect(stale).rejects.toMatchObject({ name: 'AbortError' })
  const navigation = adminSession.verifyNavigation(new AbortController().signal)
  try {
    await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(2))
    expect(previousScope.aborted).toBe(true)
    releaseWrite(Response.json({ id: 'old' }, { status: 201 }))
    await rejected
    expect(completed).not.toHaveBeenCalled()
    expect(fetch).toHaveBeenCalledTimes(2)
    releaseVerification(session)
    const approved = await navigation
    adminSession.commitNavigation(approved.epoch)
    expect(adminSession.getSnapshot().mode).toBe('authenticated')
  } finally {
    releaseWrite(Response.json({ id: 'old' }, { status: 201 }))
    releaseVerification(session)
  }
})
