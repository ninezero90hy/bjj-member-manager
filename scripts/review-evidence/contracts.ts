export type EvidenceRepository = { owner: string; name: string }
export type EvidenceFile = {
  filename: string
  status: string
  patch?: string
  additions: number
  deletions: number
  baseContent?: string
  headContent?: string
}
export type ReviewAxis = 'standards' | 'spec'
export type ReviewReference = {
  url: string
  status: 'completed'
  unresolvedRequired: number
  disposition: string
}
export type ValidationEvidence = { executed: string[]; unverified: string }
export type FullEvidence = {
  version: 1
  mode: 'full'
  headSha: string
  requirements: string
  snapshotSha256: string
  reviews: Record<ReviewAxis, ReviewReference>
  validation: ValidationEvidence
}
export type SmallEvidence = {
  version: 1
  mode: 'small'
  headSha: string
  requirements: string
  exemption: { reason: string; scope: string[] }
  validation: ValidationEvidence
}
export type ReviewEvidence = FullEvidence | SmallEvidence
export type ReviewReport = ReviewReference & {
  version: 1
  axis: ReviewAxis
  headSha: string
  snapshotSha256: string
  report: string
}
const PLACEHOLDER =
  /^(?:TODO|TBD|N\/A|pending|placeholder|미작성|미확인|미실행|작성 예정|<.*>|\.{3}|…|-)$/i
const SHA = /^[a-f0-9]{40}$/
const SNAPSHOT = /^[a-f0-9]{64}$/
const SMALL_FILES = new Set(['README.md', 'docs/roadmap.md'])
const CONTRACT_CONTENT =
  /```|~~~|`|\/api\/|\b(?:npm|npx|node|pnpm|yarn|wrangler|git|curl|bash|python|docker|GET|POST|PUT|PATCH|DELETE|HTTP|API)\b|--[a-z]|[A-Z][A-Z0-9]+_[A-Z0-9_]+|필수|금지|허용|거절|권한|계약|검사|설정|결제|환불|한도|마이그레이션|자동|저장|고유|중복|만료|시작일|종료일/i
const MAX_SMALL_LINES = 20

/** 외부 JSON은 객체 형태와 각 필드를 확인한 뒤 업무 계약으로 좁힌다. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
/** 외부 JSON의 객체 형태만 좁히고 각 업무 필드의 검증은 호출자에게 남긴다. */
export function objectValue(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('객체 필드 필요')
  return value
}
/** 필수 텍스트의 빈 값·자리표시자를 거절할 때 사용한다. 의미의 진실성은 판정하지 않는다. */
export function meaningfulText(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.trim().length < 2 ||
    PLACEHOLDER.test(value.trim()) ||
    !/[A-Za-z0-9가-힣]/.test(value) ||
    /^(?:(?:TODO|TBD|placeholder|pending)|[\s.…<>\-_/])+$/i.test(value)
  )
    throw new Error('필수 항목 누락·자리표시자·미확인 값')
  return value.trim()
}
function texts(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error('비어 있지 않은 목록 필요')
  return value.map(meaningfulText)
}
function digest(value: unknown, pattern: RegExp): string {
  const text = meaningfulText(value)
  if (!pattern.test(text) || new Set(text).size === 1) throw new Error('유효한 SHA·해시 필요')
  return text
}
function reviewReference(value: unknown): ReviewReference {
  const reference = objectValue(value)
  if (reference.status !== 'completed') throw new Error('필수 독립 리뷰 미실행·미확인')
  if (reference.unresolvedRequired !== 0) throw new Error('해결해야 하는 리뷰 지적이 남음')
  return {
    url: meaningfulText(reference.url),
    status: 'completed',
    unresolvedRequired: 0,
    disposition: meaningfulText(reference.disposition),
  }
}

/** 이름 있는 JSON 블록만 읽으며 주변 Markdown이나 문자열을 실행하지 않는다. */
export function readBlocks(body: string, name: 'review-evidence' | 'review-report'): unknown[] {
  const pattern = new RegExp(
    `<!-- ${name}:v1 -->\\s*\u0060\u0060\u0060json\\s*([\\s\\S]*?)\\s*\u0060\u0060\u0060\\s*<!-- /${name} -->`,
    'g',
  )
  const matches = Array.from(body.matchAll(pattern))
  return matches.map((match) => JSON.parse(match[1]) as unknown)
}

/** PR의 현재 HEAD·필수 검증·리뷰 상태를 확인한다. 누락은 성공으로 대체하지 않는다. */
export function parseEvidence(body: string, headSha: string): ReviewEvidence {
  const blocks = readBlocks(body, 'review-evidence')
  if (blocks.length !== 1) throw new Error('review-evidence 블록은 정확히 하나 필요')
  const record = objectValue(blocks[0])
  if (record.version !== 1) throw new Error('지원하지 않는 증거 버전')
  const reviewedHead = digest(record.headSha, SHA)
  if (reviewedHead !== headSha) throw new Error('검토 SHA가 현재 PR HEAD와 다름')
  const validation = objectValue(record.validation)
  const shared = {
    version: 1 as const,
    headSha: reviewedHead,
    requirements: meaningfulText(record.requirements),
    validation: {
      executed: texts(validation.executed),
      unverified: meaningfulText(validation.unverified),
    },
  }
  if (record.mode === 'small') {
    const exemption = objectValue(record.exemption)
    return {
      ...shared,
      mode: 'small',
      exemption: { reason: meaningfulText(exemption.reason), scope: texts(exemption.scope) },
    }
  }
  if (record.mode !== 'full') throw new Error('full 또는 small 모드 필요')
  const reviews = objectValue(record.reviews)
  return {
    ...shared,
    mode: 'full',
    snapshotSha256: digest(record.snapshotSha256, SNAPSHOT),
    reviews: { standards: reviewReference(reviews.standards), spec: reviewReference(reviews.spec) },
  }
}

