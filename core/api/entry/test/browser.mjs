import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { isolate } from '../isolated.mjs'

export async function withBrowser(run) {
  const require = createRequire(import.meta.url)
  const local = join(homedir(), 'Applications/ChatGPT.app/Contents/Resources/cua_node/lib/node_modules/playwright-core')
  const { chromium } = require(process.env.PLAYWRIGHT_CORE || (existsSync(local) ? local : 'playwright-core'))
  const mac = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  const temp = isolate('browser')
  let browser
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME_BIN || (existsSync(mac) ? mac : undefined),
      headless: true, env: temp.options.env, chromiumSandbox: true, timeout: 15000
    })
    const context = await browser.newContext({ locale: 'zh-CN', viewport: { width: 1180, height: 740 } })
    await context.route('**/*', route => {
      const { protocol, hostname } = new URL(route.request().url())
      return protocol === 'file:' || hostname === '127.0.0.1' ? route.continue() : route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8500)
    await run(page, context)
  } finally {
    try { await browser?.close() } finally { temp.clean() }
  }
}
