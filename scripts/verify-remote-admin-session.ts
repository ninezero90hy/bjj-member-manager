import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { measureAdminSession, parseAdminSessionMeasurementInput } from './remote/admin-session.ts'

const MAX_INPUT_BYTES = 16_384

/** 자격 증명은 제한된 stdin JSON으로만 받고 원문을 로그·보고서·오류에 출력하지 않는다. */
async function measurementInput(): Promise<unknown> {
  if (process.argv.length !== 2) throw new Error('계측 입력은 stdin으로 전달해주세요.')
  const chunks: Buffer[] = []
  let receivedBytes = 0
  for await (const chunk of process.stdin) {
    const received: unknown = chunk
    if (!Buffer.isBuffer(received)) throw new Error('계측 입력 형식을 확인해주세요.')
    receivedBytes += received.byteLength
    if (receivedBytes > MAX_INPUT_BYTES) throw new Error('계측 입력 크기를 확인해주세요.')
    chunks.push(received)
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return value
}

try {
  const input = parseAdminSessionMeasurementInput(await measurementInput())
  const report = await measureAdminSession(input)
  await mkdir(dirname(input.outputPath), { recursive: true })
  await writeFile(input.outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 })
  console.log(
    JSON.stringify(
      {
        status: report.status,
        requests: report.attemptedRequests,
        failures: report.failures.length,
        summary: report.summary,
      },
      null,
      2,
    ),
  )
  if (report.status !== 'passed') process.exitCode = 1
} catch {
  console.error(
    '개발 관리자 세션 계측에 실패했습니다. 입력 계약과 별도 개발 Worker 설정을 확인해주세요. 입력·자격 증명은 출력하지 않았습니다.',
  )
  process.exitCode = 1
}
