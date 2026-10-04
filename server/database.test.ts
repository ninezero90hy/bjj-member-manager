import { afterEach, describe, expect, it, vi } from 'vitest'
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { configuredDatabaseLoader, createDatabaseCache, loadTestDatabase } from './database.ts'
import { previewResponse } from './api.ts'
import type { BranchPreviewData, Member, MembershipProduct } from '../src/domain/types.ts'
import type { Branch } from '../src/config/branches.ts'
import type { KioskMember } from '../src/services/memberRepository.ts'

// 수정 전 fixture의 구조를 표현한다. 검증 실패 사례는 값을 의도적으로 훼손한다.
type ManifestFixture = {
  schemaVersion: number
  dataMode: string
  seedDate: string
  branches: Array<Branch & { path: string }>
}
type BranchFixture = {
  schemaVersion: number
  branchId: string
  members: Member[]
  products: MembershipProduct[]
}

const fixture = resolve('tests/fixtures/database')
const temporary: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})
async function changeFile<Fixture>(path: string, mutate: (fixture: Fixture) => void) {
  const directory = await mkdtemp(join(tmpdir(), 'bjj-test-'))
  temporary.push(directory)
  await cp(fixture, directory, { recursive: true })
  const file = join(directory, path)
  const data = JSON.parse(await readFile(file, 'utf8')) as Fixture
  mutate(data)
  await writeFile(file, JSON.stringify(data))
  return directory
}
const cache = () => createDatabaseCache(() => loadTestDatabase(fixture))
const lookup = (branchId: string, lastFour: string) =>
  new Request(`http://localhost/api/preview/branches/${branchId}/kiosk`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lastFour }),
  })

describe('validated fictional snapshot', () => {
  it('loads independent branch members and products without changing contract dates', async () => {
    const snapshot = await loadTestDatabase(fixture)
    const suwon = snapshot.branches.find((branch) => branch.branchId === 'rouge-suwon')!
    expect(suwon.members).toHaveLength(6)
    expect(suwon.products).toHaveLength(3)
    expect(
      snapshot.branches.find((branch) => branch.branchId === 'rouge-gwangju')?.members,
    ).toHaveLength(1)
    const json = JSON.parse(await readFile(join(fixture, 'branches/rouge-suwon.json'), 'utf8'))
    expect(suwon.members[0].membership).toEqual(json.members[0].membership)
  })

  it.each([
    {
      name: 'production marker',
      mutate: (manifest: ManifestFixture) => {
        manifest.dataMode = 'production'
      },
    },
    {
      name: 'unsupported schema version',
      mutate: (manifest: ManifestFixture) => {
        manifest.schemaVersion = 2
      },
    },
    {
      name: 'unsafe branch path',
      mutate: (manifest: ManifestFixture) => {
        manifest.branches[0].path = '../secrets.json'
      },
    },
    {
      name: 'missing configured branch',
      mutate: (manifest: ManifestFixture) => {
        manifest.branches.pop()
      },
    },
  ])('rejects $name before publishing any cache', async ({ mutate }) => {
    const directory = await changeFile('manifest.json', mutate)
    await expect(loadTestDatabase(directory)).rejects.toThrow()
  })

  it.each([
    {
      name: 'cross-branch member',
      mutate: (branch: BranchFixture) => {
        branch.members[0].branchId = 'rouge-gwangju'
      },
    },
    {
      name: 'duplicate member ID',
      mutate: (branch: BranchFixture) => {
        branch.members[1].id = branch.members[0].id
      },
    },
    {
      name: 'invalid contract date',
      mutate: (branch: BranchFixture) => {
        branch.members[0].membership!.endDate = '2026-02-30'
      },
    },
    {
      name: 'zero product duration',
      mutate: (branch: BranchFixture) => {
        branch.products[0].durationDays = 0
      },
    },
  ])('rejects $name before publishing any cache', async ({ mutate }) => {
    const directory = await changeFile('branches/rouge-suwon.json', mutate)
    await expect(loadTestDatabase(directory)).rejects.toThrow()
  })

  it('accepts empty branch arrays without manufacturing members or products', async () => {
    const directory = await changeFile<BranchFixture>('branches/rouge-gwangju.json', (data) => {
      data.members = []
      data.products = []
    })
    const snapshot = await loadTestDatabase(directory)
    expect(snapshot.branches.find((branch) => branch.branchId === 'rouge-gwangju')).toEqual({
      branchId: 'rouge-gwangju',
      members: [],
      products: [],
    })
  })

  it('allows local fixture settings only in test mode', () => {
    vi.stubEnv('DATABASE_TEST_PATH', fixture)
    vi.stubEnv('NODE_ENV', 'development')
    expect(() => configuredDatabaseLoader()).toThrow()
  })
})

