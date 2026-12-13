import type { ManagedProduct } from '../domain/productManagement'
import { productManagement } from '../services/productManagement'
import { useAdminMutation } from './useAdminMutation'

export function useProductAdminMutation(branchId: string, product: ManagedProduct | undefined) {
  return useAdminMutation(
    product &&
      (async (version, signal) => {
        const { products } = await productManagement.list(branchId, version, signal)
        return products.find(({ id }) => id === product.id)?.version !== product.version
      }),
  )
}
