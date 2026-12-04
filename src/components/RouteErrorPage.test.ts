import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, expect, it } from 'vitest'
import { RouteErrorPage } from './RouteErrorPage'

function renderBoundary(admin: boolean) {
  const router = createMemoryRouter(
    [
      {
        id: 'failing-route',
        path: '/',
        element: createElement('p', null, '정상 화면'),
        errorElement: createElement(RouteErrorPage, { admin }),
      },
    ],
    {
      initialEntries: ['/'],
      hydrationData: { loaderData: {}, errors: { 'failing-route': new Error('비공개 오류') } },
    },
  )
  try {
    return renderToStaticMarkup(createElement(RouterProvider, { router }))
  } finally {
    router.dispose()
  }
}

describe('라우트 오류 화면의 범위', () => {
  it.each([false, true])('오류 안내와 재조회·관리자 경로를 유지한다 (admin=%s)', (admin) => {
    const html = renderBoundary(admin)
    expect(html).toContain('role="alert"')
    expect(html).toContain('다시 조회하거나 다른 메뉴를 선택해주세요.')
    expect(html).toContain('다시 조회</button>')
    expect(html).toContain('href="/admin"')
    expect(html).not.toContain('비공개 오류')
    if (admin) {
      expect(html).toContain('data-slot="card"')
      expect(html).toContain('data-slot="button"')
      return
    }
    expect(html).toContain('class="panel route-error-panel"')
    expect(html).toMatch(/<button data-slot="button"[^>]*tw:h-11[^>]*>다시 조회<\/button>/)
    expect(html).toContain('class="button button-outline"')
  })
})
