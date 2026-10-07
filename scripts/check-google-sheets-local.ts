import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const CONFIG_TIMEOUT_MS = 5_000
const CONFIG_PATH = '/api/admin/auth/config'

/** 서버·DB를 변경하지 않는 준비 확인에 사용할 정확한 로컬 출처만 허용한다. */
export function localSheetsOrigin(input: string): string {
  const address = new URL(input)
  if (
    address.protocol !== 'http:' ||
    !LOCAL_HOSTS.has(address.hostname) ||
    address.username ||
    address.password ||
    address.pathname !== '/' ||
    address.search ||
    address.hash
  ) {
    throw new Error('출처는 경로·자격 증명 없는 http 로컬 주소여야 합니다.')
  }
  return address.origin
}

/** 공개 설정만 확인한다. OAuth·문서 권한·회원 자료·외부 쓰기 성공은 판정하지 않는다. */
export async function checkLocalSheetsSetup(originInput: string, request: typeof fetch = fetch) {
  const origin = localSheetsOrigin(originInput)
  const response = await request(new URL(CONFIG_PATH, origin), {
    method: 'GET',
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(CONFIG_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error('로컬 공개 인증 설정을 조회하지 못했습니다.')
  const configuration: unknown = await response.json()
  if (!configuration || typeof configuration !== 'object') {
    throw new Error('로컬 공개 인증 설정 형식을 확인해주세요.')
  }
  const authEnabled = 'enabled' in configuration && configuration.enabled === true
  const authConfigured = 'configured' in configuration && configuration.configured === true
  const clientIdConfigured =
    'clientId' in configuration &&
    typeof configuration.clientId === 'string' &&
    configuration.clientId.trim().length > 0
  return {
    origin,
    authEnabled,
    authConfigured,
    clientIdConfigured,
    publicConfigurationReady: authEnabled && authConfigured && clientIdConfigured,
    actualSheetsExportVerified: false,
    remainingChecks: [
      'Google Sheets API·OAuth 설정',
      '관리자 로그인·가상 자료',
      '문서 편집 권한·실제 내보내기',
    ],
  }
}

/** 로컬 설정의 준비 상태만 출력하며 응답 원문·클라이언트 ID·오류 세부값은 출력하지 않는다. */
async function runLocalSheetsCheck() {
  try {
    const [, , option, origin, ...unexpected] = process.argv
    if (option !== '--origin' || !origin || unexpected.length > 0) {
      throw new Error(
        '사용법: node scripts/check-google-sheets-local.ts --origin http://localhost:5173',
      )
    }
    const result = await checkLocalSheetsSetup(origin)
    console.log(JSON.stringify(result, null, 2))
    if (!result.publicConfigurationReady) process.exitCode = 1
  } catch {
    console.error(
      '로컬 확인 실패: 명령의 출처·실행 중인 서버·공개 인증 설정을 확인해주세요. 실제 시트 검증은 미실행입니다.',
    )
    process.exitCode = 1
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runLocalSheetsCheck()
}
