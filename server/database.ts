import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { branches } from '../src/config/branches.ts'
import { addDays } from '../src/domain/membership.ts'
import type { Member, MembershipProduct } from '../src/domain/types.ts'

const run = promisify(execFile)
const gitOptions = {
  timeout: 60_000,
  maxBuffer: 4 * 1024 * 1024,
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' },
}

type BranchData = { branchId: string; members: Member[]; products: MembershipProduct[] }
export type DatabaseSnapshot = {
  metadata: { source: 'github' | 'local-test'; commit: string; loadedAt: string; seedDate: string }
  branches: BranchData[]
}

type JsonObject = Record<string, unknown>
function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('JSON 객체가 필요합니다.')
  return value as JsonObject
}
function string(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error('필수 문자열이 없습니다.')
  return value
}
function integer(value: unknown, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
    throw new Error('유효한 정수가 필요합니다.')
  return value
}
function unique(value: string, ids: Set<string>) {
  if (ids.has(value)) throw new Error('데이터 ID가 중복되었습니다.')
  ids.add(value)
}
function member(value: unknown, branchId: string, ids: Set<string>): Member {
  const data = object(value)
  const id = string(data.id)
  unique(id, ids)
  if (data.branchId !== branchId) throw new Error('회원의 지점 ID가 일치하지 않습니다.')
  const phone = string(data.phone)
  if (!/^\d{10,11}$/.test(phone)) throw new Error('전화번호 형식을 확인해주세요.')
  if (typeof data.note !== 'string') throw new Error('메모 형식을 확인해주세요.')
  const result: Member = {
    id,
    branchId,
    name: string(data.name),
    phone,
    belt: string(data.belt),
    stripes: integer(data.stripes),
    note: data.note,
  }
  if (data.membership !== undefined) {
    const contract = object(data.membership)
    const startDate = addDays(string(contract.startDate), 0)
    const endDate = addDays(string(contract.endDate), 0)
    if (startDate > endDate) throw new Error('계약 시작일이 종료일보다 늦습니다.')
    if (contract.paused !== undefined && typeof contract.paused !== 'boolean')
      throw new Error('휴회 상태 형식을 확인해주세요.')
    result.membership = {
      productName: string(contract.productName),
      startDate,
      endDate,
      ...(contract.paused === undefined ? {} : { paused: contract.paused as boolean }),
    }
  }
  return result
}
function product(value: unknown, ids: Set<string>): MembershipProduct {
  const data = object(value)
  const id = string(data.id)
  unique(id, ids)
  return {
    id,
    name: string(data.name),
    durationDays: integer(data.durationDays, 1),
    price: integer(data.price),
  }
}

async function readSnapshot(
  read: (path: string) => Promise<string>,
  source: 'github' | 'local-test',
  commit: string,
): Promise<DatabaseSnapshot> {
  const manifest = object(JSON.parse(await read('manifest.json')))
  if (manifest.schemaVersion !== 1 || manifest.dataMode !== 'fictional')
    throw new Error('이 미리보기는 버전 1 가상 데이터만 읽을 수 있습니다.')
  const seedDate = addDays(string(manifest.seedDate), 0)
  if (!Array.isArray(manifest.branches)) throw new Error('지점 목록이 없습니다.')
  const branchIds = new Set<string>()
  const memberIds = new Set<string>()
  const branchData: BranchData[] = []
  for (const entry of manifest.branches) {
    const branch = object(entry)
    const id = string(branch.id)
    unique(id, branchIds)
    const path = string(branch.path)
    if (path !== `branches/${id}.json` || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))
      throw new Error('지점 데이터 경로를 확인해주세요.')
    const data = object(JSON.parse(await read(path)))
    if (data.schemaVersion !== 1 || data.branchId !== id)
      throw new Error('지점 파일 정보가 일치하지 않습니다.')
    if (!Array.isArray(data.members) || !Array.isArray(data.products))
      throw new Error('회원·상품 배열이 필요합니다.')
    const productIds = new Set<string>()
    branchData.push({
      branchId: id,
      members: data.members.map((value) => member(value, id, memberIds)),
      products: data.products.map((value) => product(value, productIds)),
    })
  }
  for (const branch of branches) {
    if (!branchIds.has(branch.id)) throw new Error('설정된 지점의 데이터 파일이 없습니다.')
  }
  return {
    metadata: { source, commit, seedDate, loadedAt: new Date().toISOString() },
    branches: branchData,
  }
}

export async function loadGitHubDatabase(
  repository = process.env.DATABASE_REPOSITORY ||
    'git@github.com:ninezero90hy/bjj-member-manager-database.git',
  ref = process.env.DATABASE_REF || 'main',
): Promise<DatabaseSnapshot> {
  if (
    !/^git@github\.com:[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\.git$/.test(repository) ||
    !/^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(ref)
  )
    throw new Error('GitHub SSH 저장소와 브랜치 설정을 확인해주세요.')
  const directory = await mkdtemp(join(tmpdir(), 'bjj-database-'))
  try {
    await run(
      'git',
      ['clone', '--depth', '1', '--single-branch', '--branch', ref, '--', repository, directory],
      gitOptions,
    )
    const { stdout } = await run('git', ['-C', directory, 'rev-parse', 'HEAD'], gitOptions)
    const commit = stdout.trim()
    return await readSnapshot(
      async (path) => {
        const result = await run('git', ['-C', directory, 'show', `${commit}:${path}`], gitOptions)
        return result.stdout
      },
      'github',
      commit,
    )
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

/** Test-only fixtures. Never used as a fallback when GitHub fails. */
export function loadTestDatabase(directory: string): Promise<DatabaseSnapshot> {
  return readSnapshot(
    (path) => readFile(join(directory, path), 'utf8'),
    'local-test',
    'test-fixture',
  )
}

export function configuredDatabaseLoader(): () => Promise<DatabaseSnapshot> {
  if (process.env.DATABASE_TEST_PATH) {
    if (process.env.NODE_ENV !== 'test')
      throw new Error('로컬 fixture는 테스트 모드에서만 사용할 수 있습니다.')
    return () => loadTestDatabase(process.env.DATABASE_TEST_PATH!)
  }
  return () => loadGitHubDatabase()
}

export function createDatabaseCache(loader: () => Promise<DatabaseSnapshot>) {
  let pending: Promise<DatabaseSnapshot> | undefined
  const ready = () => (pending ??= loader().then((snapshot) => structuredClone(snapshot)))
  return {
    ready: async () => {
      await ready()
    },
    async branch(branchId: string) {
      if (!branches.some((branch) => branch.id === branchId)) return undefined
      const snapshot = await ready()
      const data = snapshot.branches.find((branch) => branch.branchId === branchId)
      return data ? structuredClone({ ...data, metadata: snapshot.metadata }) : undefined
    },
  }
}
export type DatabaseCache = ReturnType<typeof createDatabaseCache>
