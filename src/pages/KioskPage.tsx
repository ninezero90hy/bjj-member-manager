import { InfoNotice } from '../components/InfoNotice'
import { Button } from '../components/ui/button'
import { Card } from '../components/ui/card'
import { adminAuth } from '../services/adminAuth'
import { KioskConnection } from './KioskConnection'
import { useKioskActionFocus } from '../hooks/useKioskActionFocus'
import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Delete, RotateCcw } from 'lucide-react'
import { branches, findBranch } from '../config/branches'
import type { Branch } from '../config/branches'
import { NotFoundPage } from './ProjectPages'
import { Link, useParams } from 'react-router'
import { BrandMark } from '../components/BrandMark'
import { Badge } from '../components/ui/badge'
import { statusLabels } from '../config/statusLabels'
import { hasIndistinguishableKioskNames } from '../domain/kioskLookup'
import { daysUntil, getMembershipStatus } from '../domain/membership'
import { memberRepository } from '../services/memberRepository'
import type { KioskMember } from '../services/memberRepository'
import { KioskCandidateNames, KioskResultName } from './KioskCandidateNames'

const KIOSK_SAMPLE_HINTS: Readonly<Record<string, string>> = {
  suwon: '샘플 번호: 1004 / 중복 회원: 1001 / 환불: 1007',
  gwangju: '샘플 번호: 1001',
  seongnam: '샘플 번호: 3001',
}

export function KioskPage() {
  const [mode, setMode] = useState<'loading' | 'preview' | 'device'>('loading')
  useEffect(() => {
    const controller = new AbortController()
    void adminAuth.configuration(controller.signal).then(
      (configuration) => {
        if (!controller.signal.aborted)
          setMode(!configuration.enabled && configuration.previewEnabled ? 'preview' : 'device')
      },
      () => {
        if (!controller.signal.aborted) setMode('device')
      },
    )
    return () => controller.abort()
  }, [])
  const { branchSlug } = useParams()
  const branch = findBranch(branchSlug)
  if (!branch) return <NotFoundPage />
  if (mode === 'loading')
    return (
      <main className="kiosk-page" data-kiosk-surface="true">
        <Card asChild>
          <section className="kiosk-card">
            <p className="kiosk-instruction" role="status">
              기기 설정을 확인하는 중입니다.
            </p>
          </section>
        </Card>
      </main>
    )
  if (mode !== 'preview') return <KioskConnection key={branch.id} branch={branch} />
  return <BranchKiosk key={branch.id} branch={branch} />
}

export function KioskBranchesPage() {
  return (
    <main className="kiosk-page" data-kiosk-surface="true">
      <Card asChild>
        <section className="kiosk-card">
          <h1>이용 지점을 선택해주세요</h1>
          <div className="kiosk-candidates">
            {branches.map((branch) => (
              <Button asChild variant="outline" key={branch.id}>
                <Link className="button button-outline" to={`/kiosk/${branch.slug}`}>
                  {branch.name}
                </Link>
              </Button>
            ))}
          </div>
        </section>
      </Card>
    </main>
  )
}