describe('startup cache', () => {
  it('loads once across concurrent and repeated reads and protects cached data from mutation', async () => {
    const loader = vi.fn(() => loadTestDatabase(fixture))
    const database = createDatabaseCache(loader)
    await Promise.all([
      database.ready(),
      ...Array.from({ length: 10 }, () => database.branch('rouge-suwon')),
    ])
    const first = await database.branch('rouge-suwon')
    first!.members[0].name = 'mutated'
    const second = await database.branch('rouge-suwon')
    expect(second!.members[0].name).toBe('김도윤')
    expect(second!.metadata.loadedAt).toBe(first!.metadata.loadedAt)
    expect(await database.branch('unknown')).toBeUndefined()
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('does not fall back or repeatedly contact GitHub after an initial load failure', async () => {
    const loader = vi.fn().mockRejectedValue(new Error('private repository unavailable'))
    const database = createDatabaseCache(loader)
    await expect(database.ready()).rejects.toThrow()
    const response = await previewResponse(
      database,
      new Request('http://localhost/api/preview/branches/rouge-suwon'),
    )
    expect(response.status).toBe(503)
    expect(loader).toHaveBeenCalledTimes(1)
    expect(await response.text()).not.toContain('private repository')
  })
})

describe('branch-scoped preview API', () => {
  it('returns branch data and rejects unconfigured branches', async () => {
    const database = cache()
    const response = await previewResponse(
      database,
      new Request('http://localhost/api/preview/branches/rouge-gwangju'),
    )
    const data = (await response.json()) as BranchPreviewData
    expect(data.members.map((member: { id: string }) => member.id)).toEqual(['gwangju-demo-01'])
    expect(data.products).toHaveLength(3)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(
      (
        await previewResponse(
          database,
          new Request('http://localhost/api/preview/branches/unknown'),
        )
      ).status,
    ).toBe(404)
  })

  it('masks kiosk results on the server and excludes other branches, phones and notes', async () => {
    const database = cache()
    const suwon = (await (
      await previewResponse(database, lookup('rouge-suwon', '5678'))
    ).json()) as KioskMember[]
    const gwangju = (await (
      await previewResponse(database, lookup('rouge-gwangju', '5678'))
    ).json()) as KioskMember[]
    expect(suwon.map((member: { displayName: string }) => member.displayName)).toEqual(['이*연'])
    expect(gwangju.map((member: { displayName: string }) => member.displayName)).toEqual(['윤*람'])
    expect(suwon[0]).not.toHaveProperty('phone')
    expect(suwon[0]).not.toHaveProperty('note')
    expect(await (await previewResponse(database, lookup('rouge-gwangju', '1234'))).json()).toEqual(
      [],
    )
    expect((await previewResponse(database, lookup('rouge-gwangju', '7'))).status).toBe(400)
  })

  it('exposes no write or refresh routes', async () => {
    const database = cache()
    expect(
      (
        await previewResponse(
          database,
          new Request('http://localhost/api/preview/branches/rouge-suwon', { method: 'PUT' }),
        )
      ).status,
    ).toBe(405)
    expect(
      (
        await previewResponse(
          database,
          new Request('http://localhost/api/refresh', { method: 'POST' }),
        )
      ).status,
    ).toBe(404)
  })
})
