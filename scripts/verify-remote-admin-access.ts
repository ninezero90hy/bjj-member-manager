import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseAdminAccessInput, verifyAdminAccess } from './remote/admin-access.ts'

const MAX_INPUT_BYTES = 16_384

/** 임시 원문 세션은 크기를 제한한 stdin으로 받고 파일·명령 인수·오류에 남기지 않는다. */
async function verificationInput(): Promise<unknown> {
  if (process.argv.length !== 2) throw new Error('검증 입력은 stdin으로 전달해주세요.')
  const chunks: Buffer[] = []
  let receivedBytes = 0
  for await (const chunk of process.stdin) {
    const received: unknown = chunk
    if (!Buffer.isBuffer(received)) throw new Error('검증 입력 형식을 확인해주세요.')
    receivedBytes += received.byteLength
    if (receivedBytes > MAX_INPUT_BYTES) throw new Error('검증 입력 크기를 확인해주세요.')
    chunks.push(received)
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  return value
}

try {
  const input = parseAdminAccessInput(await verificationInput())
  const report = await verifyAdminAccess(input)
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
    '원격 가상 관리자 접근 검증에 실패했습니다. 입력 계약과 개발 Worker를 확인해주세요. 입력·자격 증명은 출력하지 않았습니다.',
  )
  process.exitCode = 1
}
