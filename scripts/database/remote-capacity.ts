import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const CAPACITY_MEMBERS_PER_BRANCH = 100
export const CAPACITY_HISTORY_RECORDS = 24
export const CAPACITY_PHONE_LAST_FOUR_OFFSET = 5000
export const CAPACITY_BRANCHES = [
  { id: 'rouge-suwon', slug: 'suwon', name: '수원점', memberPrefix: 'capacity-suwon' },
  { id: 'rouge-gwangju', slug: 'gwangju', name: '광주점', memberPrefix: 'capacity-gwangju' },
  {
    id: '10thplanet-seongnam',
    slug: 'seongnam',
    name: '성남점',
    memberPrefix: 'capacity-seongnam',
  },
  {
    id: 'capacity-fourth',
    slug: 'capacity-fourth',
    name: '가상 네번째 지점',
    memberPrefix: 'capacity-fourth',
  },
] as const

const CAPACITY_SQL_PATH = fileURLToPath(
  new URL('../../.wrangler/remote/capacity-fixture.sql', import.meta.url),
)
const TEMPLATE_MEMBER_ID = 'fixture-suwon-active'
const TEMPLATE_PERIOD_ID = `${TEMPLATE_MEMBER_ID}-period`
const TEMPLATE_PURCHASE_ID = `${TEMPLATE_MEMBER_ID}-purchase`
const TEMPLATE_PAYMENT_ID = `${TEMPLATE_PURCHASE_ID}-payment`

/** 기존 정상 가상 회원을 복사해 지점 정원과 두 페이지 분량의 구매·결제 이력을 채운다. */
function branchCapacitySql(branch: (typeof CAPACITY_BRANCHES)[number]): string {
  return `
WITH RECURSIVE member_numbers(member_number) AS (
  SELECT 1
  UNION ALL
  SELECT member_number + 1 FROM member_numbers
  WHERE member_number < ${CAPACITY_MEMBERS_PER_BRANCH}
), remaining_capacity AS MATERIALIZED (
  SELECT ${CAPACITY_MEMBERS_PER_BRANCH} - COUNT(*) AS remaining
  FROM members WHERE dojo_id = '${branch.id}'
)
INSERT INTO members (
  id, dojo_id, name, phone, phone_last4, belt, stripes, registered_date, notes,
  withdrawn_at, current_period_id, version, created_at, updated_at
)
SELECT '${branch.memberPrefix}-' || printf('%03d', member_number), '${branch.id}',
  '가상 용량 ${branch.slug} ' || printf('%03d', member_number),
  printf('0000000%04d', ${CAPACITY_PHONE_LAST_FOUR_OFFSET} + member_number),
  printf('%04d', ${CAPACITY_PHONE_LAST_FOUR_OFFSET} + member_number),
  template.belt, template.stripes, template.registered_date,
  '원격 조회 용량 측정 전용 가상 회원. 실제 회원 아님.',
  NULL, NULL, template.version, template.created_at, template.updated_at
FROM member_numbers CROSS JOIN remaining_capacity CROSS JOIN members AS template
WHERE template.id = '${TEMPLATE_MEMBER_ID}' AND member_number <= remaining;

INSERT INTO membership_periods (
  id, dojo_id, member_id, start_date, end_date, status, version, created_at, updated_at
)
SELECT member.id || '-period', member.dojo_id, member.id,
  template.start_date, template.end_date, template.status, template.version,
  template.created_at, template.updated_at
FROM members AS member CROSS JOIN membership_periods AS template
WHERE member.dojo_id = '${branch.id}' AND member.id GLOB '${branch.memberPrefix}-*'
  AND template.id = '${TEMPLATE_PERIOD_ID}';

UPDATE members SET current_period_id = id || '-period'
WHERE dojo_id = '${branch.id}' AND id GLOB '${branch.memberPrefix}-*'
  AND current_period_id IS NULL;

-- 001 회원의 반복 구매는 페이지 소비량 측정용이며 실제 연장·결제 업무를 재현하지 않는다.
WITH RECURSIVE purchase_numbers(purchase_number) AS (
  SELECT 1
  UNION ALL
  SELECT purchase_number + 1 FROM purchase_numbers
  WHERE purchase_number < ${CAPACITY_HISTORY_RECORDS}
)
INSERT INTO membership_purchases (
  id, dojo_id, member_id, period_id, product_id, product_name_snapshot,
  duration_months_snapshot, amount_krw, sales_terms_snapshot_json,
  calculated_start_date, calculated_end_date, created_by_admin_id, purchased_at, created_at
)
SELECT member.id || '-purchase-' || printf('%03d', purchase_number),
  member.dojo_id, member.id, member.current_period_id, '${branch.id}-month-1',
  template.product_name_snapshot, template.duration_months_snapshot,
  template.amount_krw, template.sales_terms_snapshot_json,
  template.calculated_start_date, template.calculated_end_date,
  template.created_by_admin_id, template.purchased_at, template.created_at
FROM members AS member CROSS JOIN purchase_numbers CROSS JOIN membership_purchases AS template
WHERE member.dojo_id = '${branch.id}' AND member.id GLOB '${branch.memberPrefix}-*'
  AND template.id = '${TEMPLATE_PURCHASE_ID}'
  AND (purchase_number = 1 OR member.id = '${branch.memberPrefix}-001');

INSERT INTO payments (
  id, dojo_id, member_id, period_id, purchase_id, amount_krw, method, paid_at,
  notes, created_by_admin_id, created_at
)
SELECT purchase.id || '-payment', purchase.dojo_id, purchase.member_id, purchase.period_id,
  purchase.id, purchase.amount_krw, template.method, template.paid_at,
  '원격 이력 페이지 측정 전용 가상 결제. 실제 결제 아님.',
  template.created_by_admin_id, template.created_at
FROM membership_purchases AS purchase CROSS JOIN payments AS template
WHERE purchase.dojo_id = '${branch.id}' AND purchase.member_id GLOB '${branch.memberPrefix}-*'
  AND template.id = '${TEMPLATE_PAYMENT_ID}';
`
}

