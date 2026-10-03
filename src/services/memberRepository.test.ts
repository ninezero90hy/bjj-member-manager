import { afterEach, describe, expect, it, vi } from 'vitest'
import { branches, findBranch, validateBranches } from '../config/branches'
import { memberRepository } from './memberRepository'

describe('branch configuration', () => {
  it('supports additional branches and resolves English URL names', () => {
    expect(() =>
      validateBranches([...branches, { id: 'branch-yongin', slug: 'yongin', name: '용인점' }]),
    ).not.toThrow()
    expect(findBranch('gwangju')?.id).toBe('rouge-gwangju')
    expect(findBranch('unknown')).toBeUndefined()
  })

  it('rejects empty, duplicate or invalid configuration', () => {
    expect(() => validateBranches([])).toThrow()
    expect(() => validateBranches([...branches, branches[0]])).toThrow()
    expect(() =>
      validateBranches([...branches, { id: 'new', slug: branches[0].slug, name: '신규점' }]),
    ).toThrow()
    for (const slug of ['광주', 'Suwon', 'a/b', '-a', '']) {
      expect(() => validateBranches([{ id: 'new', slug, name: '신규점' }])).toThrow()
    }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('read-only preview API client', () => {
  it('requests the selected branch from the server', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(Response.json({ branchId: 'rouge-suwon', members: [], products: [] }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await memberRepository.list('rouge-suwon')).toEqual([])
    expect(fetchMock).toHaveBeenCalledWith('/api/preview/branches/rouge-suwon', {
      cache: 'no-store',
    })
  })

  it('sends only last four digits to the scoped kiosk endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json([]))
    vi.stubGlobal('fetch', fetchMock)
    expect(await memberRepository.lookupForKiosk('rouge-gwangju', '0007')).toEqual([])
    expect(fetchMock).toHaveBeenCalledWith('/api/preview/branches/rouge-gwangju/kiosk', {
      cache: 'no-store',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"lastFour":"0007"}',
    })
    await expect(memberRepository.lookupForKiosk('rouge-gwangju', '7')).rejects.toThrow()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reports failures without silently falling back to bundled fixtures', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(Response.json({ error: 'failed' }, { status: 503 })),
    )
    await expect(memberRepository.list('rouge-suwon')).rejects.toThrow()
  })
})
