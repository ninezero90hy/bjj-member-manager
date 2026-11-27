const STORAGE_PREFIX = 'bjj.admin.logout.pending.'
const LOCK_NAME = 'bjj.admin.cookie-change'
const GENERATION_KEY = 'bjj.admin.cookie-generation'
const GUARD_KEY = 'bjj.admin.logout.guard'
const PROBE_KEY = 'bjj.admin.logout.storage-probe'
const REVOKED_KEY = 'bjj.admin.logout.last-revoked'
const FALLBACK_COOKIE = 'bjj_logout_pending'
const FALLBACK_LIFETIME_SECONDS = 8 * 60 * 60
const RESERVED_LENGTH = 128
const EMPTY_GUARD = 'clear'.padEnd(RESERVED_LENGTH, ' ')
const LEGACY_PROBE_VALUE = 'reserved'.padEnd(RESERVED_LENGTH, ' ')

type Barrier = 'clear' | 'pending' | 'unavailable'

/** 서버 폐기 미확인을 탭 사이에 공유한다. 저장하는 값에는 인증 정보가 없다. */
export function createAdminLogoutBarrier() {
  const listeners = new Set<() => void>()
  let prepared = false
  let unavailable = false
  let channel: BroadcastChannel | undefined
  let orphanedFallback: string | undefined

  function fallbackValue(): string | undefined {
    if (typeof document === 'undefined') return undefined
    return document.cookie
      .split('; ')
      .find((item) => item.startsWith(`${FALLBACK_COOKIE}=`))
      ?.slice(FALLBACK_COOKIE.length + 1)
  }

  function setFallback(value: string, maxAge?: number): boolean {
    if (typeof document === 'undefined') return false
    const secure = window.location.protocol === 'https:' ? '; Secure' : ''
    const expiry = maxAge === undefined ? '' : `; Max-Age=${maxAge}`
    document.cookie = `${FALLBACK_COOKIE}=${value}; Path=/; SameSite=Strict${secure}${expiry}`
    return maxAge === 0 ? fallbackValue() === undefined : fallbackValue() === value
  }

  function markFallback(): string | undefined {
    try {
      if (fallbackValue() !== undefined) return undefined
      const id = crypto.randomUUID()
      return setFallback(`pending-${id}`, FALLBACK_LIFETIME_SECONDS) ? id : undefined
    } catch {
      return undefined
    }
  }

  function canWriteFallbackCookie(): boolean {
    if (typeof document === 'undefined') return true
    const name = `bjj_logout_probe_${crypto.randomUUID()}`
    const value = crypto.randomUUID()
    const secure = window.location.protocol === 'https:' ? '; Secure' : ''
    document.cookie = `${name}=${value}; Path=/; SameSite=Strict${secure}`
    const written = document.cookie.split('; ').includes(`${name}=${value}`)
    document.cookie = `${name}=; Path=/; SameSite=Strict${secure}; Max-Age=0`
    return written && !document.cookie.split('; ').some((item) => item.startsWith(`${name}=`))
  }

  function openChannel() {
    if (channel || typeof window === 'undefined' || !window.BroadcastChannel) return
    try {
      channel = new window.BroadcastChannel('bjj.admin.logout')
      channel.onmessage = (event: MessageEvent<unknown>) => {
        if (event.data === 'storage-unavailable' && !unavailable) {
          unavailable = true
          notify()
          return
        }
        if (event.data === 'revoke-complete' && unavailable) {
          unavailable = false
          notify()
        }
      }
    } catch {
      channel = undefined
    }
  }

  function reportUnavailable(): boolean {
    openChannel()
    if (!unavailable) {
      unavailable = true
      try {
        channel?.postMessage('storage-unavailable')
      } catch {
        channel?.close()
        channel = undefined
      }
      notify()
    }
    return Boolean(channel)
  }

  function prepare(): boolean {
    try {
      if (unavailable || typeof window === 'undefined' || !navigator.locks) return false
      if (!canWriteFallbackCookie()) return false
      const storage = window.localStorage
      const current = storage.getItem(GUARD_KEY)
      if (current === null && (prepared || storage.getItem(GENERATION_KEY) !== null)) return false
      if (current === null) storage.setItem(GUARD_KEY, EMPTY_GUARD)
      if (storage.getItem(REVOKED_KEY) === null)
        storage.setItem(REVOKED_KEY, 'none'.padEnd(RESERVED_LENGTH, ' '))
      if (storage.getItem(REVOKED_KEY)?.length !== RESERVED_LENGTH) return false
      const guard = storage.getItem(GUARD_KEY)
      if (
        !guard ||
        guard.length !== RESERVED_LENGTH ||
        !/^(clear|pending:[0-9a-f-]{36}|uncertain:[0-9a-f-]{36}) *$/u.test(guard)
      )
        return false
      const probe = storage.getItem(PROBE_KEY)
      if (
        probe !== null &&
        probe !== LEGACY_PROBE_VALUE &&
        (probe.length !== RESERVED_LENGTH || !/^probe:[0-9a-f-]{36} *$/u.test(probe))
      )
        return false
      const nextProbe = `probe:${crypto.randomUUID()}`.padEnd(RESERVED_LENGTH, ' ')
      if (nextProbe === probe) return false
      storage.setItem(PROBE_KEY, nextProbe)
      const written = storage.getItem(PROBE_KEY)
      if (
        written !== nextProbe &&
        (!written ||
          written === probe ||
          written.length !== RESERVED_LENGTH ||
          !/^probe:[0-9a-f-]{36} *$/u.test(written))
      )
        return false
      prepared = true
      return true
    } catch {
      return false
    }
  }

  function read(): Barrier {
    try {
      if (unavailable || typeof window === 'undefined') return 'unavailable'
      if (fallbackValue() !== undefined) return 'pending'
      for (let index = 0; index < window.localStorage.length; index += 1) {
        if (window.localStorage.key(index)?.startsWith(STORAGE_PREFIX)) return 'pending'
      }
      const guard = window.localStorage.getItem(GUARD_KEY)
      if (guard === null && prepared) return 'unavailable'
      if (guard !== null) {
        if (
          guard.length !== RESERVED_LENGTH ||
          !/^(clear|pending:[0-9a-f-]{36}|uncertain:[0-9a-f-]{36}) *$/u.test(guard)
        )
          return 'unavailable'
        if (guard.trim() !== 'clear') return 'pending'
      }
      return navigator.locks ? 'clear' : 'unavailable'
    } catch {
      return 'unavailable'
    }
  }

  function mark(expected?: string): string | undefined {
    try {
      if (read() !== 'clear' || !prepare()) return
      if (expected && generation() !== expected && !isChanging()) return
      const id = crypto.randomUUID()
      const value = `pending:${id}`.padEnd(RESERVED_LENGTH, ' ')
      window.localStorage.setItem(GUARD_KEY, value)
      if (window.localStorage.getItem(GUARD_KEY) !== value) return undefined
      if (!expected || generation() === expected || isChanging()) return id
      if (wasRevoked(expected)) clear(id)
    } catch {
      return undefined
    }
  }

  function clear(id: string): boolean {
    try {
      const value = window.localStorage.getItem(GUARD_KEY)?.trim()
      if (value !== `pending:${id}` && value !== `uncertain:${id}`) return false
      window.localStorage.setItem(GUARD_KEY, EMPTY_GUARD)
      return window.localStorage.getItem(GUARD_KEY) === EMPTY_GUARD
    } catch {
      return false
    }
  }

  function setStatus(id: string, status: 'pending' | 'uncertain'): boolean {
    try {
      const current = window.localStorage.getItem(GUARD_KEY)?.trim()
      if (current !== `pending:${id}` && current !== `uncertain:${id}`) return false
      const value = `${status}:${id}`.padEnd(RESERVED_LENGTH, ' ')
      window.localStorage.setItem(GUARD_KEY, value)
      return window.localStorage.getItem(GUARD_KEY) === value
    } catch {
      return false
    }
  }

  function hasUncertain(): boolean {
    try {
      const fallback = fallbackValue()
      if (
        fallback !== undefined &&
        (fallback === orphanedFallback || !/^pending-[0-9a-f-]{36}$/u.test(fallback))
      )
        return true
      if (window.localStorage.getItem(GUARD_KEY)?.trim().startsWith('uncertain:')) return true
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index)
        if (key?.startsWith(STORAGE_PREFIX) && window.localStorage.getItem(key) !== 'pending')
          return true
      }
      return false
    } catch {
      return true
    }
  }

  function hasFallback(): boolean {
    try {
      return fallbackValue() !== undefined
    } catch {
      return true
    }
  }

  function generation(): string | undefined {
    try {
      if (read() === 'unavailable') return undefined
      const value = window.localStorage.getItem(GENERATION_KEY) ?? 'initial'
      if (value.startsWith('pending:')) return undefined
      if (value === 'initial' || /^[0-9a-f-]{36}$/u.test(value)) return value
      return undefined
    } catch {
      return undefined
    }
  }

  function isChanging(): boolean {
    try {
      return window.localStorage.getItem(GENERATION_KEY)?.startsWith('pending:') ?? false
    } catch {
      return false
    }
  }

  function advanceGeneration(): string | undefined {
    try {
      if (read() !== 'clear' || !generation()) return undefined
      const id = crypto.randomUUID()
      const pending = `pending:${id}`
      window.localStorage.setItem(GENERATION_KEY, pending)
      if (window.localStorage.getItem(GENERATION_KEY) === pending) return id
    } catch {
      return undefined
    }
  }

  function settleGeneration(id: string): boolean {
    try {
      if (window.localStorage.getItem(GENERATION_KEY) !== `pending:${id}`) return false
      window.localStorage.setItem(GENERATION_KEY, id)
      return window.localStorage.getItem(GENERATION_KEY) === id
    } catch {
      return false
    }
  }

  function restoreGeneration(id: string, previous: string): boolean {
    try {
      if (window.localStorage.getItem(GENERATION_KEY) !== `pending:${id}`) return false
      window.localStorage.setItem(GENERATION_KEY, previous)
      return window.localStorage.getItem(GENERATION_KEY) === previous
    } catch {
      return false
    }
  }

  function markGenerationUncertain(id: string): boolean {
    try {
      if (window.localStorage.getItem(GENERATION_KEY) !== `pending:${id}`) return false
      const value = `unknown:${id}`
      window.localStorage.setItem(GENERATION_KEY, value)
      return window.localStorage.getItem(GENERATION_KEY) === value
    } catch {
      return false
    }
  }

  function complete(id: string, expected: string): boolean {
    try {
      if (generation() !== expected) return false
      const value = window.localStorage.getItem(GUARD_KEY)?.trim()
      if (!value || !/^(pending|uncertain):[0-9a-f-]{36}$/u.test(value)) return false
      if (!/^[0-9a-f-]{36}$/u.test(id)) return false
      const revoked = expected.padEnd(RESERVED_LENGTH, ' ')
      window.localStorage.setItem(REVOKED_KEY, revoked)
      if (window.localStorage.getItem(REVOKED_KEY) !== revoked) return false
      const next = crypto.randomUUID()
      window.localStorage.setItem(GENERATION_KEY, next)
      if (window.localStorage.getItem(GENERATION_KEY) !== next) return false
      const current = window.localStorage.getItem(GUARD_KEY)?.trim()
      if (!current || !/^(pending|uncertain):[0-9a-f-]{36}$/u.test(current)) return false
      window.localStorage.setItem(GUARD_KEY, EMPTY_GUARD)
      return window.localStorage.getItem(GUARD_KEY) === EMPTY_GUARD
    } catch {
      return false
    }
  }

  function wasRevoked(expected: string): boolean {
    try {
      return window.localStorage.getItem(REVOKED_KEY)?.trim() === expected
    } catch {
      return false
    }
  }

  function withCookieLock<T>(action: () => Promise<T>): Promise<T> {
    if (read() === 'unavailable')
      return Promise.reject(new Error('로그인 환경을 확인하지 못했습니다.'))
    return navigator.locks.request(LOCK_NAME, action)
  }

  function recoveryGeneration(fallbackId: string): string | undefined {
    try {
      if (fallbackValue() !== `pending-${fallbackId}`) return undefined
      if (window.localStorage.getItem(GUARD_KEY) !== EMPTY_GUARD) return undefined
      for (let index = 0; index < window.localStorage.length; index += 1) {
        if (window.localStorage.key(index)?.startsWith(STORAGE_PREFIX)) return undefined
      }
      const value = window.localStorage.getItem(GENERATION_KEY) ?? 'initial'
      if (value === 'initial' || /^[0-9a-f-]{36}$/u.test(value)) return value
    } catch {
      return undefined
    }
  }

  function completeFallback(id: string, expected: string): boolean {
    try {
      if (recoveryGeneration(id) !== expected) return false
      const revoked = expected.padEnd(RESERVED_LENGTH, ' ')
      window.localStorage.setItem(REVOKED_KEY, revoked)
      if (window.localStorage.getItem(REVOKED_KEY) !== revoked) return false
      const next = crypto.randomUUID()
      window.localStorage.setItem(GENERATION_KEY, next)
      if (window.localStorage.getItem(GENERATION_KEY) !== next) return false
      if (!setFallback('', 0)) return false
      unavailable = false
      channel?.postMessage('revoke-complete')
      return true
    } catch {
      return false
    }
  }

  function withRecoveryLock<T>(action: () => Promise<T>): Promise<T> {
    if (!navigator.locks) return Promise.reject(new Error('로그인 환경을 확인하지 못했습니다.'))
    return navigator.locks.request(LOCK_NAME, action)
  }

  async function markOrphaned(): Promise<void> {
    if (read() !== 'pending' || !navigator.locks) return
    await navigator.locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (!lock) return
      try {
        const fallback = fallbackValue()
        if (fallback !== undefined) orphanedFallback = fallback
        const guard = window.localStorage.getItem(GUARD_KEY)?.trim()
        if (guard?.startsWith('pending:')) setStatus(guard.slice('pending:'.length), 'uncertain')
        const keys: string[] = []
        for (let index = 0; index < window.localStorage.length; index += 1) {
          const key = window.localStorage.key(index)
          if (key?.startsWith(STORAGE_PREFIX) && window.localStorage.getItem(key) === 'pending')
            keys.push(key)
        }
        for (const key of keys) window.localStorage.setItem(key, 'uncertain')
        if (fallback !== undefined || keys.length || guard?.startsWith('pending:')) notify()
      } catch {
        notify()
      }
    })
  }

  function subscribe(listener: () => void) {
    openChannel()
    listeners.add(listener)
    function onStorage(event: StorageEvent) {
      if (
        event.key?.startsWith(STORAGE_PREFIX) ||
        event.key === GUARD_KEY ||
        event.key === GENERATION_KEY ||
        event.key === null
      )
        listener()
    }
    window.addEventListener('storage', onStorage)
    return () => {
      listeners.delete(listener)
      window.removeEventListener('storage', onStorage)
      if (listeners.size === 0) {
        channel?.close()
        channel = undefined
      }
    }
  }

  function notify() {
    for (const listener of listeners) listener()
  }

  return {
    read,
    prepare,
    mark,
    clear,
    setStatus,
    hasUncertain,
    hasFallback,
    generation,
    isChanging,
    advanceGeneration,
    settleGeneration,
    restoreGeneration,
    markGenerationUncertain,
    complete,
    wasRevoked,
    withCookieLock,
    withRecoveryLock,
    recoveryGeneration,
    markFallback,
    completeFallback,
    reportUnavailable,
    markOrphaned,
    subscribe,
    notify,
  }
}

export const adminLogoutBarrier = createAdminLogoutBarrier()
