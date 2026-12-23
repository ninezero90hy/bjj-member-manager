import { useRef } from 'react'
import { ADMIN_LATEST_LOOKUP_FAILURE } from '../domain/adminSaveConflict'
import type { useAdminMutation } from '../hooks/useAdminMutation'
import { AdminSaveConflictDialog } from './AdminSaveConflictDialog'
import { AdminSaveRetryDialog } from './AdminSaveRetryDialog'
import { Button } from './ui/button'

/** 팝업 확인은 양식을 유지한다. 최신 조회는 운영자가 명시적으로 선택한다. */
export function AdminMutationFeedback({
  mutation,
  onRefresh,
  onRetrySaved,
  refreshing = false,
  refreshFailed = false,
  open = true,
}: {
  mutation: ReturnType<typeof useAdminMutation>
  onRefresh: () => void
  onRetrySaved: () => void
  refreshing?: boolean
  refreshFailed?: boolean
  open?: boolean
}) {
  const refresh = useRef<HTMLButtonElement>(null)
  if (!open) return null
  if (mutation.retryState)
    return (
      <AdminSaveRetryDialog
        state={mutation.retryState}
        onRetry={() => {
          void mutation.retry().then((saved) => {
            if (saved) onRetrySaved()
          })
        }}
      />
    )
  const error = refreshFailed ? ADMIN_LATEST_LOOKUP_FAILURE : mutation.error

  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {mutation.refreshRequired && (
        <Button
          ref={refresh}
          type="button"
          variant="outline"
          disabled={mutation.busy || refreshing}
          onClick={() => {
            void mutation.retryConflictLookup().then((needsRefresh) => {
              if (needsRefresh) onRefresh()
            })
          }}
        >
          최신 정보 다시 조회
        </Button>
      )}
      {mutation.conflict && (
        <AdminSaveConflictDialog
          conflict={mutation.conflict}
          onConfirm={() => {
            if (mutation.conflict !== 'changed' && mutation.conflict !== 'reload-failed') {
              onRefresh()
              return
            }
            mutation.dismissConflict()
            requestAnimationFrame(() => refresh.current?.focus())
          }}
        />
      )}
    </>
  )
}
