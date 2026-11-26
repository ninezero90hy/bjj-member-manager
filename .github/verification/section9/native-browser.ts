import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect, test as base, type Browser } from '@playwright/test'

export const test = base.extend<{ nativeBrowser: Browser }>({
  nativeBrowser: async ({}, use) => {
    const profile = await mkdtemp(join(tmpdir(), 'bjj67-chrome-'))
    const child = spawn(chromium.executablePath(), [
      '--no-first-run',
      '--no-default-browser-check',
      '--no-sandbox',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--window-size=1280,900',
      'about:blank',
    ], { stdio: 'ignore' })
    let launchFailure = false
    child.on('error', () => { launchFailure = true })
    let browser: Browser | undefined
    try {
      let port = ''
      await expect.poll(async () => {
        if (launchFailure || child.exitCode !== null) return false
        try {
          port = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]
          return /^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) <= 65535
        } catch {
          return false
        }
      }, { timeout: 10000 }).toBe(true)
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { noDefaults: true })
      await use(browser)
    } finally {
      await browser?.close().catch(() => undefined)
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill('SIGTERM')
        await Promise.race([exited, delay(3000)])
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL')
          await Promise.race([exited, delay(2000)])
        }
      }
      await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 })
    }
  },
})
