import { useEffect, useRef, useState } from 'react'
import type { AdminSaveConflict } from '../domain/adminSaveConflict'
import { PURCHASE_START_OVERLAP_CODE, type PurchaseInput } from '../domain/membershipPurchase'
import { AdminAuthError, requiresAdminSessionRefresh } from '../services/adminAuth'
import { ProtectedAccessRejected, ProtectedSessionRejected } from '../services/apiRequest'
import { memberManagement, type MemberProfile } from '../services/memberManagement'
import { saveMembershipPurchase } from '../services/membershipPurchase'
import { productManagement } from '../services/productManagement'
import { useAdminAuth } from './useAdminAuth'
import { handledAdminMutationRejection, useAdminMutation } from './useAdminMutation'

type Conflict = { productId: string; submittedStart?: string; startOverlaps: boolean }
type ProductList = Awaited<ReturnType<typeof productManagement.list>>
type PurchaseComparison = {
  input: Pick<
    PurchaseInput,
    | 'productId'
    | 'productVersion'
    | 'memberVersion'
    | 'periodId'
    | 'periodVersion'
    | 'expectedToday'
  >
  reportedVersionConflict: boolean
}
type ConflictReload = {
  conflict: Conflict
  comparison?: PurchaseComparison
  sessionExpectedToday?: string
}
export type PurchaseConflict = Conflict & {
  profile?: MemberProfile
  productList?: ProductList
  requestedByUser: boolean
}

function confirmsVersionChange(
  { input, reportedVersionConflict }: PurchaseComparison,
  profile?: MemberProfile,
  productList?: ProductList,
) {
  const member = profile?.member
  const memberChanged =
    member &&
    (member.version !== input.memberVersion ||
      (member.membership?.id ?? null) !== input.periodId ||
      (member.currentPeriodVersion !== undefined &&
        member.currentPeriodVersion !== input.periodVersion))
  const productChanged =
    productList &&
    productList.products.find((product) => product.id === input.productId)?.version !==
      input.productVersion
  return reportedVersionConflict || memberChanged || productChanged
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
  const [reloadRequired, setReloadRequired] = useState<ConflictReload>()
  const [reloading, setReloading] = useState(false)
  const [saveConflict, setSaveConflict] = useState<AdminSaveConflict>()
  const [dateChanged, setDateChanged] = useState(false)
  useEffect(() => () => reloadController.current?.abort(), [])

  async function reloadConflict(
    { conflict, comparison, sessionExpectedToday }: ConflictReload,
    version: number,
    signal: AbortSignal,
    requestedByUser: boolean,
  ) {
    const [detail, products] = await Promise.allSettled([
      memberManagement.find(branchId, memberId, version, signal),
      productManagement.list(branchId, version, signal),
    ])
    if (signal.aborted) return false
    if (
      [detail, products].some(
        (result) =>
          result.status === 'rejected' &&
          (result.reason instanceof ProtectedAccessRejected ||
            result.reason instanceof ProtectedSessionRejected),
      )
    )
      return comparison !== undefined
    if (
      [detail, products].some(
        (result) => result.status === 'rejected' && requiresAdminSessionRefresh(result.reason),
      )
    )
      void refreshSession()
    const profile = detail.status === 'fulfilled' ? detail.value : undefined
    const productList = products.status === 'fulfilled' ? products.value : undefined
    const reloaded = profile !== undefined && productList !== undefined
    const versionChanged = comparison && confirmsVersionChange(comparison, profile, productList)
    if (profile && sessionExpectedToday && profile.today !== sessionExpectedToday)
      setDateChanged(true)
    setReloadRequired(
      reloaded
        ? undefined
        : { conflict, comparison: versionChanged ? undefined : comparison, sessionExpectedToday },
    )
    onConflict({ ...conflict, profile, productList, requestedByUser })
    if (versionChanged) {
      setSaveConflict(reloaded ? 'changed' : 'reload-failed')
      return true
    }
    if (comparison && reloaded && profile.today !== comparison.input.expectedToday) {
      setDateChanged(true)
      return true
    }
    return comparison !== undefined && !reloaded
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
    setDateChanged(false)
    return mutation.submit(async (key, csrf, version, signal) => {
      try {
        await saveMembershipPurchase(branchId, memberId, input, key, csrf, version, signal)
      } catch (error) {
        if (!(error instanceof AdminAuthError) || error.status !== 409 || signal.aborted)
          throw error
        if (error.code === 'MEMBER_WITHDRAWN') {
          setSaveConflict('withdrawn')
          return handledAdminMutationRejection
        }
        if (error.code === 'MEMBERSHIP_PAUSED') {
          setSaveConflict('purchase-paused')
          return handledAdminMutationRejection
        }
        mutation.markDefinitiveRejection()
        const compareVersions = error.code === 'CONFLICT' || error.code === 'VERSION_CONFLICT'
        const handled = await reloadConflict(
          {
            conflict: {
              productId: input.productId,
              submittedStart: input.sessionPurchase?.startDate ?? input.startDate,
              startOverlaps: error.code === PURCHASE_START_OVERLAP_CODE,
            },
            comparison: compareVersions
              ? { input, reportedVersionConflict: error.code === 'VERSION_CONFLICT' }
              : undefined,
            sessionExpectedToday: input.sessionPurchase ? input.expectedToday : undefined,
          },
          version,
          signal,
          false,
        )
        if (handled) return handledAdminMutationRejection
        throw error
      }
    })
  }

  return {
    ...mutation,
    submit,
    reload,
    reloading,
    reloadRequired: reloadRequired !== undefined,
    saveConflict,
    dismissSaveConflict: () => setSaveConflict(undefined),
    dateChanged,
  }
}
