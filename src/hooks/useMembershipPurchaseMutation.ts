import { useEffect, useRef, useState } from 'react'
import { PURCHASE_START_OVERLAP_CODE, type PurchaseInput } from '../domain/membershipPurchase'
import { AdminAuthError, requiresAdminSessionRefresh } from '../services/adminAuth'
import { memberManagement, type MemberProfile } from '../services/memberManagement'
import { saveMembershipPurchase } from '../services/membershipPurchase'
import { productManagement } from '../services/productManagement'
import { useAdminAuth } from './useAdminAuth'
import { useAdminMutation } from './useAdminMutation'

type Conflict = { productId: string; submittedStart?: string; startOverlaps: boolean }
export type PurchaseConflict = Conflict & {
  profile?: MemberProfile
  productList?: Awaited<ReturnType<typeof productManagement.list>>
  requestedByUser: boolean
}

/** 확정된 구매 충돌만 재조회하며, 미확정 저장은 원래 입력과 키로 재확인한다. */
export function useMembershipPurchaseMutation(
  branchId: string,
  memberId: string,
  onConflict: (conflict: PurchaseConflict) => void,
) {
  const mutation = useAdminMutation()
  const { session, refreshSession } = useAdminAuth()
  const reloadController = useRef<AbortController | undefined>(undefined)
  const [reloadRequired, setReloadRequired] = useState<Conflict>()
  const [reloading, setReloading] = useState(false)
  useEffect(() => () => reloadController.current?.abort(), [])

  async function reloadConflict(
    conflict: Conflict,
    version: number,
    signal: AbortSignal,
    requestedByUser: boolean,
  ) {
    const [detail, products] = await Promise.allSettled([
      memberManagement.find(branchId, memberId, version, signal),
      productManagement.list(branchId, version, signal),
    ])
    if (signal.aborted) return
    if (
      [detail, products].some(
        (result) => result.status === 'rejected' && requiresAdminSessionRefresh(result.reason),
      )
    )
      void refreshSession()
    const profile = detail.status === 'fulfilled' ? detail.value : undefined
    const productList = products.status === 'fulfilled' ? products.value : undefined
    setReloadRequired(profile && productList ? undefined : conflict)
    onConflict({ ...conflict, profile, productList, requestedByUser })
  }

  async function reload() {
    if (!reloadRequired || !session || reloadController.current) return
    const controller = new AbortController()
    reloadController.current = controller
    setReloading(true)
    try {
      await reloadConflict(reloadRequired, session.admin.version, controller.signal, true)
    } finally {
      if (!controller.signal.aborted) setReloading(false)
      reloadController.current = undefined
    }
  }

  function submit(input?: PurchaseInput) {
    if (!input) return mutation.submit()
    return mutation.submit(async (key, csrf, version, signal) => {
      try {
        await saveMembershipPurchase(branchId, memberId, input, key, csrf, version, signal)
      } catch (error) {
        if (error instanceof AdminAuthError && error.status === 409 && !signal.aborted)
          await reloadConflict(
            {
              productId: input.productId,
              submittedStart: input.sessionPurchase?.startDate ?? input.startDate,
              startOverlaps: error.code === PURCHASE_START_OVERLAP_CODE,
            },
            version,
            signal,
            false,
          )
        throw error
      }
    })
  }

  return { ...mutation, submit, reload, reloading, reloadRequired: reloadRequired !== undefined }
}
