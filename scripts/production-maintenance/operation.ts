import { randomUUID } from 'node:crypto'
import { MAINTENANCE_PROTOCOL } from '../../src/domain/maintenance.ts'

export const workerVersionPattern = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u
export const operations = [
  'deploy',
  'migrate',
  'apply-data',
  'rollback',
  'reconcile',
  'release',
] as const
const WRITE_DRAIN_CHECKS = 36
type Action = (typeof operations)[number]
type ChangeOperation = Exclude<Action, 'release' | 'reconcile'>
type Row = Record<string, unknown>
type OperatorServices = {
  query: (sql: string) => Promise<Row[]>
  serviceStatus: () => Promise<unknown>
  trafficVersion: () => Promise<string>
  execute: (action: ChangeOperation, target: string) => Promise<string | undefined>
  priorRunEnded: (run: string) => Promise<boolean>
  otherRunPending: () => Promise<boolean>
  report: (line: string) => void
  pause: () => Promise<void>
}

type Operation = {
  action: Action
  run: string
  expectedOperation: string
  target: string
}

function operationId(value: string): string {
  if (!workerVersionPattern.test(value)) throw new Error('Enter the operation ID from GitHub.')
  return value
}

async function verifyConnection(services: OperatorServices, operation: string) {
  const result = await services.serviceStatus()
  if (
    !result ||
    typeof result !== 'object' ||
    !('protocol' in result) ||
    result.protocol !== MAINTENANCE_PROTOCOL ||
    !('state' in result) ||
    result.state !== 'maintenance' ||
    !('operation' in result) ||
    result.operation !== operation
  ) {
    throw new Error('The live Worker did not confirm maintenance on this D1 database.')
  }
}

async function waitForWrites(services: OperatorServices) {
  for (let attempt = 0; attempt < WRITE_DRAIN_CHECKS; attempt += 1) {
    const [result] = await services.query(
      'SELECT COUNT(*) AS pending FROM production_maintenance_requests',
    )
    if (result?.pending === 0) return
    await services.pause()
  }
  throw new Error('At least one admitted request still has an unconfirmed outcome.')
}

async function release(services: OperatorServices, expected: string) {
  const operation = operationId(expected)
  const [state] = await services.query(
    `SELECT worker_version FROM production_maintenance WHERE id = 1 AND phase = 'ready' AND operation_id = '${operation}'`,
  )
  if (typeof state?.worker_version !== 'string') {
    throw new Error('The latest operation must pass deployment and D1 checks before release.')
  }
  const workerVersion = operationId(state.worker_version)
  services.report('Stage: verify deployment status')
  if ((await services.trafficVersion()) !== workerVersion) {
    throw new Error('The traffic version changed after the latest check.')
  }
  services.report('Stage: verify D1 connection')
  await verifyConnection(services, operation)
  services.report('Stage: verify GitHub operation queue')
  if (await services.otherRunPending()) {
    throw new Error(
      'Another production operation is pending. Verify the latest result before releasing.',
    )
  }
  services.report('Stage: release maintenance')
  const rows = await services.query(
    `UPDATE production_maintenance
     SET phase = 'open', operation_id = NULL, workflow_run = NULL, worker_version = NULL
     WHERE id = 1 AND phase = 'ready' AND operation_id = '${operation}' AND worker_version = '${workerVersion}'
       AND NOT EXISTS (SELECT 1 FROM production_maintenance_requests)
     RETURNING id`,
  )
  if (rows.length !== 1)
    throw new Error('Maintenance is still active. The operation or requests changed.')
  services.report(`Released operation ${operation} for Worker ${workerVersion}.`)
}

async function reconcile(services: OperatorServices, input: Operation) {
  const operation = operationId(input.expectedOperation)
  const [previous] = await services.query(
    `SELECT workflow_run FROM production_maintenance
     WHERE id = 1 AND phase = 'changing' AND operation_id = '${operation}'`,
  )
  if (
    typeof previous?.workflow_run !== 'string' ||
    !(await services.priorRunEnded(previous.workflow_run))
  ) {
    throw new Error('Only the exact finished run with an unconfirmed change can be reconciled.')
  }
  services.report('Stage: confirm interrupted operation')
  await verifyConnection(services, operation)
  const rows = await services.query(
    `UPDATE production_maintenance SET phase = 'failed' WHERE id = 1 AND phase = 'changing'
     AND operation_id = '${operation}' RETURNING id`,
  )
  if (rows.length !== 1)
    throw new Error('The operation changed while confirming the interrupted run.')
  services.report(`Operator reconciled operation ${operation}. Maintenance is still active.`)
}

