const pendingRequests = new Set<symbol>()
const subscribers = new Set<() => void>()

function publish() {
  for (const subscriber of subscribers) subscriber()
}

/** 요청 내용 없이 진행 상태만 공유하여 모든 페이지에 공통 로딩 표시를 연결한다. */
export const requestActivity = {
  getSnapshot: () => pendingRequests.size > 0,
  subscribe(listener: () => void) {
    subscribers.add(listener)
    return () => {
      subscribers.delete(listener)
    }
  },
  /** 응답 본문까지 기다리는 요청을 시작하고 완료·실패·취소 시 한 번만 해제한다. */
  start() {
    const wasIdle = pendingRequests.size === 0
    const requestId = Symbol()
    pendingRequests.add(requestId)
    if (wasIdle) publish()
    return () => {
      if (!pendingRequests.delete(requestId)) return
      if (pendingRequests.size === 0) publish()
    }
  },
}
