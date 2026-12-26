import { readdirSync, readFileSync } from 'node:fs'
import type { BranchPreviewData } from '../../src/domain/types.ts'
import { expect, test } from '@playwright/test'
import { verifyAdminListScroll } from './admin-list-scroll.ts'

test('관리자 목록마다 GitHub CI에 브라우저 스크롤 검증을 등록한다', () => {
  const source = new URL('../../src/', import.meta.url)
  const tests = new URL('./', import.meta.url)
  const registered = readdirSync(source, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.tsx'))
    .flatMap((file) =>
      Array.from(
        readFileSync(new URL(file, source), 'utf8').matchAll(/data-admin-list="([\w-]+)"/g),
        ([, id]) => id,
      ),
    )
  const verified = readdirSync(tests, { encoding: 'utf8' })
    .filter((file) => file.endsWith('.spec.ts'))
    .flatMap((file) =>
      Array.from(
        readFileSync(new URL(file, tests), 'utf8').matchAll(
          /verifyAdminListScroll\(\s*page,\s*'([\w-]+)'/g,
        ),
        ([, id]) => id,
      ),
    )
  expect(registered.length).toBeGreaterThan(0)
  expect([...new Set(verified)].sort()).toEqual([...new Set(registered)].sort())
})

test('#366 가상 관리자 목록에서도 같은 스크롤 기준을 확인한다', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1600 })
  const today = '2026-10-07'
  await page.clock.install({ time: new Date(today + 'T00:00:00Z') })
  const domain: BranchPreviewData = {
    branchId: 'rouge-suwon',
    metadata: {
      source: 'd1',
      environment: 'test',
      dataset: 'synthetic-v1',
      loadedAt: today + 'T00:00:00Z',
      referenceDate: today,
      today,
    },
    members: Array.from({ length: 32 }, (_, index) => ({
      id: `preview-member-${index}`,
      branchId: 'rouge-suwon',
      name: `가상 미리보기 ${index}`,
      phone: '01000000000',
      belt: 'white',
      stripes: 0,
      note: '',
      membership: {
        id: `preview-period-${index}`,
        productName: '가상 상품',
        startDate: '2026-09-07',
        endDate: today,
        status: 'active',
        pauses: [],
      },
    })),
    products: Array.from({ length: 35 }, (_, index) => ({
      id: `preview-product-${index}`,
      name: `가상 상품 ${index}`,
      durationMonths: 1,
    })),
  }
  await page.route('**/api/preview/branches/rouge-suwon', (route) =>
    route.fulfill({ json: domain }),
  )
  await page.route('**/api/preview/branches/rouge-suwon/members/*/history', (route) =>
    route.fulfill({
      json: {
        branchId: domain.branchId,
        memberId: 'preview-member-0',
        periods: [],
        purchases: [],
        payments: [],
        refunds: [],
        pauses: [],
        changes: [],
      },
    }),
  )
  await page.goto('/admin/suwon')
  const dashboard = page.locator('[data-admin-list="preview-dashboard"]')
  await expect(dashboard.getByRole('link')).toHaveCount(32)
  await verifyAdminListScroll(page, 'preview-dashboard', dashboard.getByRole('link').last(), 'list')
  await page.setViewportSize({ width: 1280, height: 600 })
  await verifyAdminListScroll(
    page,
    'preview-dashboard',
    dashboard.getByRole('link').last(),
    'page-and-list',
  )
  await page.setViewportSize({ width: 1920, height: 1600 })
  await page.goto('/admin/suwon/members')
  const members = page.locator('[data-admin-list="preview-members"] tbody tr')
  await expect(members).toHaveCount(32)
  await verifyAdminListScroll(page, 'preview-members', members.last(), 'list')
  await page.goto('/admin/suwon/settings')
  const settings = page.locator('[data-admin-list="preview-settings"] tbody tr')
  await expect(settings).toHaveCount(35)
  await verifyAdminListScroll(page, 'preview-settings', settings.last(), 'list')
  await page.goto('/admin/suwon/members/preview-member-0')
  const products = page.locator('[data-admin-list="preview-member-products"] dt')
  await expect(products).toHaveCount(35)
  await verifyAdminListScroll(page, 'preview-member-products', products.last(), 'list')
  await page.setViewportSize({ width: 390, height: 844 })
  await verifyAdminListScroll(page, 'preview-member-products', products.last(), 'page')
})
