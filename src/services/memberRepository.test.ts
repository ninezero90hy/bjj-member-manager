import { describe, expect, it } from 'vitest'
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

describe('branch-scoped member repository', () => {
  it('lists independent records and rejects a member from another branch', async () => {
    const suwon = await memberRepository.list('rouge-suwon')
    const gwangju = await memberRepository.list('rouge-gwangju')
    expect(suwon).toHaveLength(6)
    expect(gwangju).toHaveLength(1)
    expect(gwangju.every((member) => member.branchId === 'rouge-gwangju')).toBe(true)
    expect(await memberRepository.findById('rouge-gwangju', suwon[0].id)).toBeUndefined()
    expect(await memberRepository.findById('rouge-suwon', gwangju[0].id)).toBeUndefined()
    suwon[0].name = '변경된 사본'
    expect((await memberRepository.list('rouge-suwon'))[0].name).toBe('김도윤')
  })

  it('limits matching phone suffixes to the requested branch', async () => {
    const suwon = await memberRepository.lookupForKiosk('rouge-suwon', '5678')
    const gwangju = await memberRepository.lookupForKiosk('rouge-gwangju', '5678')
    expect(suwon.map((member) => member.displayName)).toEqual(['이*연'])
    expect(gwangju.map((member) => member.displayName)).toEqual(['윤*람'])
    expect(await memberRepository.lookupForKiosk('10thplanet-seongnam', '5678')).toEqual([])
    expect(await memberRepository.lookupForKiosk('rouge-gwangju', '1234')).toEqual([])
    expect(suwon[0]).not.toHaveProperty('phone')
  })

  it('starts a newly configured branch empty and rejects unregistered branches', async () => {
    // Simulate adding a config entry without adding demo data.
    const configured = branches as { id: string; slug: string; name: string }[]
    configured.push({ id: 'branch-yongin', slug: 'yongin', name: '용인점' })
    try {
      expect(await memberRepository.list('branch-yongin')).toEqual([])
      expect(await memberRepository.lookupForKiosk('branch-yongin', '5678')).toEqual([])
    } finally {
      configured.pop()
    }
    await expect(memberRepository.list('unknown')).rejects.toThrow()
    await expect(memberRepository.findById('unknown', 'demo-01')).rejects.toThrow()
    await expect(memberRepository.lookupForKiosk('unknown', '5678')).rejects.toThrow()
  })
})
