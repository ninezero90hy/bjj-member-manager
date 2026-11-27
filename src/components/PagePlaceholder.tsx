/** 실제 자료의 개수나 형태에 의존하지 않는 장식이다. */
export function PageSkeleton() {
  return (
    <div className="page-skeleton" aria-hidden="true">
      <span />
      <span />
      <span />
    </div>
  )
}

/** 조회 결과나 집계 숫자를 가장하지 않는 정적 본문 자리표시다. */
export function PagePlaceholder({ label }: { label: string }) {
  return (
    <div className="page-query-placeholder" aria-busy="true">
      <p role="status">{label}</p>
      <PageSkeleton />
    </div>
  )
}
