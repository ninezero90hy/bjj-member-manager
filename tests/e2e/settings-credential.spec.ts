import { adminSaveRetryDialog } from './dialog-actions.ts'
import { expect, test } from '@playwright/test'
import { captureAdminStorage, expectStorageUnchanged } from './admin-storage-snapshot.ts'
import { deviceStates } from './device-fixtures.ts'
import { parseDeviceCredential } from '../../src/domain/kioskDevice.ts'
import {
  SUWON,
  DEVICE,
  expectBusyDialogFocus,
  mockSettingsSession,
  mockSettingsLists,
  expectNoHorizontalOverflow,
} from './settings-fixtures.ts'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })
test.afterEach(async ({ page }) => {
  if (!page.isClosed()) await page.close()
})

test('연결 코드 모달은 발급 미확정을 같은 원문·키로 확인하고 전달 완료까지 원문을 유지한다', async ({
  page,
}, testInfo) => {
  try {
    await mockSettingsSession(page)
    await mockSettingsLists(page)
    let device = { ...DEVICE }
    let listRequests = 0
    let failRefresh = false
    const saves: { body: string; key: string }[] = []
    let releaseFirstSave: () => void = () => undefined
    const pendingFirstSave = new Promise<void>((resolve) => {
      releaseFirstSave = resolve
    })
    await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
      listRequests += 1
      if (failRefresh) return route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
      return route.fulfill({
        json: {
          branchId: SUWON.id,
          devices: [device],
          deviceStates: deviceStates([device]),
          persistenceEnabled: true,
        },
      })
    })
    await page.route(`**/kiosk-devices/${DEVICE.id}/credentials`, async (route) => {
      try {
        expect(route.request().method()).toBe('PUT')
        const input = parseDeviceCredential(route.request().postDataJSON())
        expect(input.version).toBe(1)
        saves.push({
          body: route.request().postData() ?? '',
          key: route.request().headers()['idempotency-key'] ?? '',
        })
        expect(saves[saves.length - 1].key).not.toBe('')
        if (saves.length === 1) {
          await pendingFirstSave
          await route.fulfill({ status: 503, json: { code: 'DATABASE_UNAVAILABLE' } })
          return
        }
        expect(saves[1].body === saves[0].body).toBe(true)
        expect(saves[1].key === saves[0].key).toBe(true)
        device = { ...DEVICE, version: 2, credentialExpiresAt: '2027-01-09T00:00:00.000Z' }
        await route.fulfill({ json: { branchId: SUWON.id, targetId: DEVICE.id, version: 2 } })
      } catch {
        throw new Error('연결 코드 요청 검증에 실패했습니다. 민감한 값은 출력하지 않습니다.')
      }
    })
    await page.goto('/admin/suwon/settings')
    await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
    const issue = page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급`, exact: true })
    await issue.click()
    // 개발 StrictMode는 첫 조회를 취소하고 재실행한다. 발급 직전 완료된 조회 수에서 추가 조회를 엄밀히 대조한다.
    const listsBeforeIssue = listRequests
    const confirmation = page.getByRole('dialog', {
      name: `${DEVICE.name} 연결 코드 발급·교체`,
      exact: true,
    })
    const warning =
      '기존 코드를 사용하는 태블릿은 즉시 연결이 해제됩니다. 새 코드를 해당 태블릿에 직접 전달해주세요.'
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 900 })
      await expect(confirmation).toHaveAccessibleDescription(warning)
      await expect(confirmation.getByText(warning, { exact: true })).toHaveCount(1)
      await expectNoHorizontalOverflow(page, confirmation)
    }
    await expect(
      confirmation.getByText('선택한 태블릿에 사용할 새 연결 코드를 발급합니다.', { exact: true }),
    ).toHaveCount(0)
    const checkbox = confirmation.getByRole('checkbox')
    const confirm = confirmation.getByRole('button', { name: '연결 코드 발급 확정', exact: true })
    await expect(checkbox).toBeFocused()
    await expect(confirm).toBeDisabled()
    await expect(checkbox).toBeFocused()
    await checkbox.check()
    await confirmation.getByRole('button', { name: '취소', exact: true }).click()
    await expect(issue).toBeFocused()
    await issue.click()
    await expect(checkbox).not.toBeChecked()
    await expect(confirm).toBeDisabled()
    await confirmation.press('Escape')
    await expect(issue).toBeFocused()
    expect(saves).toHaveLength(0)
    await issue.click()
    await page.mouse.click(2, 2)
    await expect(confirmation).toBeVisible()
    await checkbox.check()
    const storageBeforeIssue = await captureAdminStorage(page)
    await confirm.click()
    try {
      await expect.poll(() => saves.length).toBe(1)
      await expect(confirmation.getByRole('checkbox')).toBeDisabled()
      await expect(confirmation.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
      await expect(
        confirmation.getByRole('button', { name: '연결 코드 발급 확정', exact: true }),
      ).toBeDisabled()
      await expect(adminSaveRetryDialog(page)).toHaveCount(0)
      await expectBusyDialogFocus(page, confirmation)
      expect(saves.length).toBe(1)
    } finally {
      releaseFirstSave()
    }
    await expect(adminSaveRetryDialog(page)).toBeVisible()
    await expectStorageUnchanged(
      page,
      storageBeforeIssue,
      parseDeviceCredential(JSON.parse(saves[0].body)).credential,
      saves[0].key,
    )
    await expect(page.getByText('태블릿 변경이 저장되었습니다.', { exact: true })).toHaveCount(0)
    expect(listRequests).toBe(listsBeforeIssue)
    await expect(confirmation.getByRole('checkbox')).toBeDisabled()
    await expect(confirmation.getByRole('button', { name: '닫기', exact: true })).toBeDisabled()
    await expect(confirmation.getByRole('button', { name: '취소', exact: true })).toBeDisabled()
    await confirmation.press('Escape')
    await expect(confirmation).toBeVisible()
    await expectStorageUnchanged(
      page,
      storageBeforeIssue,
      parseDeviceCredential(JSON.parse(saves[0].body)).credential,
      saves[0].key,
    )
    await adminSaveRetryDialog(page)
      .getByRole('button', { name: '같은 요청 다시 보내기', exact: true })
      .click()
    const receipt = page.getByRole('dialog', { name: '연결 코드 전달', exact: true })
    const connectionCode = receipt.getByRole('textbox', { name: '태블릿 연결 코드', exact: true })
    const credential = parseDeviceCredential(JSON.parse(saves[0].body)).credential
    await expect(receipt).toBeVisible()
    await expect(receipt).toHaveAccessibleDescription(`${DEVICE.name}에 연결 코드를 입력해주세요.`)
    await expect(receipt.locator('dt')).toHaveText(['기기 이름', '연결 조건'])
    await expect(receipt).toContainText('해제하거나 코드를 교체할 때까지 유지됩니다')
    await expect(receipt).not.toContainText('90일간 유효')
    await expect.poll(async () => (await connectionCode.inputValue()) === credential).toBe(true)
    await expect(connectionCode).not.toBeEditable()
    await expect(connectionCode).toBeFocused()
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
    await receipt.getByRole('button', { name: '복사', exact: true }).click()
    await expect(receipt.getByRole('status')).toHaveText('연결 코드를 복사했습니다.')
    expect((await page.evaluate(() => navigator.clipboard.readText())) === credential).toBe(true)
    await page.evaluate(() => navigator.clipboard.writeText(''))
    await page.context().clearPermissions()
    expect(listRequests).toBe(listsBeforeIssue)
    await expectStorageUnchanged(page, storageBeforeIssue, credential, saves[0].key)
    await page.setViewportSize({ width: 1440, height: 1024 })
    await page.screenshot({
      path: testInfo.outputPath('implementation-code-dialog.png'),
      mask: [connectionCode],
    })
    await expect(connectionCode).toHaveCSS('font-size', '14px')
    await expect(connectionCode).toHaveCSS('line-height', '20px')
    for (const width of [390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      await expectNoHorizontalOverflow(page, receipt)
      await expect(connectionCode).toHaveCSS('font-size', '16px')
      await expect(connectionCode).toHaveCSS('line-height', '24px')
      await expect.poll(async () => (await connectionCode.inputValue()) === credential).toBe(true)
      await receipt.screenshot({
        path: testInfo.outputPath(`implementation-code-dialog-${width}.png`),
        mask: [connectionCode],
      })
    }
    failRefresh = true
    await receipt.getByRole('button', { name: '코드 전달 완료·닫기', exact: true }).click()
    await expect(receipt).toHaveCount(0)
    await expect(connectionCode).toHaveCount(0)
    await expect.poll(() => listRequests).toBe(listsBeforeIssue + 1)
    const deviceNotice = page.getByText('태블릿 변경이 저장되었습니다.', { exact: true })
    await expect(deviceNotice).toBeVisible()
    await expect(page.getByRole('alert').locator('p')).toHaveText(
      '기기 목록을 불러오지 못했습니다. 다시 확인해주세요.',
    )
    failRefresh = false
    await page.getByRole('button', { name: '목록 다시 조회', exact: true }).click()
    await expect(deviceNotice).toBeFocused()
    await expect.poll(() => listRequests).toBe(listsBeforeIssue + 2)
    expect(saves.length).toBe(2)
    await page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급`, exact: true }).click()
    await expect(confirmation.getByRole('checkbox')).not.toBeChecked()
    await expect(page.getByRole('textbox', { name: '태블릿 연결 코드', exact: true })).toHaveCount(
      0,
    )
    await confirmation.getByRole('button', { name: '취소', exact: true }).click()
    expect(saves.length).toBe(2)
  } catch {
    throw new Error('연결 코드 전달 검증에 실패했습니다. 민감한 값은 출력하지 않습니다.')
  }
})

