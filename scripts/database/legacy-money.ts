import { readdir, readFile } from 'node:fs/promises'
import { unstable_splitSqlQuery } from 'wrangler'

export const MONEY_REMOVAL_MIGRATION = '0010_remove_financial_records.sql'
export const LEGACY_PURCHASE_ID = 'fixture-suwon-active-purchase'
export const LEGACY_PURCHASE_NOTES = [
  '가상 수기 결제 기록. 실제 결제 아님.',
  '  구매 메모 원문\n가상 99000원  ',
  '',
  '마지막 구매 메모',
]

/** 과거 dump 전환 검사만 구스키마와 고정 가상 원문을 사용한다. */
export async function legacyMigrationSources() {
  const directory = new URL('../../migrations/', import.meta.url)
  const names = (await readdir(directory))
    .filter((name) => name.endsWith('.sql') && name < MONEY_REMOVAL_MIGRATION)
    .sort()
  return Promise.all(
    names.map(async (name) => ({ name, sql: await readFile(new URL(name, directory), 'utf8') })),
  )
}

/** 모든 지점의 구조화 금액·감사와 다중 결제 메모·기존 멱등 영수증을 재현하는 가상 SQL이다. */
export async function legacyMoneyStatements() {
  const fixture = await readFile(
    new URL('../../fixtures/database/legacy-money.sql', import.meta.url),
    'utf8',
  )
  const notes = LEGACY_PURCHASE_NOTES.slice(1).map((note, index) => {
    const quoted = note.replaceAll("'", "''")
    return `INSERT INTO payments (id,dojo_id,member_id,period_id,purchase_id,amount_krw,method,paid_at,notes,created_by_admin_id,created_at)
      SELECT 'legacy-note-${index}',dojo_id,member_id,period_id,id,765432,'card','2026-10-05T00:00:00.000Z','${quoted}',created_by_admin_id,'2026-10-05T00:00:00.000Z'
      FROM membership_purchases WHERE id='${LEGACY_PURCHASE_ID}';`
  })
  return unstable_splitSqlQuery(`${fixture}
    ${notes.join('\n')}
    UPDATE membership_purchases SET sales_terms_snapshot_json=json_set(sales_terms_snapshot_json,'$.priceKrw',765432);
    INSERT INTO audit_logs(id,dojo_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
      SELECT 'legacy-product-'||id,dojo_id,'fixture-admin','product_edit','product',id,
        json_object('price',765432,'name',name,'version',1),
        json_object('price',123456,'name',name,'version',2),'가상 상품 변경 원문',created_at
      FROM membership_products;
    INSERT INTO audit_logs(id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,reason,created_at)
      SELECT 'legacy-refund-'||id,dojo_id,member_id,'fixture-admin','membership_refund','membership_period',period_id,
        json_object('status','active'),json_object('amount',amount_krw,'refundDate',refund_date,'refundId',id,'status','refunded'),reason,created_at
      FROM membership_refunds;
    INSERT INTO audit_logs(id,dojo_id,member_id,actor_admin_id,operation,target_type,target_id,before_json,after_json,created_at)
      SELECT 'legacy-purchase-'||id,dojo_id,member_id,'fixture-admin','membership_purchase','membership_period',period_id,
        NULL,json_object('purchaseId',id,'paymentId',id||'-payment','startDate',calculated_start_date,'endDate',calculated_end_date),created_at
      FROM membership_purchases;
    INSERT INTO idempotency_requests(id,dojo_id,requester_admin_id,idempotency_key,request_hash,response_status,response_json,created_at,expires_at)
      SELECT id,dojo_id,'fixture-admin',id,'legacy-opaque-hash-'||id,200,
        json_object('branchId',dojo_id,'targetId',target_id,'version',2),created_at,'2027-01-01T00:00:00.000Z'
      FROM audit_logs WHERE id GLOB 'legacy-*';`)
}
