import { access, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { resolve } from 'node:path'

const CLIENT_BUILD = new URL('../dist/client/index.html', import.meta.url)
const HARNESS_SOURCE = new URL('./remote/google-auth-harness.ts', import.meta.url)
const HARNESS_OUTPUT = new URL('../dist/client/auth-validation.html', import.meta.url)

/** 명시적 생성 CLI에서만 호출한다. 일반 SPA 빌드에는 검증 페이지를 넣지 않는다. */
export function googleAuthHarnessHtml(browserModule: string): string {
  if (/<\/script/i.test(browserModule)) throw new Error('검증 스크립트 경계를 확인해주세요.')
  return `<!doctype html>
<html lang="ko">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="referrer" content="no-referrer">
  <title>원격 개발 Google 인증 검증</title>
  <style>
    body { font: 16px/1.6 system-ui, sans-serif; background: #f4f6f8; color: #152333; margin: 0; }
    main { max-width: 900px; margin: 36px auto; padding: 28px; background: white; border-radius: 16px; }
    h1 { font-size: 26px; margin-top: 0; } p { margin: 12px 0; }
    .controls { display: flex; flex-wrap: wrap; gap: 12px; align-items: center; margin: 20px 0; }
    button, select { font: inherit; padding: 9px 12px; border: 1px solid #c0cad4; border-radius: 8px; background: white; }
    button:disabled { opacity: .5; } #google-button { min-height: 44px; }
    #status { padding: 12px; background: #edf4fc; border-radius: 8px; }
    pre { overflow: auto; font-size: 12px; padding: 16px; background: #142334; color: #eaf2fb; border-radius: 8px; }
  </style>
</head>
<body><main>
  <h1>원격 개발 Google 인증 검증</h1>
  <p>가상 회원 자료가 있는 지정 개발 Worker 전용입니다. 관리자 계정 정보와 자격 증명은 보고서에 포함하지 않습니다.</p>
  <p>cold·warm·refresh는 요청 구분용 이름입니다. 실제 Google 공개키 캐시 상태는 서버 기록으로 별도 확인합니다.</p>
  <div class="controls">
    <label for="phase">요청 단계</label>
    <select id="phase"><option value="functional">기능 확인</option><option value="cold">최초 요청</option><option value="warm">반복 요청</option><option value="refresh">키 갱신 요청</option></select>
    <button id="prepare" type="button">새 로그인 준비</button>
    <button id="session" type="button">세션 확인</button>
    <button id="logout" type="button" disabled>로그아웃</button>
    <button id="clear" type="button">보고서 초기화</button>
    <button id="ttl" type="button" disabled>TTL 대기 조회 시작</button>
  </div>
  <div id="google-button" aria-label="Google로 로그인 또는 다시 인증"></div>
  <p id="status" role="status">개발 환경을 확인하고 있습니다.</p>
  <p>새 로그인 준비는 현재 세션을 유지한 상태에서 새 nonce를 발급합니다. 재인증 후 자격 증명 변경 표시는 쿠키 회수 검증을 대신하지 않습니다.</p>
  <p>TTL 대기 조회는 최대 12분 동안 5초마다 일반 세션만 확인합니다. 공개키 TTL을 변경하지 않으며 같은 캐시 유지 여부는 재로그인 응답으로 확인합니다.</p>
  <pre id="report" data-testid="auth-validation-report"></pre>
</main>
<script type="module">${browserModule}\nawait startGoogleAuthHarness();</script>
</body></html>\n`
}

/** 기존 SPA 빌드에 개발 검증 페이지만 추가한다. 배포·인증·DB 작업은 실행하지 않는다. */
async function prepareGoogleAuthHarness() {
  await access(CLIENT_BUILD)
  const source = await readFile(HARNESS_SOURCE, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    reportDiagnostics: true,
    fileName: fileURLToPath(HARNESS_SOURCE),
  })
  if (
    compiled.diagnostics?.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error)
  )
    throw new Error('Google 인증 검증 페이지의 스크립트를 변환하지 못했습니다.')
  await writeFile(HARNESS_OUTPUT, googleAuthHarnessHtml(compiled.outputText), { mode: 0o600 })
  console.log('dist/client/auth-validation.html 생성 완료. 지정 원격 개발 Worker에만 배포하세요.')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await prepareGoogleAuthHarness()
}
