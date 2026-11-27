import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAdminLogoutBarrier } from './adminLogoutBarrier'

function setup() {
  const values = new Map<string, string>()
  const localStorage = {
    get length() {
      return values.size
    },
    key(index: number) {
      return [...values.keys()][index] ?? null
    },
    getItem(key: string) {
      return values.get(key) ?? null
    },
    setItem(key: string, value: string) {
      values.set(key, value)
    },
    removeItem(key: string) {
      values.delete(key)
    },
  }
  vi.stubGlobal('window', { localStorage, addEventListener: vi.fn(), removeEventListener: vi.fn() })
  vi.stubGlobal('navigator', {
    locks: {
      request: (
        _name: string,
        options: object | (() => unknown),
        action?: (lock: object) => unknown,
      ) => {
        if (typeof options === 'function') return options()
        return Promise.resolve(action?.({}))
      },
    },
  })
  return { barrier: createAdminLogoutBarrier(), values }
}

afterEach(() => vi.unstubAllGlobals())

describe('탭 간 로그아웃 장벽', () => {
  it('쿠키 변경이 실제 완료되기 전에는 회차를 승인에 제공하지 않는다', () => {
    const { barrier } = setup()
    expect(barrier.generation()).toBe('initial')
    const generation = barrier.advanceGeneration()
    expect(generation).toBeTruthy()
    expect(barrier.generation()).toBeUndefined()
    expect(barrier.advanceGeneration()).toBeUndefined()
    expect(barrier.settleGeneration('another-attempt')).toBe(false)
    expect(barrier.settleGeneration(generation ?? '')).toBe(true)
    expect(barrier.generation()).toBe(generation)
  })
  it('비민감 표식을 저장하고 완료한 회차만 지운다', () => {
    const { barrier, values } = setup()
    const id = barrier.mark()
    expect(id).toBeTruthy()
    expect(barrier.read()).toBe('pending')
    expect([...values.values()].some((value) => value.trim() === `pending:${id}`)).toBe(true)
    expect(barrier.mark()).toBeUndefined()
    expect(barrier.clear('another-attempt')).toBe(false)
    expect(barrier.read()).toBe('pending')
    expect(barrier.clear(id ?? '')).toBe(true)
    expect(barrier.read()).toBe('clear')
  })

  it('같은 회차의 동시 표식이 덮여도 확인된 폐기로 두 시도를 닫는다', () => {
    const { barrier } = setup()
    const first = barrier.mark()
    const second = crypto.randomUUID()
    window.localStorage.setItem('bjj.admin.logout.guard', `pending:${second}`.padEnd(128, ' '))
    expect(barrier.complete(first ?? '', 'initial')).toBe(true)
    expect(barrier.read()).toBe('clear')
    expect(barrier.wasRevoked('initial')).toBe(true)
    expect(barrier.generation()).not.toBe('initial')
    expect(barrier.mark('initial')).toBeUndefined()
    expect(barrier.read()).toBe('clear')
  })

  it('저장소나 잠금을 사용할 수 없으면 안전하게 차단한다', async () => {
    const { barrier } = setup()
    vi.stubGlobal('navigator', {})
    expect(barrier.read()).toBe('unavailable')
    expect(barrier.mark()).toBeUndefined()
    await expect(barrier.withCookieLock(async () => undefined)).rejects.toThrow()
  })

  it('읽기만 가능한 저장소는 승인에 사용할 수 없다', () => {
    const { barrier } = setup()
    window.localStorage.setItem('bjj.admin.logout.guard', 'clear'.padEnd(128, ' '))
    vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('read only')
    })
    expect(barrier.prepare()).toBe(false)
    expect(barrier.mark()).toBeUndefined()
  })

  it('같은 값 쓰기만 허용하는 저장소에서도 실제 변경이 불가능하면 거절한다', () => {
    const { barrier } = setup()
    expect(barrier.prepare()).toBe(true)
    const original = window.localStorage.setItem.bind(window.localStorage)
    vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
      if (window.localStorage.getItem(key) !== value) return
      original(key, value)
    })
    expect(barrier.prepare()).toBe(false)
  })

  it('다른 문서가 유효한 새 probe를 동시에 기록해도 확인에 성공한다', () => {
    const { barrier } = setup()
    expect(barrier.prepare()).toBe(true)
    const original = window.localStorage.setItem.bind(window.localStorage)
    vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
      original(key, value)
      if (key === 'bjj.admin.logout.storage-probe')
        original(key, `probe:${crypto.randomUUID()}`.padEnd(128, ' '))
    })
    expect(barrier.prepare()).toBe(true)
  })

  it('쿠키 쓰기 검사는 중첩된 다른 문서와 임시 이름을 공유하지 않는다', () => {
    const { barrier } = setup()
    const other = createAdminLogoutBarrier()
    const cookies = new Map<string, string>()
    let nested = false
    let secondResult = false
    vi.stubGlobal('document', {
      get cookie() {
        return [...cookies].map(([key, value]) => `${key}=${value}`).join('; ')
      },
      set cookie(value: string) {
        const [pair, ...attributes] = value.split('; ')
        const separator = pair.indexOf('=')
        const key = pair.slice(0, separator)
        if (attributes.includes('Max-Age=0')) {
          cookies.delete(key)
          return
        }
        cookies.set(key, pair.slice(separator + 1))
        if (!nested && key.startsWith('bjj_logout_probe_')) {
          nested = true
          secondResult = other.prepare()
        }
      },
    })
    Object.defineProperty(window, 'location', { value: { protocol: 'http:' }, configurable: true })
    expect(barrier.prepare()).toBe(true)
    expect(secondResult).toBe(true)
    expect(cookies.size).toBe(0)
  })

  it('별도 쿠키 표식은 폐기 204와 회차 확인 후에만 제거한다', async () => {
    const { barrier } = setup()
    const cookies = new Map<string, string>()
    vi.stubGlobal('document', {
      get cookie() {
        return [...cookies].map(([key, value]) => `${key}=${value}`).join('; ')
      },
      set cookie(value: string) {
        const [pair, ...attributes] = value.split('; ')
        const separator = pair.indexOf('=')
        const key = pair.slice(0, separator)
        if (attributes.includes('Max-Age=0')) {
          cookies.delete(key)
          return
        }
        cookies.set(key, pair.slice(separator + 1))
      },
    })
    Object.defineProperty(window, 'location', { value: { protocol: 'http:' }, configurable: true })
    expect(barrier.prepare()).toBe(true)
    const id = barrier.markFallback()
    expect(id).toBeTruthy()
    expect(barrier.read()).toBe('pending')
    expect(barrier.recoveryGeneration(id ?? '')).toBe('initial')
    expect(barrier.hasUncertain()).toBe(false)
    await barrier.markOrphaned()
    expect(barrier.hasUncertain()).toBe(true)
    expect(barrier.recoveryGeneration(id ?? '')).toBe('initial')
    expect(barrier.completeFallback(id ?? '', 'another-generation')).toBe(false)
    expect(barrier.read()).toBe('pending')
    const write = vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
      throw new Error('read only')
    })
    expect(barrier.completeFallback(id ?? '', 'initial')).toBe(false)
    expect(barrier.read()).toBe('pending')
    write.mockRestore()
    expect(barrier.completeFallback(id ?? '', 'initial')).toBe(true)
    expect(barrier.read()).toBe('clear')
    expect(barrier.generation()).not.toBe('initial')
  })

  it('예약된 영역이 손상되거나 제거되면 닫힌 상태로 유지한다', () => {
    const { barrier } = setup()
    expect(barrier.prepare()).toBe(true)
    window.localStorage.setItem('bjj.admin.logout.guard', 'corrupted')
    expect(barrier.read()).toBe('unavailable')
    window.localStorage.removeItem('bjj.admin.logout.guard')
    expect(barrier.prepare()).toBe(false)
  })

  it('폐기 표식은 사전에 예약한 같은 크기의 영역을 사용한다', () => {
    const { barrier } = setup()
    expect(barrier.prepare()).toBe(true)
    const before = window.localStorage.getItem('bjj.admin.logout.guard')?.length
    const original = window.localStorage.setItem.bind(window.localStorage)
    vi.spyOn(window.localStorage, 'setItem').mockImplementation((key, value) => {
      if (window.localStorage.getItem(key) === null) throw new Error('quota full')
      original(key, value)
    })
    const id = barrier.mark()
    expect(window.localStorage.getItem('bjj.admin.logout.guard')?.length).toBe(before)
    expect(barrier.clear(id ?? '')).toBe(true)
  })

  it('남은 요청의 잠금을 획득할 수 있으면 고아 표식을 확인 불가로 보존한다', async () => {
    const { barrier } = setup()
    const id = barrier.mark()
    expect(barrier.hasUncertain()).toBe(false)
    await barrier.markOrphaned()
    expect(barrier.hasUncertain()).toBe(true)
    expect(barrier.clear(id ?? '')).toBe(true)
  })
})
