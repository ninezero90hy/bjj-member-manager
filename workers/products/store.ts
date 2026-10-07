import type { D1Database } from '@cloudflare/workers-types'
import {
  parseProductInput,
  parseProductEdit,
  parseManagedProduct,
  PRODUCT_PAGE_SIZE,
  type ProductInput,
  type ProductEdit,
} from '../../src/domain/productManagement.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'

const PRODUCT_COLUMNS = `id, dojo_id AS branchId, name, duration_months AS durationMonths, price_krw AS price,
  is_active AS isActive, sales_terms AS salesTerms, version`
type ProductRow = {
  id: string
  branchId: string
  name: string
  durationMonths: number
  price: number
  isActive: number
  salesTerms: string
  version: number
}

/** 상품은 허용 지점에서만 읽고 변경하며 기존 구매·결제·기간 행에는 쓰지 않는다. */
export function createProductStore(database: D1Database) {
  async function save(
    actor: MemberActor,
    dojoId: string,
    productId: string,
    input: ProductInput | ProductEdit,
    key: string,
    now: string,
    creating: boolean,
  ) {
    const validated = creating ? parseProductInput(input) : parseProductEdit(input)
    const version = creating ? 0 : parseProductEdit(input).version
    const operation = creating ? 'product_create' : 'product_edit'
    const condition = creating
      ? { sql: '1', bindings: [] }
      : {
          sql: 'EXISTS (SELECT 1 FROM membership_products WHERE dojo_id = ? AND id = ? AND version = ?)',
          bindings: [dojoId, productId, version],
        }
    const after = JSON.stringify({ ...validated, version: version + 1 })
    return commitBusinessMutation(
      database,
      actor,
      dojoId,
      key,
      now,
      operation,
      { productId, ...validated },
      { branchId: dojoId, targetId: productId, version: version + 1 },
      condition,
      (operationId) => {
        const audit = database
          .prepare(
            `INSERT INTO audit_logs
          (id, dojo_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, created_at)
          SELECT ?, ?, ?, ?, 'product', ?, ${creating ? 'NULL' : "(SELECT json_object('name', name, 'durationMonths', duration_months, 'price', price_krw, 'isActive', is_active, 'salesTerms', sales_terms, 'version', version) FROM membership_products WHERE dojo_id = ? AND id = ?)"}, ?, ?
          WHERE ${OWN_MUTATION}`,
          )
          .bind(
            operationId,
            dojoId,
            actor.adminId,
            operation,
            productId,
            ...(creating ? [] : [dojoId, productId]),
            after,
            now,
            operationId,
          )
        if (creating)
          return [
            audit,
            database
              .prepare(
                `INSERT INTO membership_products
          (id, dojo_id, name, duration_months, price_krw, is_active, sales_terms, created_at, updated_at)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                productId,
                dojoId,
                validated.name,
                validated.durationMonths,
                validated.price,
                Number(validated.isActive),
                validated.salesTerms,
                now,
                now,
                operationId,
              ),
          ]
        return [
          audit,
          database
            .prepare(
              `UPDATE membership_products SET name = ?, duration_months = ?, price_krw = ?, is_active = ?, sales_terms = ?, version = version + 1, updated_at = ?
          WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              validated.name,
              validated.durationMonths,
              validated.price,
              Number(validated.isActive),
              validated.salesTerms,
              now,
              dojoId,
              productId,
              version,
              operationId,
            ),
        ]
      },
    )
  }
  return {
    async list(actor: MemberActor, dojoId: string, page: number, now: string) {
      const session = database.withSession('first-primary')
      const authority = [
        dojoId,
        actor.adminId,
        actor.version,
        await credentialHash(actor.credential),
        now,
      ]
      const results = await session.batch<ProductRow | { allowed: number }>([
        session.prepare(`SELECT ${CURRENT_MEMBER_ACTOR} AS allowed`).bind(...authority),
        session
          .prepare(
            `SELECT ${PRODUCT_COLUMNS} FROM membership_products WHERE dojo_id = ? AND ${CURRENT_MEMBER_ACTOR} ORDER BY name, id LIMIT ? OFFSET ?`,
          )
          .bind(dojoId, ...authority, PRODUCT_PAGE_SIZE + 1, (page - 1) * PRODUCT_PAGE_SIZE),
      ])
      const access = results[0].results[0]
      if (!access || !('allowed' in access) || access.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 상품 조회 권한이 없습니다.', 403)
      const products = results[1].results.slice(0, PRODUCT_PAGE_SIZE).map((row) => {
        if ('allowed' in row) throw new Error('상품 응답을 확인할 수 없습니다.')
        if (row.isActive !== 0 && row.isActive !== 1)
          throw new Error('상품 판매 상태를 확인할 수 없습니다.')
        return parseManagedProduct({ ...row, isActive: row.isActive === 1 }, dojoId)
      })
      return {
        branchId: dojoId,
        products,
        pagination: {
          page,
          pageSize: PRODUCT_PAGE_SIZE,
          hasMore: results[1].results.length > PRODUCT_PAGE_SIZE,
        },
      }
    },
    async create(
      actor: MemberActor,
      dojoId: string,
      input: ProductInput,
      key: string,
      now: string,
    ) {
      const productId = await credentialHash(`product:${actor.adminId}:${key}`)
      return save(actor, dojoId, productId, input, key, now, true)
    },
    edit: (
      actor: MemberActor,
      dojoId: string,
      productId: string,
      input: ProductEdit,
      key: string,
      now: string,
    ) => save(actor, dojoId, productId, input, key, now, false),
  }
}