/** 검토할 SQL만 생성한다. DB 연결·적용·초기화는 하지 않으며 기존 15명 fixture를 보존한다. */
export async function remoteCapacitySql(): Promise<string> {
  const originalFixture = await readFile(
    new URL('../../fixtures/database/development.sql', import.meta.url),
    'utf8',
  )
  return `-- 별도의 빈 원격 개발 DB에만 적용할 가상 조회 용량 측정 자료.
-- 적용자가 DB 환경·전체 업무 테이블 빈 상태와 내보내기를 먼저 확인해야 한다.
-- 기존 fixture 이후 지점별 총 100명, 전체 400명으로 추가한다. 재적용용 SQL이 아니다.
${originalFixture}

INSERT INTO dojos (id, slug, name, timezone, created_at, updated_at)
SELECT 'capacity-fourth', 'capacity-fourth', '가상 네번째 지점', timezone, created_at, updated_at
FROM dojos WHERE id = 'rouge-suwon';

INSERT INTO admin_dojo_permissions (admin_id, dojo_id, created_at)
SELECT admin_id, 'capacity-fourth', created_at
FROM admin_dojo_permissions WHERE dojo_id = 'rouge-suwon';

INSERT INTO membership_products (
  id, dojo_id, name, duration_months, price_krw, is_active, created_at, updated_at
)
SELECT replace(id, 'rouge-suwon', 'capacity-fourth'), 'capacity-fourth', name,
  duration_months, price_krw, is_active, created_at, updated_at
FROM membership_products WHERE dojo_id = 'rouge-suwon';

${CAPACITY_BRANCHES.map(branchCapacitySql).join('\n')}`
}

/** 고정된 Git 제외 경로에 SQL을 출력한다. 원격 실행 옵션과 인증 정보를 받지 않는다. */
async function writeRemoteCapacityFixture() {
  if (process.argv.length !== 2) {
    throw new Error('사용법: node scripts/database/remote-capacity.ts')
  }
  const fixtureSql = await remoteCapacitySql()
  await mkdir(dirname(CAPACITY_SQL_PATH), { recursive: true })
  await writeFile(CAPACITY_SQL_PATH, fixtureSql, 'utf8')
  console.log('원격 가상 조회 용량 SQL 생성:', CAPACITY_SQL_PATH)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeRemoteCapacityFixture()
}
