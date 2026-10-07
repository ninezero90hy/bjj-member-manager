import {
  PRODUCT_PAGE_SIZE,
  parseManagedProduct,
  parseProductInput,
  parseProductEdit,
  type ProductInput,
  type ProductEdit,
} from '../domain/productManagement'
import { AdminAuthError } from './adminAuth'

const path = (branchId: string) => `/api/admin/dojos/${encodeURIComponent(branchId)}/products`
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('상품 응답을 확인할 수 없습니다.')
  return Object.fromEntries(Object.entries(value))
}
async function request(url: string, version: number, options: RequestInit): Promise<unknown> {
  const headers = new Headers(options.headers)
  headers.set('X-Bjj-Request', '1')
  headers.set('X-Bjj-Admin-Version', String(version))
  const response = await fetch(url, {
    ...options,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const body: unknown = await response.json().catch(() => undefined)
  if (!response.ok) {
    const failure = body && typeof body === 'object' && !Array.isArray(body) ? record(body) : {}
    throw new AdminAuthError(
      typeof failure.code === 'string' ? failure.code : 'PRODUCT_REQUEST_FAILED',
      '상품 요청을 처리하지 못했습니다.',
      response.status,
    )
  }
  return body
}

/** 인증 상품 응답의 지점·페이지·상품 조건을 확인하고 저장 영수증은 확정 버전과 대조한다. */
export const productManagement = {
  async list(branchId: string, page: number, version: number, signal?: AbortSignal) {
    const result = record(await request(`${path(branchId)}?page=${page}`, version, { signal }))
    const pagination = record(result.pagination)
    if (
      result.branchId !== branchId ||
      !Array.isArray(result.products) ||
      result.products.length > PRODUCT_PAGE_SIZE ||
      pagination.page !== page ||
      pagination.pageSize !== PRODUCT_PAGE_SIZE ||
      typeof pagination.hasMore !== 'boolean'
    )
      throw new Error('상품 목록을 확인할 수 없습니다.')
    const entries: unknown[] = result.products
    const products = entries.map((product) => parseManagedProduct(product, branchId))
    if (new Set(products.map((product) => product.id)).size !== products.length)
      throw new Error('상품 목록을 확인할 수 없습니다.')
    return { products, hasMore: pagination.hasMore }
  },
  async save(
    branchId: string,
    productId: string | undefined,
    input: ProductInput | ProductEdit,
    key: string,
    csrfToken: string,
    version: number,
    signal?: AbortSignal,
  ) {
    const validated = productId ? parseProductEdit(input) : parseProductInput(input)
    const result = record(
      await request(
        `${path(branchId)}${productId ? `/${encodeURIComponent(productId)}` : ''}`,
        version,
        {
          method: productId ? 'PATCH' : 'POST',
          signal,
          headers: {
            'Content-Type': 'application/json',
            'X-CSRF-Token': csrfToken,
            'Idempotency-Key': key,
          },
          body: JSON.stringify(validated),
        },
      ),
    )
    const expectedVersion = productId ? parseProductEdit(input).version + 1 : 1
    if (
      result.branchId !== branchId ||
      typeof result.targetId !== 'string' ||
      !result.targetId ||
      (productId && result.targetId !== productId) ||
      result.version !== expectedVersion
    )
      throw new Error('상품 저장 결과를 확인할 수 없습니다.')
  },
}
