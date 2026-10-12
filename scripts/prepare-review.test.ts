import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { prepareReview, readReviewArguments } from './prepare-review.ts'

const REVIEW_SCRIPT = fileURLToPath(new URL('./prepare-review.ts', import.meta.url))

function runGit(projectRoot: string, arguments_: string[]) {
  const result = spawnSync('git', arguments_, { cwd: projectRoot, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

/** 실제 임시 Git의 변경 상태로 리뷰 대상 누락과 저장소 보존을 검사한다. */
async function withReviewRepository(
  verify: (projectRoot: string, baseSha: string) => Promise<void>,
) {
  const projectRoot = await mkdtemp(join(tmpdir(), 'bjj-review-'))
  try {
    runGit(projectRoot, ['init', '--quiet'])
    runGit(projectRoot, ['config', 'user.name', 'Review fixture'])
    runGit(projectRoot, ['config', 'user.email', 'review@example.test'])
    runGit(projectRoot, ['config', 'commit.gpgsign', 'false'])
    await writeFile(join(projectRoot, '.gitignore'), '.env\n')
    await writeFile(join(projectRoot, 'tracked.txt'), 'baseline\n')
    await writeFile(
      join(projectRoot, 'spec.md'),
      '요청: 변경 누락 없이 리뷰하고 Git 상태를 보존한다.\n',
    )
    runGit(projectRoot, ['add', '.'])
    runGit(projectRoot, ['commit', '--quiet', '-m', 'baseline'])
    await verify(projectRoot, runGit(projectRoot, ['rev-parse', 'HEAD']))
  } finally {
    await rm(projectRoot, { recursive: true, force: true })
  }
}

describe('리뷰 자료의 필수 입력', () => {
  it.each(
    [
      [],
      ['--base', 'HEAD'],
      ['--base', 'HEAD', '--spec'],
      ['--unknown', 'HEAD', '--spec', 'request.md'],
      ['--base', 'HEAD', '--base', 'HEAD', '--spec', 'request.md'],
    ].map((arguments_) => ({ arguments_ })),
  )('누락·알 수 없는 옵션·중복 옵션을 거절한다: %j', ({ arguments_ }) => {
    expect(() => readReviewArguments(arguments_)).toThrow()
  })
  it('순서와 공백이 있는 요청 경로를 그대로 보존한다', () => {
    expect(readReviewArguments(['--spec', 'request with spaces.md', '--base', 'main'])).toEqual({
      baseRef: 'main',
      specPath: 'request with spaces.md',
    })
  })
})

it('커밋·staged·unstaged·새 파일·삭제를 모두 담고 ignored 파일과 Git 상태는 보존한다', async () => {
  await withReviewRepository(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, 'committed.txt'), 'committed change\n')
    runGit(projectRoot, ['add', 'committed.txt'])
    runGit(projectRoot, ['commit', '--quiet', '-m', 'changed'])
    await writeFile(join(projectRoot, 'staged-only.txt'), 'staged-only change\n')
    runGit(projectRoot, ['add', 'staged-only.txt'])
    await writeFile(join(projectRoot, 'tracked.txt'), 'staged change\n')
    runGit(projectRoot, ['add', 'tracked.txt'])
    await writeFile(join(projectRoot, 'tracked.txt'), 'final unstaged change\n')
    await writeFile(join(projectRoot, 'new file.txt'), 'new source content\n')
    await writeFile(join(projectRoot, '.env'), 'ignored-private-fixture\n')
    runGit(projectRoot, ['rm', 'spec.md'])
    await writeFile(
      join(projectRoot, 'request.md'),
      '요청: 변경 누락 없이 리뷰하고 Git 상태를 보존한다.\n',
    )
    const before = runGit(projectRoot, ['status', '--porcelain=v1'])
    const report = await prepareReview(projectRoot, baseSha, 'request.md')
    expect(report).toContain(`기준 SHA: ${baseSha}`)
    expect(report).toContain(`HEAD SHA: ${runGit(projectRoot, ['rev-parse', 'HEAD'])}`)
    expect(report).toContain('요청: 변경 누락 없이 리뷰')
    expect(report).toContain('+committed change')
    expect(report).toContain('+staged-only change')
    expect(report).toContain('+final unstaged change')
    expect(report).toContain('+new source content')
    expect(report).toContain('deleted file mode')
    expect(report).not.toContain('ignored-private-fixture')
    expect(runGit(projectRoot, ['status', '--porcelain=v1'])).toBe(before)
    expect(await readFile(join(projectRoot, 'tracked.txt'), 'utf8')).toBe('final unstaged change\n')
  })
})