function BranchKiosk({ branch }: { branch: Branch }) {
  const [digits, setDigits] = useState('')
  const [lastDigit, setLastDigit] = useState<string | null>(null)
  const [matches, setMatches] = useState<KioskMember[] | null>(null)
  const [selected, setSelected] = useState<KioskMember | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const requestId = useRef(0)
  const requestController = useRef<AbortController | null>(null)
  const ambiguous =
    matches && hasIndistinguishableKioskNames(matches.map((member) => member.displayName))
  const stage = (() => {
    if (selected) return '회원권 조회 결과'
    if (ambiguous) return '안내 데스크에 확인해주세요'
    if (matches?.length) return '본인을 선택해주세요'
    if (matches) return '회원을 찾을 수 없습니다'
    return '출석 · 회원권 확인'
  })()
  const nextAction = useKioskActionFocus<HTMLButtonElement>(stage, !loading)
  const reset = () => {
    requestController.current?.abort()
    requestId.current += 1
    setDigits('')
    setLastDigit(null)
    setMatches(null)
    setSelected(null)
    setError('')
    setLoading(false)
  }

  useEffect(() => {
    if (!selected) return
    const timer = setTimeout(() => {
      requestController.current?.abort()
      requestId.current += 1
      setDigits('')
      setLastDigit(null)
      setMatches(null)
      setSelected(null)
      setError('')
      setLoading(false)
    }, 5000)
    return () => clearTimeout(timer)
  }, [selected])

  useEffect(() => {
    if (selected || loading || (!digits && !matches)) return
    const timer = setTimeout(() => {
      requestController.current?.abort()
      requestId.current += 1
      setDigits('')
      setLastDigit(null)
      setMatches(null)
      setSelected(null)
      setError('')
      setLoading(false)
    }, 30000)
    return () => clearTimeout(timer)
  }, [digits, matches, selected, loading])

  useEffect(
    () => () => {
      requestController.current?.abort()
      requestId.current += 1
    },
    [],
  )

  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || matches || loading) return
      if (/^\d$/.test(event.key)) {
        if (digits.length < 4) setLastDigit(event.key)
        setDigits((value) => (value.length < 4 ? value + event.key : value))
      }
      if (event.key === 'Backspace') {
        event.preventDefault()
        setLastDigit(null)
        setDigits((value) => value.slice(0, -1))
      }
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [matches, loading, digits])

  const lookup = async () => {
    requestController.current?.abort()
    const controller = new AbortController()
    requestController.current = controller
    const currentRequest = ++requestId.current
    setLoading(true)
    setError('')
    try {
      const results = await memberRepository.lookupForKiosk(branch.id, digits, controller.signal)
      if (controller.signal.aborted || currentRequest !== requestId.current) return
      setLastDigit(null)
      setMatches(results)
      if (results.length === 1) setSelected(results[0])
    } catch {
      if (!controller.signal.aborted && currentRequest === requestId.current)
        setError('회원 정보를 확인하지 못했습니다. 다시 시도해주세요.')
    } finally {
      if (!controller.signal.aborted && currentRequest === requestId.current) setLoading(false)
    }
  }

  const selectedStatus = selected ? getMembershipStatus(selected, selected.today) : null
  function renderKioskContent() {
    if (selected && selectedStatus)
      return (
        <div className="kiosk-result">
          <h1 aria-label={selected.displayName + '님'}>
            <KioskResultName name={selected.displayName} />
          </h1>
          <p className="kiosk-instruction">회원권 정보를 확인해주세요.</p>
          <Badge className={`status-badge status-${selectedStatus}`}>
            {statusLabels[selectedStatus]}
          </Badge>
          <dl className="detail-list">
            <div>
              <dt>회원권</dt>
              <dd>
                {selected.membership
                  ? (selected.membership.productName ?? '구매 상품 정보 없음')
                  : '등록된 회원권 없음'}
              </dd>
            </div>
            <div>
              <dt>마지막 이용일</dt>
              <dd>{selected.membership?.endDate ?? '—'}</dd>
            </div>
            {selectedStatus === 'active' && selected.membership && (
              <div>
                <dt>남은 기간</dt>
                <dd>
                  {daysUntil(selected.membership.endDate, selected.today) + 1}일 · 종료일 포함
                </dd>
              </div>
            )}
          </dl>
          {selectedStatus !== 'active' && (
            <InfoNotice className="kiosk-notice" tone="warning">
              이용 상태는 안내 데스크에 문의해주세요.
            </InfoNotice>
          )}
          <InfoNotice className="kiosk-notice">
            조회 미리보기입니다. 출석 기록은 저장되지 않습니다.
          </InfoNotice>
          <Button
            ref={nextAction}
            variant="outline"
            className="button button-outline kiosk-reset kiosk-next-action"
            onClick={reset}
          >
            다시 입력
            <RotateCcw size={16} aria-hidden="true" />
          </Button>
          <InfoNotice className="kiosk-notice">5초 후 처음 화면으로 돌아갑니다.</InfoNotice>
        </div>
      )
    if (matches)
      return (
        <div className="kiosk-selection">
          <h1>{stage}</h1>
          <p className="kiosk-instruction">
            {(() => {
              if (ambiguous) return '같은 이름의 회원이 있어 관리자의 확인이 필요합니다.'
              if (matches.length) return '같은 번호로 등록된 회원이 있습니다.'
              return '입력한 번호를 확인하거나 안내 데스크에 문의해주세요.'
            })()}
          </p>
          <KioskCandidateNames
            candidates={
              ambiguous
                ? []
                : matches.map(({ id, displayName }) => ({ key: id, name: displayName }))
            }
            nextAction={nextAction}
            onSelect={(index) => setSelected(matches[index])}
          />
          <Button
            ref={ambiguous || matches.length === 0 ? nextAction : undefined}
            variant="outline"
            className="button button-outline kiosk-reset kiosk-next-action"
            onClick={reset}
          >
            <ArrowLeft size={16} aria-hidden="true" />
            다시 입력
          </Button>
        </div>
      )
    return (
      <>
        <h1>출석 · 회원권 확인</h1>
        <p className="kiosk-instruction">휴대폰 번호 뒤 4자리를 입력해주세요.</p>
        <InfoNotice className="kiosk-notice">가상 미리보기 · 출석은 저장되지 않습니다.</InfoNotice>
        <div className="digit-slots" aria-label={`4자리 중 ${digits.length}자리 입력됨`}>
          {[0, 1, 2, 3].map((index) => (
            <span key={index} className={digits[index] ? 'filled' : ''}>
              {digits[index] ?? '—'}
            </span>
          ))}
        </div>
        <div className="keypad">
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => (
            <Button
              key={digit}
              variant="outline"
              data-last-digit={lastDigit === String(digit) || undefined}
              ref={digit === 1 ? nextAction : undefined}
              disabled={loading || digits.length === 4}
              aria-label={`숫자 ${digit}`}
              onClick={() => {
                setLastDigit(String(digit))
                setDigits((value) => value + digit)
              }}
            >
              {digit}
            </Button>
          ))}
          <Button
            variant="outline"
            className="secondary-key keypad-clear"
            onClick={reset}
            disabled={loading || !digits}
          >
            <RotateCcw size={18} aria-hidden="true" />
            전체 삭제
          </Button>
          <Button
            disabled={loading || digits.length === 4}
            aria-label="숫자 0"
            variant="outline"
            data-last-digit={lastDigit === '0' || undefined}
            onClick={() => {
              setLastDigit('0')
              setDigits((value) => value + '0')
            }}
          >
            0
          </Button>
          <Button
            variant="outline"
            className="secondary-key keypad-backspace"
            disabled={loading || !digits}
            aria-label="마지막 숫자 지우기"
            onClick={() => {
              setLastDigit(null)
              setDigits((value) => value.slice(0, -1))
            }}
          >
            <Delete size={22} aria-hidden="true" />
            삭제
          </Button>
        </div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <Button
          className="button button-primary kiosk-submit"
          disabled={digits.length !== 4 || loading}
          onClick={lookup}
        >
          {loading ? '확인 중…' : '회원 확인'}
        </Button>
        <InfoNotice className="kiosk-notice">
          {KIOSK_SAMPLE_HINTS[branch.slug] ?? '이 지점에는 가상 회원이 없습니다.'}
        </InfoNotice>
      </>
    )
  }

  return (
    <main className="kiosk-page" data-kiosk-surface="true">
      <header className="kiosk-header">
        <Link to={`/admin/${branch.slug}`} className="brand kiosk-brand">
          <BrandMark size={38} />
          <span>MAT · {branch.name}</span>
        </Link>
        <span className="preview-tag">화면 미리보기</span>
      </header>
      <Card asChild>
        <section className="kiosk-card">
          <p className="sr-only" role="status">
            {!matches && digits.length > 0 ? `4자리 중 ${digits.length}자리 입력됨` : stage}
          </p>
          {renderKioskContent()}
        </section>
      </Card>
      <footer className="kiosk-footer">
        <p>이용에 문제가 있다면 안내 데스크에 문의해주세요.</p>
        <Link to={`/admin/${branch.slug}`}>관리자 화면으로 돌아가기</Link>
      </footer>
    </main>
  )
}
