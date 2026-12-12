import { branches, findBranch } from './branches.ts'

export const DEFAULT_MANIFEST_PATH = '/pwa/manifest.webmanifest'
const PWA_THEME_COLOR = '#ffffff'

/** 공개 지점 설정으로만 설치 정보를 만들며 회원·인증 정보를 포함하지 않는다. */
export function pwaManifests() {
  const manifest = (name: string, shortName: string, startUrl: string, id: string) => ({
    id,
    name,
    short_name: shortName,
    description: 'MAT 도장 회원 관리와 출석',
    lang: 'ko',
    start_url: startUrl,
    scope: '/',
    display: 'standalone',
    orientation: 'any',
    theme_color: PWA_THEME_COLOR,
    background_color: '#edf3ef',
    prefer_related_applications: false,
    icons: [
      { src: '/pwa/mat-any-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/pwa/mat-any-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      {
        src: '/pwa/mat-maskable-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
  })
  return [
    { path: DEFAULT_MANIFEST_PATH, manifest: manifest('MAT 도장 관리', 'MAT', '/kiosk', '/') },
    ...branches.map((branch) => ({
      path: `/pwa/kiosk-${branch.slug}.webmanifest`,
      manifest: manifest(
        `MAT ${branch.name} 출석`,
        `MAT ${branch.name}`,
        `/kiosk/${branch.slug}`,
        `/kiosk/${branch.slug}`,
      ),
    })),
  ]
}

/** 유효한 지점 출석 화면은 해당 지점으로 재실행하고 나머지는 지점 선택으로 시작한다. */
export function pwaManifestPath(pathname: string): string {
  const branch = findBranch(/^\/kiosk\/([^/]+)\/?$/u.exec(pathname)?.[1])
  if (!branch) return DEFAULT_MANIFEST_PATH
  return `/pwa/kiosk-${branch.slug}.webmanifest`
}
