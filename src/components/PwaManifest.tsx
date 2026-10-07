import { useEffect } from 'react'
import { useLocation } from 'react-router'
import { pwaManifestPath } from '../config/pwa'

/** 현재 출석 지점의 설치 시작 주소를 연결하며 인증 쿠키나 업무 정보를 기록하지 않는다. */
export function PwaManifest() {
  const { pathname } = useLocation()
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')
    if (!link) return
    link.setAttribute('href', pwaManifestPath(pathname))
  }, [pathname])
  return null
}
