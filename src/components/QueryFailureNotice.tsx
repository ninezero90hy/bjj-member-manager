import { CircleAlert } from 'lucide-react'
import { Alert } from './ui/alert'
import { Button } from './ui/button'

export function QueryFailureNotice({
  message,
  detail = '선택한 조건으로 다시 조회할 수 있습니다.',
  pending,
  disabled,
  onRetry,
}: {
  message: string
  detail?: string
  pending: boolean
  disabled?: boolean
  onRetry: () => void
}) {
  return (
    <Alert variant="destructive" className="query-failure-notice">
      <div className="query-failure-copy">
        <CircleAlert size={17} aria-hidden="true" />
        <div>
          <p>{message}</p>
          <p className="query-failure-detail">{detail}</p>
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="lg"
        disabled={disabled || pending}
        onClick={onRetry}
      >
        {pending ? '조회 중…' : '다시 조회'}
      </Button>
    </Alert>
  )
}