/** 점검 중에만 승인된 변경을 실행하고, 해제 시 최신 작업과 두 운영 확인 결과를 대조한다. */
export async function runProductionOperation(services: OperatorServices, input: Operation) {
  if (!/^\d+$/u.test(input.run)) throw new Error('A GitHub workflow run ID is required.')
  if (input.action === 'release') return release(services, input.expectedOperation)
  if (input.action === 'reconcile') return reconcile(services, input)

  let rollbackVersion: string | undefined
  if (input.action === 'rollback') {
    rollbackVersion = operationId(input.target)
    const known = await services.query(
      `SELECT id FROM production_maintenance_worker_versions WHERE id = '${rollbackVersion}'`,
    )
    if (known.length !== 1) throw new Error('This version has no verified maintenance support.')
  }

  const operation = randomUUID()
  const [previous] = await services.query(
    'SELECT phase, operation_id, workflow_run FROM production_maintenance WHERE id = 1',
  )
  if (!previous) throw new Error('Install the maintenance control schema first.')
  if (previous.phase === 'changing') {
    throw new Error(
      'Confirm the previous change outcome in the provider and reconcile its exact operation first.',
    )
  }
  let availablePhase = "phase IN ('open', 'ready', 'failed')"
  if (previous.phase === 'running') {
    const expected = operationId(input.expectedOperation)
    if (
      previous.operation_id !== expected ||
      typeof previous.workflow_run !== 'string' ||
      !(await services.priorRunEnded(previous.workflow_run))
    ) {
      throw new Error('The previous operation still owns maintenance.')
    }
    availablePhase = `phase = 'running' AND operation_id = '${expected}'`
  }

  services.report('Stage: enable maintenance')
  const [started] = await services.query(
    `UPDATE production_maintenance
     SET phase = 'running', operation_id = '${operation}', workflow_run = '${input.run}', worker_version = NULL
     WHERE id = 1 AND (${availablePhase}) RETURNING id`,
  )
  if (!started) throw new Error('Another operation already owns maintenance.')
  services.report(`Operation ID: ${operation}`)

  try {
    services.report('Stage: verify live request gate')
    await verifyConnection(services, operation)
    const versionBefore = operationId(await services.trafficVersion())
    await services.query(
      `INSERT OR IGNORE INTO production_maintenance_worker_versions (id) VALUES ('${versionBefore}')`,
    )

    services.report('Stage: wait for accepted requests')
    await waitForWrites(services)
    services.report(`Stage: ${input.action}`)
    const ownership = await services.query(
      `UPDATE production_maintenance SET phase = 'changing'
       WHERE id = 1 AND phase = 'running' AND operation_id = '${operation}' RETURNING id`,
    )
    if (ownership.length !== 1)
      throw new Error('The current run no longer owns the production operation.')
    const publishedVersion = await services.execute(input.action, input.target)
    await services.query(
      `UPDATE production_maintenance SET phase = 'running'
       WHERE id = 1 AND phase = 'changing' AND operation_id = '${operation}'`,
    )
    const expectedVersion = publishedVersion ?? versionBefore
    services.report('Stage: verify deployment status')
    const version = operationId(await services.trafficVersion())
    if (expectedVersion !== version) throw new Error('Expected Worker is not serving all traffic.')

    services.report('Stage: verify D1 connection')
    await verifyConnection(services, operation)
    const rows = await services.query(
      `UPDATE production_maintenance SET phase = 'ready', worker_version = '${version}'
       WHERE id = 1 AND phase = 'running' AND operation_id = '${operation}' RETURNING id`,
    )
    if (rows.length !== 1)
      throw new Error('Maintenance changed before the successful checks were recorded.')
    await services.query(
      `INSERT OR IGNORE INTO production_maintenance_worker_versions (id) VALUES ('${version}')`,
    )
    services.report(`Verified Worker ${version}. Maintenance remains active until manual release.`)
  } catch (failure) {
    await services
      .query(
        `UPDATE production_maintenance SET phase = 'failed', worker_version = NULL
       WHERE id = 1 AND phase IN ('running', 'ready') AND operation_id = '${operation}'`,
      )
      .catch(() =>
        services.report('Could not update the operation record. Treat it as still running.'),
      )
    throw failure
  }
}
