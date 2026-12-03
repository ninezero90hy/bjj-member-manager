import { useCallback, useEffect, useRef } from 'react'
import confirmedSound from '../assets/kiosk/07-1-door-chime-soft-final.mp3?no-inline'
import unavailableSound from '../assets/kiosk/expired-02-pitch2st-loud-ultra.mp3?no-inline'

const soundUrls = { confirmed: confirmedSound, unavailable: unavailableSound }
type KioskSound = keyof typeof soundUrls
export type PrepareKioskSound = () => ((sound: KioskSound) => void) | undefined
type KioskAudio = {
  context: AudioContext
  loadController: AbortController
  buffers: Partial<Record<KioskSound, Promise<AudioBuffer | undefined>>>
  playing?: AudioBufferSourceNode
}

function prepareBuffer(audio: KioskAudio, sound: KioskSound) {
  const cached = audio.buffers[sound]
  if (cached) return cached
  const buffer = fetch(soundUrls[sound], {
    credentials: 'omit',
    signal: audio.loadController.signal,
  })
    .then((response) => {
      if (!response.ok) throw new Error('키오스크 음원을 불러올 수 없습니다.')
      return response.arrayBuffer()
    })
    .then((bytes) => audio.context.decodeAudioData(bytes))
    .catch(() => {
      delete audio.buffers[sound]
      return undefined
    })
  audio.buffers[sound] = buffer
  return buffer
}

/** 등록 기기의 사용자 제스처에서만 오디오를 준비하고 현재 상호작용의 안내음만 재생한다. */
export function useKioskSounds() {
  const audio = useRef<KioskAudio | undefined>(undefined)
  const interaction = useRef(0)

  const clearSound = useCallback(() => {
    interaction.current += 1
    const current = audio.current
    if (!current?.playing) return
    const playing = current.playing
    current.playing = undefined
    try {
      playing.stop()
    } catch {
      // 이미 종료된 소스의 정리는 화면 초기화와 분리한다.
    }
  }, [])

  useEffect(
    () => () => {
      clearSound()
      const current = audio.current
      audio.current = undefined
      if (!current) return
      current.loadController.abort()
      void current.context.close().catch(() => undefined)
    },
    [clearSound],
  )

  const prepareSound: PrepareKioskSound = () => {
    clearSound()
    const requestedInteraction = interaction.current
    try {
      audio.current ??= {
        context: new AudioContext(),
        loadController: new AbortController(),
        buffers: {},
      }
      const current = audio.current
      const resumed = current.context
        .resume()
        .then(() => true)
        .catch(() => false)
      const buffers = {
        confirmed: prepareBuffer(current, 'confirmed'),
        unavailable: prepareBuffer(current, 'unavailable'),
      }
      return (sound) => {
        void Promise.all([resumed, buffers[sound]])
          .then(([ready, buffer]) => {
            if (!ready || !buffer || interaction.current !== requestedInteraction) return
            const source = current.context.createBufferSource()
            source.buffer = buffer
            source.onended = () => {
              source.disconnect()
              if (current.playing === source) current.playing = undefined
            }
            source.connect(current.context.destination)
            try {
              source.start()
              current.playing = source
            } catch {
              source.disconnect()
            }
          })
          .catch(() => undefined)
      }
    } catch {
      return undefined
    }
  }

  return { prepareSound, clearSound }
}