it('없는 기준·빈 요구사항·빈 diff를 성공 자료로 출력하지 않는다', async () => {
  await withReviewRepository(async (projectRoot, baseSha) => {
    await expect(prepareReview(projectRoot, 'missing-ref', 'spec.md')).rejects.toThrow()
    await expect(prepareReview(projectRoot, baseSha, 'spec.md')).rejects.toThrow('변경이 없습니다')
    await writeFile(join(projectRoot, 'empty.md'), '   \n')
    await expect(prepareReview(projectRoot, baseSha, 'empty.md')).rejects.toThrow('비어 있습니다')
    const result = spawnSync(
      process.execPath,
      [REVIEW_SCRIPT, '--base', 'missing-ref', '--spec', 'spec.md'],
      {
        cwd: projectRoot,
        encoding: 'utf8',
      },
    )
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
  })
})

it('실제 CLI가 공백·대시 파일명과 바이너리 patch를 담되 리뷰/검사 성공을 주장하지 않는다', async () => {
  await withReviewRepository(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, '--new file.ts'), 'const reviewFixture = 1\n')
    await writeFile(join(projectRoot, 'fixture.png'), Buffer.from([0, 1, 2, 0]))
    const result = spawnSync(
      process.execPath,
      [REVIEW_SCRIPT, '--base', baseSha, '--spec', 'spec.md'],
      {
        cwd: projectRoot,
        encoding: 'utf8',
      },
    )
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('+const reviewFixture = 1')
    expect(result.stdout).toContain('GIT binary patch')
    expect(result.stdout).toContain('검사나 리뷰를 실행하지 않는다')
  })
})

it('다른 브랜치에만 추가된 변경을 현재 구현의 삭제로 오인하지 않도록 공통 조상을 고정한다', async () => {
  await withReviewRepository(async (projectRoot, baseSha) => {
    runGit(projectRoot, ['checkout', '--quiet', '-b', 'review-base'])
    await writeFile(join(projectRoot, 'other-branch.txt'), 'unrelated base change\n')
    runGit(projectRoot, ['add', 'other-branch.txt'])
    runGit(projectRoot, ['commit', '--quiet', '-m', 'other branch'])
    const requestedBaseSha = runGit(projectRoot, ['rev-parse', 'HEAD'])
    runGit(projectRoot, ['checkout', '--quiet', '--detach', baseSha])
    await writeFile(join(projectRoot, 'tracked.txt'), 'current implementation\n')
    const report = await prepareReview(projectRoot, 'review-base', 'spec.md')
    expect(report).toContain(`요청 기준 SHA: ${requestedBaseSha}`)
    expect(report).toContain(`기준 SHA: ${baseSha}`)
    expect(report).toContain('+current implementation')
    expect(report).not.toContain('other-branch.txt')
  })
})

it('stage한 뒤 작업 파일만 원복해도 실제 커밋 대상을 빠뜨리지 않는다', async () => {
  await withReviewRepository(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, 'tracked.txt'), 'pending staged content\n')
    runGit(projectRoot, ['add', 'tracked.txt'])
    await writeFile(join(projectRoot, 'tracked.txt'), 'baseline\n')
    const before = runGit(projectRoot, ['status', '--porcelain=v1'])
    const report = await prepareReview(projectRoot, baseSha, 'spec.md')
    expect(report).toContain('## 다음 커밋의 staged 변경')
    expect(report).toContain('+pending staged content')
    expect(runGit(projectRoot, ['status', '--porcelain=v1'])).toBe(before)
    expect(runGit(projectRoot, ['diff', '--cached'])).toContain('+pending staged content')
  })
})

it('같은 자료의 해시는 재현되고 요구사항·바이너리·stage·HEAD 변경은 구분한다', async () => {
  await withReviewRepository(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, 'fixture.png'), Buffer.from([0, 1, 2, 0]))
    const snapshot = async () => {
      const report = await prepareReview(projectRoot, baseSha, 'spec.md')
      const match = report.match(/리뷰 스냅샷 SHA-256: ([a-f0-9]{64})/)
      if (!match) throw new Error('스냅샷 해시 누락')
      return match[1]
    }
    const initial = await snapshot()
    expect(await snapshot()).toBe(initial)
    await writeFile(join(projectRoot, 'fixture.png'), Buffer.from([0, 1, 3, 0]))
    const binaryChanged = await snapshot()
    expect(binaryChanged).not.toBe(initial)
    await writeFile(join(projectRoot, 'spec.md'), '수정된 요청: 바이너리도 검토한다.\n')
    const specChanged = await snapshot()
    expect(specChanged).not.toBe(binaryChanged)
    runGit(projectRoot, ['add', 'fixture.png'])
    const staged = await snapshot()
    expect(staged).not.toBe(specChanged)
    runGit(projectRoot, ['commit', '--quiet', '-m', 'binary change'])
    expect(await snapshot()).not.toBe(staged)
  })
})