for (const version of [2, 3]) {
  test(`유한 연결 코드의 만료 시각은 확인된 새 버전의 서버 값만 표시한다 (${version})`, async ({
    page,
  }) => {
    await mockSettingsSession(page)
    await mockSettingsLists(page)
    const issued = { ...DEVICE, version, credentialExpiresAt: '2027-01-09T00:00:00.000Z' }
    let current = DEVICE
    let lists = 0
    await page.route('**/api/admin/dojos/rouge-suwon/kiosk-devices', (route) => {
      lists += 1
      return route.fulfill({
        json: {
          branchId: SUWON.id,
          devices: [current],
          deviceStates: deviceStates([current]),
          persistenceEnabled: false,
        },
      })
    })
    await page.route(`**/kiosk-devices/${DEVICE.id}/credentials`, (route) => {
      current = issued
      return route.fulfill({ json: { branchId: SUWON.id, targetId: DEVICE.id, version: 2 } })
    })
    await page.goto('/admin/suwon/settings')
    await page.getByRole('tab', { name: '출석 태블릿', exact: true }).click()
    await page.getByRole('button', { name: `${DEVICE.name} 연결 코드 발급`, exact: true }).click()
    const confirmation = page.getByRole('dialog', { name: `${DEVICE.name} 연결 코드 발급·교체` })
    const beforeIssuance = lists
    await confirmation.getByRole('checkbox').check()
    await confirmation.getByRole('button', { name: '연결 코드 발급 확정' }).click()
    const receipt = page.getByRole('dialog', { name: '연결 코드 전달' })
    if (version === 3) {
      await expect(receipt).toHaveAccessibleDescription(
        '목록에서 기기의 최신 연결 상태를 확인해 주세요.',
      )
      await expect(receipt.getByRole('status')).toContainText('이 코드는 다시 교체됐거나')
      await expect(receipt.getByRole('textbox', { name: '태블릿 연결 코드' })).toHaveCount(0)
      await expect(receipt.getByRole('button', { name: '복사' })).toHaveCount(0)
      expect(lists).toBe(beforeIssuance + 1)
      return
    }
    await expect(receipt.locator('dt')).toHaveText(['기기 이름', '연결 조건', '만료 시각'])
    await expect(receipt.locator('dd').first()).toHaveText(DEVICE.name)
    await expect(receipt.locator('time')).toHaveAttribute('datetime', issued.credentialExpiresAt)
    await expect(receipt.locator('time')).toHaveText('2027년 01월 09일 09:00:00')
    await expect(receipt.getByRole('textbox', { name: '태블릿 연결 코드' })).toBeVisible()
    expect(lists).toBe(beforeIssuance + 1)
  })
}
