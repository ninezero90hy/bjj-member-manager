import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'
import { checkMarkdownLinks, readMarkdownLinks } from './check-markdown-links.ts'

const SCRIPT_PATH = fileURLToPath(new URL('./check-markdown-links.ts', import.meta.url))

function git(projectRoot: string, arguments_: string[]) {
  const result = spawnSync('git', arguments_, { cwd: projectRoot, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(result.stderr)
  return result.stdout.trim()
}

/** 실제 임시 Git과 Markdown으로 변경 선택·파일/앵커 실패·저장소 보존을 검증한다. */
async function withDocuments(verify: (projectRoot: string, baseSha: string) => Promise<void>) {
  const projectRoot = await mkdtemp(join(tmpdir(), 'bjj-doc-links-'))
  try {
    git(projectRoot, ['init', '--quiet'])
    git(projectRoot, ['config', 'user.name', 'Docs fixture'])
    git(projectRoot, ['config', 'user.email', 'docs@example.test'])
    git(projectRoot, ['config', 'commit.gpgsign', 'false'])
    await mkdir(join(projectRoot, 'docs'))
    await writeFile(join(projectRoot, '.gitignore'), 'ignored.md\n')
    await writeFile(join(projectRoot, 'README.md'), '[기준](docs/target.md#한국어-제목)\n')
    await writeFile(join(projectRoot, 'docs/target.md'), '# 한국어 제목\n')
    git(projectRoot, ['add', '.'])
    git(projectRoot, ['commit', '--quiet', '-m', 'baseline'])
    await verify(projectRoot, git(projectRoot, ['rev-parse', 'HEAD']))
  } finally {
    await rm(projectRoot, { recursive: true, force: true })
  }
}

it('한국어·인라인 서식·중복 제목과 참조/이미지 링크를 읽고 코드 예제는 제외한다', async () => {
  const document = await readMarkdownLinks(
    [
      '# **한국어 제목** `D1`',
      '# 반복 제목',
      '# 반복 제목',
      '# 반복 제목-1',
      '# 반복 제목',
      '[직접](target.md#한국어-제목-d1)',
      '[참조][target]',
      '![이미지](image.png)',
      '[target]: target.md#반복-제목-1',
      '```md',
      '[예제](missing.md)',
      '```',
      '`[인라인 예제](missing.md)`',
    ].join('\n\n'),
  )
  expect([...document.headings]).toEqual([
    '한국어-제목-d1',
    '반복-제목',
    '반복-제목-1',
    '반복-제목-1-1',
    '반복-제목-2',
  ])
  expect(document.links.map((link) => link.destination)).toEqual([
    'target.md#한국어-제목-d1',
    'target.md#반복-제목-1',
    'image.png',
  ])
})

it('없는 파일과 제목의 실제 CLI 실패·수정 후 성공을 확인한다', async () => {
  await withDocuments(async (projectRoot, baseSha) => {
    await writeFile(
      join(projectRoot, 'new doc.md'),
      '[없는 파일](missing.md)\n[없는 제목](docs/target.md#missing)\n',
    )
    const before = git(projectRoot, ['status', '--porcelain=v1'])
    const failed = spawnSync(process.execPath, [SCRIPT_PATH, '--base', baseSha], {
      cwd: projectRoot,
      encoding: 'utf8',
    })
    expect(failed.status).toBe(1)
    expect(failed.stderr).toContain('new doc.md:1 missing.md')
    expect(failed.stderr).toContain('new doc.md:2 docs/target.md#missing')
    expect(git(projectRoot, ['status', '--porcelain=v1'])).toBe(before)
    await writeFile(join(projectRoot, 'new doc.md'), '[정상](docs/target.md#한국어-제목)\n')
    const passed = spawnSync(process.execPath, [SCRIPT_PATH, '--base', baseSha], {
      cwd: projectRoot,
      encoding: 'utf8',
    })
    expect(passed.status).toBe(0)
    expect(passed.stdout).toContain('검사 통과')
  })
})

it('변경하지 않은 README도 대상 제목 변경으로 끊어진 링크를 검출한다', async () => {
  await withDocuments(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, 'docs/target.md'), '# 바뀐 제목\n')
    expect(await checkMarkdownLinks(projectRoot, baseSha)).toEqual([
      {
        filePath: 'README.md',
        line: 1,
        destination: 'docs/target.md#한국어-제목',
        message: 'Markdown 제목 앵커가 없습니다.',
      },
    ])
  })
})

it('대상 파일 이름 변경·삭제로 끊어진 기존 링크를 검출한다', async () => {
  await withDocuments(async (projectRoot, baseSha) => {
    git(projectRoot, ['mv', 'docs/target.md', 'docs/renamed.md'])
    expect(
      (await checkMarkdownLinks(projectRoot, baseSha)).map((violation) => violation.filePath),
    ).toEqual(['README.md'])
    await rm(join(projectRoot, 'docs/renamed.md'))
    expect(
      (await checkMarkdownLinks(projectRoot, baseSha)).map((violation) => violation.filePath),
    ).toEqual(['README.md'])
  })
})

