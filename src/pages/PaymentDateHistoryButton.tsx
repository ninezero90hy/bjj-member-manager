import { ArrowRight } from 'lucide-react'
import { useRef, useState } from 'react'
import { AdminActionDialog, PortalAdminActionDialogs } from '../components/AdminActionDialog'
import { Button } from '../components/ui/button'
import { formatKoreanDateTime } from '../domain/dateTime'
import type { PaymentDateChange } from '../domain/types'

export function PaymentDateHistoryButton({ changes }: { changes: PaymentDateChange[] }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  function close() {
    setOpen(false)
    requestAnimationFrame(() => trigger.current?.focus({ preventScroll: true }))
  }

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="outline"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        정정 이력 보기
      </Button>
      {open && (
        <PortalAdminActionDialogs>
          <AdminActionDialog open title="결제일 정정 이력" closeDisabled={false} onClose={close}>
            <ol
              className="payment-date-history"
              role="list"
              aria-label="결제일 정정 기록"
              tabIndex={0}
            >
              {changes.map((change) => (
                <li key={change.sequence}>
                  <div className="payment-date-history-dates">
                    <dl>
                      <dt>정정 전</dt>
                      <dd>{change.beforeDate ?? '미확인'}</dd>
                    </dl>
                    <ArrowRight size={16} aria-hidden="true" />
                    <dl>
                      <dt>정정 후</dt>
                      <dd>{change.afterDate}</dd>
                    </dl>
                  </div>
                  <dl className="payment-date-history-reason">
                    <dt>정정 사유</dt>
                    <dd>{change.reason}</dd>
                  </dl>
                  <dl className="payment-date-history-recording">
                    <div>
                      <dt>처리 관리자</dt>
                      <dd title={change.recordedById}>{change.recordedBy}</dd>
                    </div>
                    <div>
                      <dt>처리 시각</dt>
                      <dd>{formatKoreanDateTime(change.recordedAt)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
            <div className="admin-action-footer">
              <Button size="lg" type="button" onClick={close}>
                닫기
              </Button>
            </div>
          </AdminActionDialog>
        </PortalAdminActionDialogs>
      )}
    </>
  )
}
