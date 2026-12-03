import { authCookie, type AuthConfiguration } from '../auth/http.ts'

export const DEVICE_COOKIE = 'bjj_kiosk'
export const DEVICE_COOKIE_LIFETIME_SECONDS = 365 * 24 * 60 * 60

/** 기기 성공 응답에만 기존 값과 속성을 유지한 갱신 헤더를 제공한다. */
export function deviceCookieRefresh(credential: string, configuration: AuthConfiguration) {
  return {
    'Set-Cookie': authCookie(
      DEVICE_COOKIE,
      credential,
      configuration,
      DEVICE_COOKIE_LIFETIME_SECONDS,
    ),
  }
}
