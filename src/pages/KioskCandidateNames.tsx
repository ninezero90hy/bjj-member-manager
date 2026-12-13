import { useEffect, useRef, useState, type Ref } from 'react'
import { Button } from '../components/ui/button'

const FULL_NAME_LENGTH = 7
const CANDIDATE_NAME_END_LENGTH = 3
const nameSegmenter =
  typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ko', { granularity: 'grapheme' })
    : undefined

function nameCharacters(name: string) {
  if (nameSegmenter) return Array.from(nameSegmenter.segment(name), ({ segment }) => segment)
  return Array.from(name.normalize('NFC'))
}

function CandidateName({ name }: { name: string }) {
  const characters = nameCharacters(name)
  if (characters.length <= FULL_NAME_LENGTH)
    return <span className="candidate-name kiosk-short-name">{name}</span>
  return (
    <span className="candidate-name candidate-name-split">
      <span className="candidate-name-start">
        {characters.slice(0, -CANDIDATE_NAME_END_LENGTH).join('')}
      </span>
      <span className="candidate-name-end">
        {characters.slice(-CANDIDATE_NAME_END_LENGTH).join('')}
      </span>
    </span>
  )
}

export function KioskResultName({ name }: { name: string }) {
  return (
    <span className="kiosk-result-name">
      <span
        className={
          nameCharacters(name).length <= FULL_NAME_LENGTH
            ? 'kiosk-short-name'
            : 'kiosk-result-name-text'
        }
      >
        {name}
      </span>
      <span>님</span>
    </span>
  )
}

export function KioskCandidateNames({
  candidates,
  nextAction,
  disabled = false,
  pendingIndex,
  onSelect,
  onInteraction,
}: {
  candidates: readonly { key: string; name: string }[]
  nextAction: Ref<HTMLButtonElement>
  disabled?: boolean
  pendingIndex?: number | null
  onSelect: (index: number) => void
  onInteraction?: () => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  useEffect(() => {
    const container = list.current
    if (!container) return
    const names = container.querySelectorAll<HTMLElement>('.candidate-name-start')
    const check = () =>
      setOverflowing(Array.from(names).some((name) => name.scrollWidth > name.clientWidth))
    const observer = new ResizeObserver(check)
    observer.observe(container)
    for (const name of names) observer.observe(name)
    return () => observer.disconnect()
  }, [candidates])

  return (
    <div className="kiosk-candidates" ref={list}>
      {candidates.map((candidate, index) => (
        <Button
          ref={index === 0 ? nextAction : undefined}
          variant="outline"
          className="candidate-button kiosk-next-action"
          aria-label={candidate.name + ' 선택'}
          key={candidate.key}
          disabled={disabled}
          data-selection-pending={disabled && pendingIndex === index ? true : undefined}
          onClick={() => onSelect(index)}
        >
          <CandidateName name={candidate.name} />
          <span className="candidate-action">선택</span>
        </Button>
      ))}
      {overflowing && (
        <details className="kiosk-candidate-full-names">
          <summary onClick={onInteraction}>이름 전체 보기</summary>
          <ol>
            {candidates.map(({ key, name }) => (
              <li key={key}>{name}</li>
            ))}
          </ol>
        </details>
      )}
    </div>
  )
}
