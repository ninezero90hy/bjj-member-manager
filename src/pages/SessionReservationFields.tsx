import { Check, CircleAlert } from 'lucide-react'
import { useId, useState } from 'react'
import { Input } from '../components/ui/input'
import { InfoNotice } from '../components/InfoNotice'
import { SelectControl } from '../components/SelectControl'
import type { SessionReservationTerm } from '../domain/membership'
import { RESERVED_SESSION_MONTHS_MAX } from '../domain/membershipPurchase'

const options = [
  { mode: 'days', label: '일수' },
  { mode: 'months', label: '개월' },
  { mode: 'fixed', label: '마지막 이용일 직접 지정' },
] as const

export const reservationStartHint =
  '현재권의 남은 횟수가 0회가 되면 예약권 시작일이 앞당겨질 수 있습니다.'

export function ReservationStart({ start, estimated }: { start: string; estimated: boolean }) {
  return (
    <div className="form-field-wide">
      <div className="purchase-reservation-start">
        <span>{estimated ? '예상 시작일' : '시작일'}</span>
        <time dateTime={start}>{start}</time>
      </div>
      {estimated && <InfoNotice className="field-hint">{reservationStartHint}</InfoNotice>}
    </div>
  )
}

export function SessionReservationFields({
  start,
  estimated,
  mode,
  value,
  daysError,
  onChange,
}: {
  start: string
  estimated: boolean
  mode: SessionReservationTerm['mode'] | undefined
  value: string
  daysError?: string
  onChange: (mode: SessionReservationTerm['mode'], value: string) => void
}) {
  const methodId = useId()
  const methodErrorId = `${methodId}-error`
  const daysErrorId = `${methodId}-days-error`
  const [methodVisited, setMethodVisited] = useState(false)
  const methodInvalid = methodVisited && !mode
  const fixedInvalid = mode === 'fixed' && !!value && value < start
  return (
    <>
      <div className="form-field-wide tw:grid tw:gap-2">
        <div id={methodId} className="tw:flex tw:flex-wrap tw:items-baseline tw:gap-2">
          <span>이용기간 설정</span>
          <span className="tw:text-xs tw:font-semibold tw:text-muted-foreground">필수</span>
        </div>
        <div>
          <div
            className="purchase-reservation-modes"
            role="group"
            aria-labelledby={methodId}
            aria-invalid={methodInvalid || undefined}
            aria-describedby={methodInvalid ? methodErrorId : undefined}
            onBlur={(event) => {
              if (!mode && !event.currentTarget.contains(event.relatedTarget))
                setMethodVisited(true)
            }}
          >
            {options.map((option) => (
              <button
                key={option.mode}
                type="button"
                aria-pressed={mode === option.mode}
                onClick={() => {
                  if (mode !== option.mode) onChange(option.mode, '')
                }}
              >
                {mode === option.mode && <Check size={14} aria-hidden="true" />}
                {option.label}
              </button>
            ))}
          </div>
          <div id={methodErrorId} aria-live="polite">
            {methodInvalid && (
              <p className="form-error purchase-reservation-method-error">
                <CircleAlert size={14} aria-hidden="true" />
                <span>이용기간 설정 방식을 선택해 주세요.</span>
              </p>
            )}
          </div>
        </div>
      </div>
      <ReservationStart start={start} estimated={estimated} />
      {mode === 'days' && (
        <div className="form-field-wide">
          <label>
            이용기간 (일)
            <Input
              type="number"
              min={1}
              step={1}
              required
              value={value}
              aria-invalid={daysError ? true : undefined}
              aria-describedby={daysError ? daysErrorId : undefined}
              onChange={(event) => onChange(mode, event.target.value)}
            />
          </label>
          <div id={daysErrorId} aria-live="polite">
            {daysError && <p className="form-error field-hint">{daysError}</p>}
          </div>
        </div>
      )}
      {mode === 'months' && (
        <label className="form-field-wide">
          이용기간 (개월)
          <SelectControl
            className="purchase-reservation-months"
            required
            value={value}
            onChange={(event) => onChange(mode, event.target.value)}
          >
            <option value="">개월을 선택해주세요</option>
            {Array.from({ length: RESERVED_SESSION_MONTHS_MAX }, (_, index) => (
              <option key={index + 1} value={index + 1}>
                {index + 1}개월
              </option>
            ))}
          </SelectControl>
        </label>
      )}
      {mode === 'fixed' && (
        <div className="form-field-wide">
          <label>
            마지막 이용일
            <Input
              type="date"
              min={start}
              required
              value={value}
              aria-invalid={fixedInvalid}
              aria-describedby="purchase-reservation-fixed-hint"
              onChange={(event) => onChange(mode, event.target.value)}
            />
          </label>
          <InfoNotice
            id="purchase-reservation-fixed-hint"
            tone={fixedInvalid ? 'error' : 'info'}
            className="field-hint"
          >
            {fixedInvalid
              ? '마지막 이용일은 예상 시작일보다 앞설 수 없습니다.'
              : '지정한 마지막 이용일은 그대로 적용됩니다.'}
          </InfoNotice>
        </div>
      )}
    </>
  )
}
