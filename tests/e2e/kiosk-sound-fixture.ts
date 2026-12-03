import type { Page } from '@playwright/test'

export const CONFIRMED_SOUND = '07-1-door-chime-soft-final'
export const UNAVAILABLE_SOUND = 'expired-02-pitch2st-loud-ultra'
export type AudioStubMode =
  'normal' | 'load fails' | 'decode fails' | 'resume fails' | 'start fails' | 'decode waits'

type AudioCalls = { start: string[]; resume: string[]; decode: string[]; decoded: string[] }

declare global {
  interface Window {
    kioskTestAudioCalls: AudioCalls
  }
}

export function audioCalls(page: Page, stage: keyof AudioCalls) {
  return page.evaluate((stage) => window.kioskTestAudioCalls[stage], stage)
}

/** 정적 음원 요청과 Web Audio 호출을 관찰하고 브라우저의 실제 재생은 대역으로 바꾼다. */
export async function observeKioskSounds(page: Page, mode: AudioStubMode = 'normal') {
  const assets: string[] = []
  await page.route(
    (url) =>
      /\/(?:07-1-door-chime-soft-final|expired-02-pitch2st-loud-ultra)(?:-[\w-]+)?\.mp3$/.test(
        url.pathname,
      ),
    async (route) => {
      // Vite의 URL 모듈 import는 통과시키고 실제 음원 요청에만 응답한다.
      if (route.request().resourceType() !== 'fetch') return route.fallback()
      const id = route.request().url().includes(CONFIRMED_SOUND)
        ? CONFIRMED_SOUND
        : UNAVAILABLE_SOUND
      await route.fulfill(mode === 'load fails' ? { status: 404 } : { body: id })
      assets.push(id)
    },
  )
  await page.addInitScript((mode: AudioStubMode) => {
    const calls: AudioCalls = { start: [], resume: [], decode: [], decoded: [] }
    window.kioskTestAudioCalls = calls
    class AudioSourceStub {
      buffer = ''
      connect() {}
      disconnect() {}
      stop() {}
      start() {
        calls.start.push(this.buffer)
        if (mode === 'start fails') throw new DOMException('Audio playback blocked')
      }
    }
    class AudioContextStub {
      readonly destination = {}
      resume() {
        calls.resume.push('gesture')
        if (mode === 'resume fails') return Promise.reject(new DOMException('Audio blocked'))
        return Promise.resolve()
      }
      close() {
        return Promise.resolve()
      }
      async decodeAudioData(bytes: ArrayBuffer) {
        const id = new TextDecoder().decode(bytes)
        calls.decode.push(id)
        if (mode === 'decode fails') throw new DOMException('Audio decoding failed')
        if (mode === 'decode waits')
          await new Promise<void>((resolve) => {
            window.addEventListener('kiosk-test-decoder-ready', () => resolve(), { once: true })
          })
        calls.decoded.push(id)
        return id
      }
      createBufferSource() {
        return new AudioSourceStub()
      }
    }
    Object.defineProperty(window, 'AudioContext', { value: AudioContextStub })
  }, mode)
  return assets
}
