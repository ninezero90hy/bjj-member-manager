import { execFile } from 'node:child_process'
import { appendFileSync, lstatSync, rmSync, writeFileSync } from 'node:fs'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { MAINTENANCE_PATH } from '../../src/domain/maintenance.ts'
import { operations, runProductionOperation, workerVersionPattern } from './operation.ts'

const execute = promisify(execFile)
const configPath = '.wrangler.production.generated.jsonc'
const workflowPath = '.github/workflows/production-maintenance.yml'
const CHANGE_TIMEOUT_MS = 600_000
const PROVIDER_READ_TIMEOUT_MS = 25_000
const GITHUB_READ_TIMEOUT_MS = 15_000
const STATUS_TIMEOUT_MS = 10_000
const WRITE_DRAIN_INTERVAL_MS = 5_000
const environment = process.env
let stage = 'prepare GitHub production workflow'

/** 운영 권한을 받은 계정의 main 새 실행만 허용한다. */
export function requireOperator(event: NodeJS.ProcessEnv) {
  const operators = event.BJJ_PRODUCTION_OPERATOR_IDS?.split(',').map((id) => id.trim()) ?? []
  if (
    event.GITHUB_EVENT_NAME !== 'workflow_dispatch' ||
    event.GITHUB_REF !== 'refs/heads/main' ||
    event.GITHUB_RUN_ATTEMPT !== '1' ||
    !/^\d+$/u.test(event.GITHUB_ACTOR_ID ?? '') ||
    !operators.includes(event.GITHUB_ACTOR_ID ?? '')
  ) {
    throw new Error('Dispatch a new run from main as a configured production operator.')
  }
}

function object(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value))
    return Object.fromEntries(Object.entries(value))
  throw new Error('Unexpected production workflow response.')
}

async function command(
  program: string,
  args: string[],
  label: string,
  timeout = CHANGE_TIMEOUT_MS,
) {
  try {
    const { stdout } = await execute(program, args, { timeout, maxBuffer: 4 * 1024 * 1024 })
    return stdout
  } catch {
    throw new Error(`${label} failed. Check the permissions, target and provider status.`)
  }
}

function wrangler(args: string[], label: string, timeout?: number) {
  return command('node_modules/.bin/wrangler', [...args, '--config', configPath], label, timeout)
}

async function query(sql: string) {
  const output = await wrangler(
    ['d1', 'execute', 'DB', '--remote', '--json', '--yes', '--command', sql],
    'D1 maintenance operation',
    PROVIDER_READ_TIMEOUT_MS,
  )
  const statements: unknown = JSON.parse(output)
  if (!Array.isArray(statements) || statements.length !== 1)
    throw new Error('Unexpected D1 statement result.')
  const result = object(statements[0])
  if (result.success !== true || !Array.isArray(result.results))
    throw new Error('D1 statement failed.')
  return result.results.map(object)
}

async function trafficVersion() {
  const output = await wrangler(
    ['deployments', 'list', '--json'],
    'Cloudflare deployment status',
    PROVIDER_READ_TIMEOUT_MS,
  )
  const deployments: unknown = JSON.parse(output)
  if (!Array.isArray(deployments) || !deployments.length)
    throw new Error('No active Worker deployment.')
  const deployment = object(deployments.at(-1))
  if (!Array.isArray(deployment.versions) || deployment.versions.length !== 1) {
    throw new Error('Production traffic is split between Worker versions.')
  }
  const version = object(deployment.versions[0])
  if (version.percentage !== 100 || typeof version.version_id !== 'string') {
    throw new Error('No Worker version is serving 100% of production traffic.')
  }
  return version.version_id
}

function readConfig() {
  try {
    return object(JSON.parse(environment.BJJ_PRODUCTION_WRANGLER_CONFIG ?? 'null'))
  } catch {
    throw new Error('Configure the protected production Wrangler JSON secret.')
  }
}

