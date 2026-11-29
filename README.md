# MAT · 주짓수 회원 관리

Vite + React + TypeScript SPA와 Cloudflare Workers Free API, D1 Free를 사용하는 다지점 회원 관리 프로젝트입니다. 영구 데이터 원본은 D1입니다.

기본 실행은 인증 없는 **가상 미리보기**입니다. 실제 조회와 업무 저장은 인증·지점 또는 기기 권한을 검증하는 서버에서 처리합니다. Google 관리자 인증과 회원·상품·회원권·등록 기기 출석, 관리자 출석 조회와 시각 정정 등을 구현했습니다. 회원 상세의 신규 수동 출석 화면은 제거했고 서버 수동 출석 API는 유지합니다. [관리자 출석 안내](docs/admin-attendance.md)를 따릅니다.

2026-11-27 확인된 운영 배포와 현재 main은 다른 SHA입니다. 운영 대상·승인·배포 및 복구 제한은 [운영 배포 실행서](docs/production-deployment.md)를 따릅니다. 로컬 가상 실행이나 CI 성공을 실제 인증·저장 또는 최신 운영 검증으로 표시하지 않습니다.

## 실행

Node.js 24 이상과 npm을 사용합니다 (`.nvmrc` 참고). 새 checkout에서 합성 로컬 D1을 준비합니다. 이 명령은 Cloudflare 로그인이나 실제 회원 자료를 요구하지 않습니다.

```bash
npm ci
npm run db:migrate:development
npm run db:seed:development
npm run dev
```

이미 준비한 개발 DB는 `npm run dev`로 다시 실행합니다. seed 재실행은 기존 변경을 덮어쓰지 않습니다. Vite는 브라우저와 로컬 workerd를 함께 실행하며 기본 주소는 `http://127.0.0.1:5173`입니다. 포트가 점유되면 기존 프로세스를 건드리지 말고 터미널에 표시된 주소를 확인합니다.

`/admin/suwon/members`에서 가상 회원을 조회하고 `/kiosk/suwon`에서 가상 번호를 입력할 수 있습니다. 가상 키오스크는 출석을 저장하지 않습니다. 고정 기준일·예시 번호·D1 상태 경로와 별도 Worker 실행은 [Workers 개발 안내](docs/workers-development.md), DB 접속과 지점·seed는 [D1 개발 안내](docs/database-development.md)를 따릅니다.

## 검증·빌드

```bash
npm test
npm run check
npm run test:e2e:install
npm run test:e2e
```

`npm test`는 Vitest 단위 검사입니다. `npm run check`는 서식·문서·린트·타입·단위·빌드와 로컬 통합 검사를 실행하며 E2E는 별도입니다. Playwright는 매 실행마다 격리된 가상 D1과 서버를 사용합니다. 선택 실행은 예를 들어 `npm run test:e2e -- tests/e2e/starter.spec.ts`입니다. 포트 충돌 시 `BJJ_E2E_PORT=5175 npm run test:e2e`처럼 빈 포트를 지정합니다. 명령·검증 범위와 CI의 두 shard 및 종합 결과는 [검증 기준](docs/validation.md)을 따릅니다.

`npm run build`는 SPA와 Worker를 빌드하고 개발 설정으로 Wrangler dry-run을 실행합니다. 업로드나 운영 설정 검증은 하지 않습니다. 운영 대상의 명시적 설정 dry-run과 승인 후 배포는 [운영 배포 실행서](docs/production-deployment.md)에서 별도로 다룹니다.

## 개발 명세

- [기능 명세](docs/requirements.md): 업무 규칙과 구현 범위
- [아키텍처](docs/architecture.md): 데이터·권한·API 계약과 배포 구조
- [Workers 개발 안내](docs/workers-development.md)와 [D1 개발 안내](docs/database-development.md): 로컬 개발과 가상 데이터
- [검증 기준](docs/validation.md): 검사·실제 동작·CI와 증거
- [운영 검증](docs/operational-validation.md)과 [운영 배포 실행서](docs/production-deployment.md): 남은 현장 검증과 승인된 배포 절차
- [로드맵](docs/roadmap.md)과 [로드맵 이슈 #1](https://github.com/ninezero90hy/bjj-member-manager/issues/1): 작업 상태와 근거
- [독립 리뷰 원문과 최종 상태 연결](docs/agents/code-review.md#독립-리뷰-원문과-최종-상태의-연결): reviewed HEAD·원문·실행 및 미확인 기록

작업·코드 스타일은 [AGENTS.md](AGENTS.md)와 영역별 지침을 따릅니다. 화면의 기능 설명은 `src/config/features.ts`에 있습니다.
