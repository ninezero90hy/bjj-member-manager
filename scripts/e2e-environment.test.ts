import { expect, it } from 'vitest'
import { readE2EPort } from './e2e-environment.ts'

it('미지정 포트는 기존 E2E 기본값을 유지한다', () => {
  expect(readE2EPort(undefined)).toBe('5174')
})

it.each(['1', '5175', '65535'])('별도 E2E 포트 %s를 사용한다', (port) => {
  expect(readE2EPort(port)).toBe(port)
})

it('포트의 앞자리 0은 서버와 브라우저가 공유할 값으로 정규화한다', () => {
  expect(readE2EPort('05175')).toBe('5175')
})

it.each(['', '0', '65536', '-1', '5175.5', '5175 ', 'localhost:5175', '9007199254740992'])(
  '잘못된 포트 %s는 서버 실행 전에 거절한다',
  (port) => {
    expect(() => readE2EPort(port)).toThrow('BJJ_E2E_PORT')
  },
)