/** 원문 자체의 축·SHA·해시·필수 지적 상태를 PR 선언과 대조한다. 품질 평가는 별도다. */
export function verifyReport(body: string, axis: ReviewAxis, evidence: FullEvidence): ReviewReport {
  const reports = readBlocks(body, 'review-report')
    .map(objectValue)
    .filter((report) => report.axis === axis)
  if (reports.length !== 1) throw new Error(`${axis} 원문 블록 누락·중복`)
  const report = reports[0]
  if (
    report.version !== 1 ||
    report.headSha !== evidence.headSha ||
    report.snapshotSha256 !== evidence.snapshotSha256
  )
    throw new Error(`${axis} 원문의 HEAD·스냅샷 불일치`)
  const reference = reviewReference({ ...report, url: evidence.reviews[axis].url })
  if (reference.disposition !== evidence.reviews[axis].disposition)
    throw new Error(`${axis} 원문과 지적 처리 선언 불일치`)
  const text = meaningfulText(report.report)
  if (text.length < 20) throw new Error(`${axis} 원문 본문이 없거나 지나치게 짧음`)
  return {
    ...reference,
    version: 1,
    axis,
    headSha: evidence.headSha,
    snapshotSha256: evidence.snapshotSha256,
    report: text,
  }
}

/** 문서 전체의 코드 문맥을 보존해 patch 밖에서 시작된 fence 안의 변경도 구분한다. */
function protectedDocumentLines(content: string | undefined): string[] {
  if (content === undefined) throw new Error('전체 문서 문맥 누락: full 리뷰 필요')
  if (/^[ \t]*</m.test(content)) throw new Error('HTML 문맥은 자동 간소화하지 않음')
  const protectedLines: string[] = []
  let fence: { marker: string; length: number } | undefined
  for (const line of content.split('\n')) {
    const marker = /^[ \t]*(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      protectedLines.push(line)
      if (
        marker &&
        marker[1][0] === fence.marker &&
        marker[1].length >= fence.length &&
        !marker[2].trim()
      )
        fence = undefined
      continue
    }
    if (!marker && /`{3,}|~{3,}/.test(line)) throw new Error('복합 코드 fence 문맥: full 리뷰 필요')
    if (marker) {
      fence = { marker: marker[1][0], length: marker[1].length }
      protectedLines.push(line)
      continue
    }
    if (/^(?: {4}|\t)|`/.test(line)) protectedLines.push(line)
  }
  if (fence) throw new Error('닫히지 않은 코드 fence: full 리뷰 필요')
  return protectedLines
}

/** 자동 간소화 대상 안내 진입점인지 확인하고 다른 경로는 full로 돌린다. */
export function isSmallNoticeFile(filename: string) {
  return SMALL_FILES.has(filename)
}

/** 첫 버전은 두 안내 진입점의 명백한 산문 수정만 간소화하고 불명확한 변경은 full로 돌린다. */
export function verifySmallChange(evidence: SmallEvidence, files: EvidenceFile[]) {
  if (files.length === 0) throw new Error('변경 파일 없음')
  const declared = [...evidence.exemption.scope].sort()
  const actual = files.map((file) => file.filename).sort()
  if (JSON.stringify(declared) !== JSON.stringify(actual))
    throw new Error('간소화 확인 범위와 실제 변경 불일치')
  let changedLines = 0
  for (const file of files) {
    if (!isSmallNoticeFile(file.filename) || file.status !== 'modified' || !file.patch)
      throw new Error('간소화 불가 경로·파일 상태·diff 누락: full 리뷰 필요')
    if (
      JSON.stringify(protectedDocumentLines(file.baseContent)) !==
      JSON.stringify(protectedDocumentLines(file.headContent))
    )
      throw new Error('코드 문맥 변경: full 리뷰 필요')
    const lines = file.patch
      .split('\n')
      .filter((line) => /^[+-]/.test(line) && !/^(\+\+\+|---)/.test(line))
    if (lines.length === 0) throw new Error('변경 내용을 판정할 수 없음')
    if (
      lines.filter((line) => line.startsWith('+')).length !== file.additions ||
      lines.filter((line) => line.startsWith('-')).length !== file.deletions
    )
      throw new Error('잘린 diff: full 리뷰 필요')
    changedLines += lines.length
    if (lines.some((line) => CONTRACT_CONTENT.test(line.slice(1))))
      throw new Error('실행 명령·설정·업무 계약 가능성: full 리뷰 필요')
  }
  if (changedLines > MAX_SMALL_LINES) throw new Error('국소 문구 변경 범위 초과: full 리뷰 필요')
}
