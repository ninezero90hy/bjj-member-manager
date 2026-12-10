import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from '@playwright/test'
import {
  createLocalBackupTarget,
  runLocalBackupCommand,
  withLocalBackupDatabase,
} from './database/local-backup.ts'
import { applyGwangjuMigration } from './gwangju-migration/apply.ts'
import { syntheticInput } from './gwangju-migration/synthetic.ts'
import { syntheticApproval } from './gwangju-migration/synthetic-approval.ts'

const NOW = '2026-10-07T00:00:00.000Z'
const PORT = 18769
const origin = `http://127.0.0.1:${PORT}`
const project = process.cwd()
const root = await mkdtemp(join(tmpdir(), 'bjj-gwangju-browser-'))
try {
  const target = await createLocalBackupTarget(join(root, 'database'))
  // 테스트 Vite와 동일한 로컬 D1 식별자만 사용하며 remote는 false로 유지한다.
  const configText = await readFile(target.configPath, 'utf8')
  await writeFile(
    target.configPath,
    configText.replace(
      '00000000-0000-0000-0000-000000000016',
      '00000000-0000-0000-0000-000000000002',
    ),
  )
  await runLocalBackupCommand(target, ['migrations', 'apply', 'DB'])
  const memberId = await withLocalBackupDatabase(target, async (database) => {
    await database.batch([
      database
        .prepare(
          "INSERT INTO dojos (id,slug,name,created_at,updated_at) VALUES ('rouge-gwangju','gwangju','가상 광주',?,?)",
        )
        .bind(NOW, NOW),
      database
        .prepare(
          "INSERT INTO admins (id,google_sub,role,created_at,updated_at) VALUES ('synthetic-admin','synthetic-sub','super_admin',?,?)",
        )
        .bind(NOW, NOW),
      database
        .prepare(
          `INSERT INTO audit_logs (id, actor_admin_id, operation, target_type, target_id, after_json, created_at)
        VALUES ('fixture-seed-v1','synthetic-admin','development_fixture_seed','fixture','synthetic',?,?)`,
        )
        .bind(JSON.stringify({ synthetic: true, referenceDate: '2026-10-05' }), NOW),
    ])
    assert.equal(
      await applyGwangjuMigration(
        database,
        syntheticInput(),
        'browser-run',
        'synthetic-admin',
        NOW,
        syntheticApproval(),
      ),
      'applied',
    )
    const row = await database
      .prepare(
        "SELECT member_id AS id FROM gwangju_import_contracts WHERE run_id='browser-run' AND source_id='contract-123'",
      )
      .first<{ id: string }>()
    assert(row)
    return row.id
  })
  const child = spawn(
    process.execPath,
    [
      join(project, 'node_modules/vite/bin/vite.js'),
      '--host',
      '127.0.0.1',
      '--port',
      String(PORT),
      '--strictPort',
    ],
    {
      cwd: project,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        CLOUDFLARE_ENV: 'test',
        CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
        TEST_D1_STATE_PATH: join(target.directory, '.wrangler/state'),
      },
      stdio: 'ignore',
    },
  )
  try {
    let ready = false
    for (let attempt = 0; attempt < 90; attempt += 1) {
      if (child.exitCode !== null) throw new Error('격리 화면 서버가 기동하지 못했습니다.')
      try {
        const response = await fetch(origin)
        if (response.ok) {
          ready = true
          break
        }
      } catch {
        /* 서버 준비 대기 */
      }
      await delay(500)
    }
    if (!ready) throw new Error('격리 화면 서버 준비 시간이 초과됐습니다.')
    const browser = await chromium.launch({ headless: true })
    try {
      for (const viewport of [
        { width: 1280, height: 800 },
        { width: 390, height: 844 },
      ]) {
        const page = await browser.newPage({ viewport })
        await page.goto(`${origin}/admin/gwangju/members/${memberId}`)
        const panel = page.getByRole('region', { name: '회원권 이력', exact: true })
        await panel.waitFor({ state: 'visible' })
        // 미리보기에는 관리 탭이 없으며 구매 이력 표가 직접 표시된다.
        const purchase = panel
          .getByRole('table', { name: '구매 이력', exact: true })
          .getByRole('row')
          .filter({ hasText: '구매일 미확인' })
        await purchase.getByText('구매일 미확인', { exact: true }).waitFor({ state: 'visible' })
        await purchase
          .getByText('2026-01-01 ~ 2027-01-01', { exact: true })
          .waitFor({ state: 'visible' })
        await page.close()
      }
    } finally {
      await browser.close()
    }
    console.log('같은 합성 격리 D1: PC·모바일 회원 구매 이력의 구매일 미확인과 원기간 표시 통과')
  } finally {
    child.kill('SIGTERM')
    if (child.exitCode === null)
      await new Promise<void>((resolve) => child.once('exit', () => resolve()))
  }
} finally {
  await rm(root, { recursive: true, force: true })
}
