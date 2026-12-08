import type { D1Database } from '@cloudflare/workers-types'
import {
  parseProductInput,
  parseProductEdit,
  parseManagedProduct,
  type ProductInput,
} from '../../src/domain/productManagement.ts'
import { UNLIMITED_WEEKLY_ATTENDANCE_DAYS } from '../../src/domain/membershipProductTerms.ts'
import { AuthError, credentialHash } from '../auth/http.ts'
import { CURRENT_MEMBER_ACTOR, type MemberActor } from '../members/registration.ts'
import { commitBusinessMutation, OWN_MUTATION } from '../business/mutation.ts'

const PRODUCT_COLUMNS = `id, dojo_id AS branchId, name, duration_months AS durationMonths,
  is_active AS isActive, sales_terms AS salesTerms, version, membership_type AS type,
  weekly_attendance_days AS weeklyAttendanceDays, total_sessions AS totalSessions`
type ProductRow = {
  id: string
  branchId: string
  name: string
  durationMonths: number | null
  type: string
  weeklyAttendanceDays: number | null
  totalSessions: number | null
  isActive: number
  salesTerms: string
  version: number
}

function usesLegacyTerms(input: unknown) {
  return input !== null && typeof input === 'object' && !('type' in input)
}

/** 상품은 허용 지점에서만 읽고 변경하며 기존 구매·결제·기간 행에는 쓰지 않는다. */
export function createProductStore(database: D1Database) {
  async function save(
    actor: MemberActor,
    dojoId: string,
    productId: string,
    validated: ProductInput,
    key: string,
    now: string,
    legacy: boolean,
    version = 0,
  ) {
    const creating = version === 0
    const operation = creating ? 'product_create' : 'product_edit'
    const condition = creating
      ? { sql: '1', bindings: [] }
      : {
          sql: `EXISTS (SELECT 1 FROM membership_products WHERE dojo_id = ? AND id = ? AND version = ?${legacy ? " AND membership_type = 'months' AND weekly_attendance_days = ?" : ''})`,
          bindings: [
            dojoId,
            productId,
            version,
            ...(legacy ? [UNLIMITED_WEEKLY_ATTENDANCE_DAYS] : []),
          ],
        }
    const after = JSON.stringify({ ...validated, version: version + 1 })
    const legacyPayload =
      validated.type === 'months'
        ? {
            name: validated.name,
            durationMonths: validated.durationMonths,
            isActive: validated.isActive,
            salesTerms: validated.salesTerms,
            ...(!creating ? { version } : {}),
          }
        : validated
    const durationMonths = validated.type === 'months' ? validated.durationMonths : null
    const weeklyAttendanceDays = validated.type === 'months' ? validated.weeklyAttendanceDays : null
    const totalSessions = validated.type === 'sessions' ? validated.totalSessions : null
    return commitBusinessMutation(
      database,
      actor,
      dojoId,
      key,
      now,
      operation,
      {
        productId,
        ...(legacy ? legacyPayload : { ...validated, ...(!creating ? { version } : {}) }),
      },
      { branchId: dojoId, targetId: productId, version: version + 1 },
      condition,
      (operationId) => {
        const audit = database
          .prepare(
            `INSERT INTO audit_logs
          (id, dojo_id, actor_admin_id, operation, target_type, target_id, before_json, after_json, created_at)
          SELECT ?, ?, ?, ?, 'product', ?, ${creating ? 'NULL' : "(SELECT json_object('name', name, 'durationMonths', duration_months, 'type', membership_type, 'weeklyAttendanceDays', weekly_attendance_days, 'totalSessions', total_sessions, 'isActive', is_active, 'salesTerms', sales_terms, 'version', version) FROM membership_products WHERE dojo_id = ? AND id = ?)"}, ?, ?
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
          (id, dojo_id, name, duration_months, is_active, sales_terms, created_at, updated_at, membership_type, weekly_attendance_days, total_sessions)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${OWN_MUTATION}`,
              )
              .bind(
                productId,
                dojoId,
                validated.name,
                durationMonths,
                Number(validated.isActive),
                validated.salesTerms,
                now,
                now,
                validated.type,
                weeklyAttendanceDays,
                totalSessions,
                operationId,
              ),
          ]
        return [
          audit,
          database
            .prepare(
              `UPDATE membership_products SET name = ?, duration_months = ?, is_active = ?, sales_terms = ?, membership_type = ?, weekly_attendance_days = ?, total_sessions = ?, version = version + 1, updated_at = ?
          WHERE dojo_id = ? AND id = ? AND version = ? AND ${OWN_MUTATION}`,
            )
            .bind(
              validated.name,
              durationMonths,
              Number(validated.isActive),
              validated.salesTerms,
              validated.type,
              weeklyAttendanceDays,
              totalSessions,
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
    async list(actor: MemberActor, dojoId: string, now: string) {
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
            `SELECT ${PRODUCT_COLUMNS} FROM membership_products WHERE dojo_id = ? AND ${CURRENT_MEMBER_ACTOR} ORDER BY name, id`,
          )
          .bind(dojoId, ...authority),
      ])
      if (results.some((result) => !result.success)) throw new Error('상품 조회 실패')
      const access = results[0].results[0]
      if (!access || !('allowed' in access) || access.allowed !== 1)
        throw new AuthError('FORBIDDEN', '현재 상품 조회 권한이 없습니다.', 403)
      const products = results[1].results.map((row) => {
        if ('allowed' in row) throw new Error('상품 응답을 확인할 수 없습니다.')
        if (row.isActive !== 0 && row.isActive !== 1)
          throw new Error('상품 판매 상태를 확인할 수 없습니다.')
        const { type, durationMonths, weeklyAttendanceDays, totalSessions, ...common } = row
        const terms =
          type === 'months'
            ? { type, durationMonths, weeklyAttendanceDays }
            : { type, totalSessions }
        return parseManagedProduct({ ...common, ...terms, isActive: row.isActive === 1 }, dojoId)
      })
      return {
        branchId: dojoId,
        products,
      }
    },
    async create(actor: MemberActor, dojoId: string, input: unknown, key: string, now: string) {
      const validated = parseProductInput(input)
      const productId = await credentialHash(`product:${actor.adminId}:${key}`)
      return save(actor, dojoId, productId, validated, key, now, usesLegacyTerms(input))
    },
    edit(
      actor: MemberActor,
      dojoId: string,
      productId: string,
      input: unknown,
      key: string,
      now: string,
    ) {
      const { version, ...validated } = parseProductEdit(input)
      return save(actor, dojoId, productId, validated, key, now, usesLegacyTerms(input), version)
    },
  }
}
