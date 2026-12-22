import { readFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { hasOtherPendingRuns, requireOperator } from './github.ts'
import { runProductionOperation } from './operation.ts'

const migration = readFileSync(
  new URL('../../migrations/0021_production_maintenance.sql', import.meta.url),
  'utf8',
)
const firstVersion = '19046bdb-9490-413b-9e94-4f1ae978961e'
const nextVersion = '5e5f6704-3b82-4ca4-95c4-f1aa7c6e1c5a'
const databases: DatabaseSync[] = []
afterEach(() => {
  for (const database of databases.splice(0)) database.close()
})

function fixture() {
  const database = new DatabaseSync(':memory:')
  databases.push(database)
  database.exec(migration)
  const state = () => database.prepare('SELECT * FROM production_maintenance').get()
  const current = () => String(state()?.operation_id)
  const applied: string[] = []
  const reports: string[] = []
  const model = {
    version: firstVersion,
    connection: true,
    deploySucceeds: true,
    priorRunEnded: false,
    otherRunPending: false,
    enterLaterOperation: false,
    loseConnectionAfterChange: false,
  }
  const services: Parameters<typeof runProductionOperation>[0] = {
    query: async (sql) => database.prepare(sql).all(),
    async serviceStatus() {
      if (!model.connection) return { state: 'checking' }
      return {
        state: state()?.phase === 'open' ? 'open' : 'maintenance',
        operation: current(),
        protocol: 1,
      }
    },
    trafficVersion: async () => model.version,
    async execute(action, target) {
      applied.push(action)
      if (!model.deploySucceeds) throw new Error('Simulated failure.')
      if (action === 'deploy') model.version = nextVersion
      if (action === 'rollback') model.version = target
      if (model.loseConnectionAfterChange) model.connection = false
      return model.version
    },
    priorRunEnded: async () => model.priorRunEnded,
    async otherRunPending() {
      if (model.enterLaterOperation) {
        database
          .prepare(
            "UPDATE production_maintenance SET phase = 'running', operation_id = ?, worker_version = NULL WHERE id = 1",
          )
          .run(firstVersion)
      }
      return model.otherRunPending
    },
    report: (message) => reports.push(message),
    pause: async () => undefined,
  }
  const run = (
    action: Parameters<typeof runProductionOperation>[1]['action'],
    expectedOperation = '',
    target = '',
  ) => runProductionOperation(services, { action, run: '123', expectedOperation, target })
  return { database, state, current, applied, reports, model, run }
}

describe('GitHub production operations', () => {
  it('only accepts a fresh operator dispatch from main', () => {
    const event = {
      GITHUB_REF: 'refs/heads/main',
      GITHUB_EVENT_NAME: 'workflow_dispatch',
      GITHUB_RUN_ATTEMPT: '1',
      GITHUB_ACTOR_ID: '123',
      BJJ_PRODUCTION_OPERATOR_IDS: '123, 5',
    }
    expect(() => requireOperator(event)).not.toThrow()
    for (const override of [
      { GITHUB_ACTOR_ID: '1234' },
      { GITHUB_EVENT_NAME: 'push' },
      { GITHUB_REF: 'refs/heads/other' },
      { GITHUB_RUN_ATTEMPT: '2' },
      { BJJ_PRODUCTION_OPERATOR_IDS: '' },
    ]) {
      expect(() => requireOperator({ ...event, ...override })).toThrow(
        /configured production operator/u,
      )
    }
  })

  it('holds release when the GitHub queue cannot be interpreted', () => {
    const current = { id: 123, status: 'in_progress' }
    expect(
      hasOtherPendingRuns({ workflow_runs: [current, { id: 124, status: 'completed' }] }, '123'),
    ).toBe(false)
    expect(
      hasOtherPendingRuns({ workflow_runs: [current, { id: 124, status: 'pending' }] }, '123'),
    ).toBe(true)
    expect(() => hasOtherPendingRuns({ workflow_runs: [current, { id: 124 }] }, '123')).toThrow(
      /unrecognized run/u,
    )
  })

  it('checks only the latest deployment, stays closed, and rejects stale and unsafe release attempts', async () => {
    const { run, current, state, model } = fixture()
    await run('deploy')
    expect(state()?.phase).toBe('ready')
    const first = current()
    await run('migrate')
    const second = current()
    expect(second).not.toBe(first)
    await expect(run('release', first)).rejects.toThrow(/latest operation/u)

    model.version = firstVersion
    await expect(run('release', second)).rejects.toThrow(/traffic version changed/u)
    model.version = nextVersion
    model.connection = false
    await expect(run('release', second)).rejects.toThrow(/D1 database/u)
    expect(state()?.phase).toBe('ready')
    model.connection = true
    model.otherRunPending = true
    await expect(run('release', second)).rejects.toThrow(
      /another production operation is pending/iu,
    )
    model.otherRunPending = false
    await run('release', second)
    expect(state()?.phase).toBe('open')
  })

  it('rejects release if a new operation owns D1 after the GitHub queue was checked', async () => {
    const { run, model, current, state } = fixture()
    await run('deploy')
    const latest = current()
    model.enterLaterOperation = true
    await expect(run('release', latest)).rejects.toThrow(/operation or requests changed/u)
    expect(state()?.phase).toBe('running')
    expect(current()).toBe(firstVersion)
  })

  it('starts no production change while a response remains unknown', async () => {
    const { run, database, state, applied } = fixture()
    database
      .prepare('INSERT INTO production_maintenance_requests (id, kind) VALUES (?, ?)')
      .run('synthetic-in-flight', 'kiosk-attendance')
    await expect(run('deploy')).rejects.toThrow(/unconfirmed outcome/u)
    expect(applied).toEqual([])
    expect(state()?.phase).toBe('failed')
    const unresolved = database.prepare('SELECT id FROM production_maintenance_requests').all()
    expect(unresolved).toEqual([{ id: 'synthetic-in-flight' }])
  })

  it('keeps the maintenance window after a deploy failure and requires a separate recovery operation', async () => {
    const { run, model, current, state } = fixture()
    model.deploySucceeds = false
    await expect(run('deploy')).rejects.toThrow('Simulated failure.')
    expect(state()?.phase).toBe('changing')
    await expect(run('release', current())).rejects.toThrow(/latest operation/u)
    model.deploySucceeds = true
    await expect(run('migrate')).rejects.toThrow(/reconcile its exact operation/u)
    await expect(run('reconcile', current())).rejects.toThrow(/exact finished run/u)
    model.priorRunEnded = true
    await run('reconcile', current())
    await expect(run('rollback', '', nextVersion)).rejects.toThrow(
      /no verified maintenance support/u,
    )
    await run('rollback', '', firstVersion)
    expect(state()?.phase).toBe('ready')
    await run('release', current())
    expect(state()?.phase).toBe('open')
  })

  it('records DB connection failure after a reviewed data operation without lifting maintenance', async () => {
    const { run, model, current, state, applied, reports } = fixture()
    model.loseConnectionAfterChange = true
    await expect(run('apply-data', '', 'ops/production-data/fixture.sql')).rejects.toThrow(
      /D1 database/u,
    )
    expect(applied).toEqual(['apply-data'])
    expect(state()?.phase).toBe('failed')
    expect(reports.at(-1)).toBe('Stage: verify D1 connection')
    await expect(run('release', current())).rejects.toThrow(/latest operation/u)
    await expect(run('rollback', '', firstVersion)).rejects.toThrow(/D1 database/u)
    expect(applied).toEqual(['apply-data'])
  })

  it('lets a fresh operator run recover only after the exact interrupted run has stopped', async () => {
    const { run, model, current, state, database } = fixture()
    database
      .prepare(
        "UPDATE production_maintenance SET phase = 'running', operation_id = ?, workflow_run = '122' WHERE id = 1",
      )
      .run(firstVersion)
    await expect(run('migrate', current())).rejects.toThrow(/still owns maintenance/u)
    model.priorRunEnded = true
    await expect(run('migrate', nextVersion)).rejects.toThrow(/still owns maintenance/u)
    await run('migrate', current())
    expect(state()?.phase).toBe('ready')
  })
})