it('커밋·staged·unstaged·새 문서를 포함하고 ignored·무관한 기존 오류는 제외한다', async () => {
  await withDocuments(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, 'legacy.md'), '[기존 오류](old-missing.md)\n')
    git(projectRoot, ['add', 'legacy.md'])
    git(projectRoot, ['commit', '--quiet', '-m', 'legacy fixture'])
    const reviewBase = git(projectRoot, ['rev-parse', 'HEAD'])
    await writeFile(join(projectRoot, 'committed.md'), '[오류](missing.md)\n')
    git(projectRoot, ['add', 'committed.md'])
    git(projectRoot, ['commit', '--quiet', '-m', 'current implementation'])
    await writeFile(join(projectRoot, 'staged.md'), '[오류](missing.md)\n')
    git(projectRoot, ['add', 'staged.md'])
    await writeFile(join(projectRoot, 'README.md'), '[오류](missing.md)\n')
    await writeFile(join(projectRoot, 'untracked.md'), '[오류](missing.md)\n')
    await writeFile(join(projectRoot, 'ignored.md'), '[제외](ignored-missing.md)\n')
    const before = git(projectRoot, ['status', '--porcelain=v1'])
    expect(
      (await checkMarkdownLinks(projectRoot, reviewBase))
        .map((violation) => violation.filePath)
        .sort(),
    ).toEqual(['README.md', 'committed.md', 'staged.md', 'untracked.md'])
    expect(git(projectRoot, ['status', '--porcelain=v1'])).toBe(before)
    expect(await checkMarkdownLinks(projectRoot, baseSha)).toHaveLength(5)
  })
})

it('공백/괄호 파일명·인코딩 제목·저장소 루트 상대 경로·query를 처리한다', async () => {
  await withDocuments(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, 'docs/with spaces (1).md'), '# 이름\n')
    await writeFile(
      join(projectRoot, 'new.md'),
      '[공백](<docs/with spaces (1).md#이름>)\n[루트](/docs/target.md?raw=true#%ED%95%9C%EA%B5%AD%EC%96%B4-%EC%A0%9C%EB%AA%A9)\n',
    )
    expect(await checkMarkdownLinks(projectRoot, baseSha)).toEqual([])
  })
})

it('외부 URL·코드 예제는 실행/조회하지 않고 잘못된 로컬 인코딩·범위 밖 경로는 거절한다', async () => {
  await withDocuments(async (projectRoot, baseSha) => {
    await writeFile(
      join(projectRoot, 'new.md'),
      '[외부](https://example.invalid/none#absent)\n[메일](mailto:docs@example.test)\n[외부 상대](//example.invalid/none)\n[오류](docs/%qq.md)\n[범위 밖](../outside.md)\n```md\n[코드](missing.md)\n```\n',
    )
    const violations = await checkMarkdownLinks(projectRoot, baseSha)
    expect(violations.map((violation) => violation.line)).toEqual([4, 5])
    expect(violations[0].message).toContain('인코딩')
    expect(violations[1].message).toContain('저장소 밖')
  })
})

it('잘못된 기준은 오류 종료하고 초기 push는 커밋된 문서도 검사한다', async () => {
  await withDocuments(async (projectRoot) => {
    await expect(checkMarkdownLinks(projectRoot, 'missing-ref')).rejects.toThrow()
    const failed = spawnSync(process.execPath, [SCRIPT_PATH, '--base', 'missing-ref'], {
      cwd: projectRoot,
      encoding: 'utf8',
    })
    expect(failed.status).toBe(1)
    expect(failed.stdout).not.toContain('검사 통과')
    expect(await checkMarkdownLinks(projectRoot, '0'.repeat(40))).toEqual([])
    await writeFile(join(projectRoot, 'README.md'), '[잘못된 제목](docs/target.md#missing)\n')
    git(projectRoot, ['add', 'README.md'])
    git(projectRoot, ['commit', '--quiet', '-m', 'broken initial fixture'])
    expect(await checkMarkdownLinks(projectRoot, '0'.repeat(40))).toHaveLength(1)
  })
})

it('CI 기준 환경값으로 깨끗한 커밋의 변경을 검사하고 잘못된 기준을 통과시키지 않는다', async () => {
  await withDocuments(async (projectRoot, baseSha) => {
    await writeFile(join(projectRoot, 'README.md'), '[오류](missing.md)\n')
    git(projectRoot, ['add', 'README.md'])
    git(projectRoot, ['commit', '--quiet', '-m', 'CI committed fixture'])
    const before = git(projectRoot, ['status', '--porcelain=v1'])
    const result = spawnSync(process.execPath, [SCRIPT_PATH], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: { ...process.env, BJJ_DOCS_BASE: baseSha },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('README.md:1 missing.md')
    expect(git(projectRoot, ['status', '--porcelain=v1'])).toBe(before)
    const invalid = spawnSync(process.execPath, [SCRIPT_PATH], {
      cwd: projectRoot,
      encoding: 'utf8',
      env: { ...process.env, BJJ_DOCS_BASE: 'missing-ref' },
    })
    expect(invalid.status).toBe(1)
    expect(invalid.stdout).not.toContain('검사 통과')
  })
})

it('같은 참조 정의는 첫 대상을 따르고 앵커 뒤의 추가 #를 잘못 통과시키지 않는다', async () => {
  const document = await readMarkdownLinks('[참조][same]\n\n[same]: first.md\n[same]: second.md\n')
  expect(document.links.map((link) => link.destination)).toEqual(['first.md'])
  await withDocuments(async (projectRoot, baseSha) => {
    await writeFile(
      join(projectRoot, 'new.md'),
      '[잘못된 앵커](docs/target.md#한국어-제목#extra)\n',
    )
    expect(await checkMarkdownLinks(projectRoot, baseSha)).toHaveLength(1)
  })
})
