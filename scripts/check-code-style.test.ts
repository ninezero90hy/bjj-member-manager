import { describe, expect, it } from 'vitest'
import { findStyleViolations } from './check-code-style.ts'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

describe('no-else AST policy', () => {
  it.each([
    'function read(enabled: boolean) { if (enabled) return 1; else return 0 }',
    'function read(enabled: boolean) { if (enabled) return 1; else if (!enabled) return 0 }',
  ])('rejects actual else and else if syntax', (source) => {
    expect(findStyleViolations(source, 'sample.ts')).toHaveLength(1)
  })

  it('reports the file, line and column of the forbidden keyword', () => {
    const violations = findStyleViolations(
      'if (enabled) {\n  run()\n} else {\n  stop()\n}',
      'server/sample.ts',
    )
    expect(violations[0]).toMatchObject({
      filePath: 'server/sample.ts',
      line: 3,
      column: 3,
      rule: 'no-else',
    })
  })

  it.each([
    'function read(enabled: boolean) { if (!enabled) return 0; return 1 }',
    'const label = "else"; // else if is mentioned in a comment',
    '/* if (a) return b; else return c */ const result = `else if`',
  ])('allows early returns and words inside strings or comments', (source) => {
    expect(findStyleViolations(source, 'sample.ts')).toEqual([])
  })

  it('parses JSX text without treating words as statements', () => {
    expect(findStyleViolations('const view = <p>else if</p>', 'sample.tsx')).toEqual([])
    expect(
      findStyleViolations('if (enabled) return <p>on</p>; else return <p>off</p>', 'sample.tsx'),
    ).toHaveLength(1)
  })
})

it('fails the CLI on source violations while ignoring JSON, CSS and build output', async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'bjj-style-'))
  const forbiddenSource = 'if (enabled) run(); else stop();'
  try {
    await Promise.all(
      ['src', 'server', 'workers', 'scripts', 'tests', 'dist', 'node_modules'].map((directory) =>
        mkdir(join(projectRoot, directory)),
      ),
    )
    await Promise.all([
      writeFile(join(projectRoot, 'src', 'sample.ts'), forbiddenSource),
      writeFile(
        join(projectRoot, 'src', 'fixture.json'),
        JSON.stringify({ text: forbiddenSource }),
      ),
      writeFile(join(projectRoot, 'src', 'style.css'), ':root { --label: else; }'),
      writeFile(join(projectRoot, 'dist', 'bundle.js'), forbiddenSource),
      writeFile(join(projectRoot, 'node_modules', 'package.js'), forbiddenSource),
    ])
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./check-code-style.ts', import.meta.url))],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        timeout: 5000,
      },
    )
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('src/sample.ts:1:21 [no-else]')
    expect(result.stderr.trim().split('\n')).toHaveLength(1)
    await writeFile(
      join(projectRoot, 'src', 'sample.ts'),
      'function run(enabled: boolean) { if (!enabled) return; work(); }',
    )
    const valid = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./check-code-style.ts', import.meta.url))],
      {
        cwd: projectRoot,
        encoding: 'utf8',
        timeout: 5000,
      },
    )
    expect(valid.status).toBe(0)
  } finally {
    await rm(projectRoot, { recursive: true, force: true })
  }
})