function prepareConfig() {
  const config = readConfig()
  const vars = object(config.vars)
  const assets = object(config.assets)
  if (
    config.main !== 'workers/index.ts' ||
    vars.APP_ENV !== 'production' ||
    vars.PREVIEW_ENABLED === 'true' ||
    vars.TEST_TODAY !== undefined ||
    vars.MAINTENANCE_ENABLED !== 'true' ||
    typeof vars.AUTH_ORIGIN !== 'string' ||
    vars.AUTH_ENABLED !== 'true' ||
    !Array.isArray(assets.run_worker_first) ||
    !assets.run_worker_first.includes('/api/*') ||
    !Array.isArray(config.d1_databases) ||
    !config.d1_databases.some((entry: unknown) => object(entry).binding === 'DB')
  ) {
    throw new Error(
      'The approved Worker configuration must explicitly enable maintenance and route APIs to the Worker.',
    )
  }
  const origin = new URL(vars.AUTH_ORIGIN)
  if (origin.protocol !== 'https:' || origin.origin !== vars.AUTH_ORIGIN) {
    throw new Error('The approved production origin must be an HTTPS origin.')
  }
  writeFileSync(configPath, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
  return origin
}

async function priorRunEnded(run: string) {
  if (!/^\d+$/u.test(run)) return false
  const output = await command(
    'gh',
    ['api', `repos/${environment.GITHUB_REPOSITORY}/actions/runs/${run}`],
    'Previous GitHub run status',
    GITHUB_READ_TIMEOUT_MS,
  )
  const previous = object(JSON.parse(output))
  return previous.path === workflowPath && previous.status === 'completed'
}

/** 대기열의 모든 항목을 확인하고 알 수 없는 상태에서는 점검 해제를 보류한다. */
export function hasOtherPendingRuns(response: unknown, currentRun: string | undefined) {
  const pendingStates = new Set(['queued', 'pending', 'waiting', 'requested', 'in_progress'])
  const result = object(response)
  if (!Array.isArray(result.workflow_runs))
    throw new Error('Could not confirm the production operation queue.')
  const runs = result.workflow_runs.map((value: unknown) => object(value))
  for (const run of runs) {
    if (
      !Number.isSafeInteger(run.id) ||
      (run.status !== 'completed' &&
        (typeof run.status !== 'string' || !pendingStates.has(run.status)))
    ) {
      throw new Error('The production operation queue has an unrecognized run.')
    }
  }
  if (
    !currentRun ||
    !runs.some((run) => String(run.id) === currentRun && run.status === 'in_progress')
  ) {
    throw new Error('The production workflow could not confirm its active position in the queue.')
  }
  return runs.some((run) => String(run.id) !== currentRun && run.status !== 'completed')
}

async function otherRunPending() {
  const output = await command(
    'gh',
    [
      'api',
      `repos/${environment.GITHUB_REPOSITORY}/actions/workflows/production-maintenance.yml/runs?branch=main&per_page=100`,
    ],
    'GitHub production operation queue',
    GITHUB_READ_TIMEOUT_MS,
  )
  return hasOtherPendingRuns(JSON.parse(output), environment.GITHUB_RUN_ID)
}

function summary(line: string) {
  console.log(line)
  if (environment.GITHUB_STEP_SUMMARY)
    appendFileSync(environment.GITHUB_STEP_SUMMARY, `${line}\n\n`)
}

async function validateDeployment(source: string) {
  const output = await command(
    'gh',
    [
      'run',
      'list',
      '--workflow',
      'check.yml',
      '--commit',
      source,
      '--branch',
      'main',
      '--event',
      'push',
      '--limit',
      '5',
      '--json',
      'conclusion',
    ],
    'Main CI result',
    GITHUB_READ_TIMEOUT_MS,
  )
  const runs: unknown = JSON.parse(output)
  if (!Array.isArray(runs) || !runs.some((run: unknown) => object(run).conclusion === 'success')) {
    throw new Error('The exact production commit must pass the main CI workflow.')
  }
}

async function main() {
  requireOperator(environment)
  const action = operations.find((candidate) => candidate === environment.BJJ_PRODUCTION_ACTION)
  if (!action) throw new Error('Choose a production operation.')
  const run = environment.GITHUB_RUN_ID ?? ''
  const source = environment.GITHUB_SHA ?? ''
  if (!/^[\da-f]{40}$/u.test(source)) throw new Error('GitHub commit SHA is required.')
  const target = environment.BJJ_PRODUCTION_TARGET ?? ''
  if (action === 'apply-data') {
    if (
      !/^ops\/production-data\/[\da-z][\da-z_-]*\.sql$/u.test(target) ||
      !lstatSync(target).isFile()
    ) {
      throw new Error('Use a reviewed SQL file from ops/production-data on main.')
    }
    await command('git', ['ls-files', '--error-unmatch', '--', target], 'Reviewed SQL file check')
  }
  if (action === 'reconcile') {
    const evidenceOrigin = `${environment.GITHUB_SERVER_URL}/${environment.GITHUB_REPOSITORY}/`
    if (
      !target.startsWith(evidenceOrigin) ||
      !/^actions\/runs\/\d+$/u.test(target.slice(evidenceOrigin.length))
    ) {
      throw new Error('Enter the GitHub run URL documenting the verified provider outcome.')
    }
    summary(`Operator reconciliation reference: ${target}`)
  }
  if (action === 'deploy') await validateDeployment(source)
  const origin = prepareConfig()
  try {
    summary(`Requested operation: ${action} / Git SHA: ${source}`)
    await runProductionOperation(
      {
        query,
        trafficVersion,
        priorRunEnded,
        otherRunPending,
        pause: () => delay(WRITE_DRAIN_INTERVAL_MS),
        report(line) {
          if (line.startsWith('Stage: ')) stage = line.slice(7)
          summary(line)
        },
        async serviceStatus() {
          const response = await fetch(new URL(MAINTENANCE_PATH, origin), {
            cache: 'no-store',
            redirect: 'error',
            signal: AbortSignal.timeout(STATUS_TIMEOUT_MS),
          })
          if (!response.ok) throw new Error('The production maintenance status is unavailable.')
          return response.json()
        },
        async execute(operation, fileOrVersion) {
          if (operation === 'deploy') {
            const log = await wrangler(
              ['deploy', '--no-autoconfig', '--message', `Git SHA ${source}`],
              'Worker deployment',
            )
            const version = /Current Version ID:\s+([\da-f-]+)/u.exec(log)?.[1]
            if (!version || !workerVersionPattern.test(version)) {
              throw new Error('Cloudflare did not return the deployed Worker version.')
            }
            return version
          }
          if (operation === 'migrate') {
            await wrangler(['d1', 'migrations', 'apply', 'DB', '--remote'], 'D1 migrations')
            return
          }
          if (operation === 'apply-data') {
            await wrangler(
              ['d1', 'execute', 'DB', '--remote', '--file', fileOrVersion, '--yes', '--json'],
              'Reviewed data change',
            )
            return
          }
          await wrangler(
            ['rollback', fileOrVersion, '--yes', '--message', `Production recovery ${run}`],
            'Worker rollback',
          )
          return fileOrVersion
        },
      },
      { action, run, expectedOperation: environment.BJJ_EXPECTED_OPERATION ?? '', target },
    )
  } finally {
    rmSync(configPath, { force: true })
  }
}

if (import.meta.main) {
  try {
    if (process.argv[2] === '--check-operator') requireOperator(environment)
    if (!process.argv[2]) await main()
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Unexpected failure.'
    summary(`Failed stage: ${stage}. ${reason}`)
    process.exitCode = 1
  }
}
