// Portal feature browser scenario against a running build (default http://127.0.0.1:4173).
// Usage: node e2e/portals.mjs [baseUrl]
// Resolves playwright from the project node_modules, /tmp/pw128, or the legacy
// /tmp/npm-cache npx root. Point CHROME_BIN at a Chromium binary if needed.
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
const require = createRequire(import.meta.url)
let chromium
try {
  chromium = require('playwright').chromium
} catch {
  const candidates = [
    '/tmp/pw128/node_modules/playwright',
    '/tmp/npm-cache/_npx/playwright-root/node_modules/playwright',
  ]
  for (const c of candidates) {
    if (existsSync(c)) {
      chromium = require(c).chromium
      break
    }
  }
}
if (!chromium) {
  console.error('playwright not resolvable; install it or set NODE_PATH')
  process.exit(2)
}

const base = process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:4173'
const EXE = process.env.CHROME_BIN || undefined

const results = []
function check(name, ok, detail = '') {
  results.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`)
}

const browser = await chromium.launch({
  executablePath: EXE,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-crash-reporter', '--no-crashpad'],
})
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (err) => errors.push(String(err)))
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text())
})

await page.goto(base, { waitUntil: 'networkidle' })
await page.evaluate(async () => { indexedDB.deleteDatabase('marble-lab') })
await page.reload({ waitUntil: 'networkidle' })
await page.waitForTimeout(700)

async function d2s(x, y) {
  return page.evaluate(([dx, dy]) => {
    const c = document.querySelector('.stage-card canvas')
    const r = c.getBoundingClientRect()
    const W = 960
    const H = 600
    const s = Math.min(r.width / W, r.height / H)
    const ox = (r.width - W * s) / 2
    const oy = (r.height - H * s) / 2
    return { x: r.left + ox + dx * s, y: r.top + oy + dy * s }
  }, [x, y])
}
async function drag(fx, fy, tx, ty) {
  const a = await d2s(fx, fy)
  const b = await d2s(tx, ty)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 12 })
  await page.mouse.up()
  await page.waitForTimeout(250)
}

// 1) The portal seed tab exists and the canvas renders the pair.
const portalTab = page.locator('.level-tab', { hasText: '传送门循环' })
check('portal seed tab visible', (await portalTab.count()) === 1)
await portalTab.click()
await page.waitForTimeout(300)
const portalRowsBefore = await page.locator('.portal-pair-row').count()
check('seed has one portal pair row', portalRowsBefore === 1, `${portalRowsBefore}`)
const canvasHasPortalPaint = await page.evaluate(() => {
  const c = document.querySelector('.stage-card canvas')
  const ctx = c.getContext('2d')
  const data = ctx.getImageData(0, 0, c.width, c.height).data
  // Fuchsia portal color #e879f9 = (232,121,249); look for nearby pixels.
  let hits = 0
  for (let i = 0; i < data.length; i += 4) {
    if (Math.abs(data[i] - 232) < 40 && Math.abs(data[i + 1] - 121) < 60 && Math.abs(data[i + 2] - 249) < 40) hits += 1
  }
  return hits > 200
})
check('canvas paints portal doors (fuchsia pixels)', canvasHasPortalPaint)

// 2) Set the per-run portal budget to 3 and playback 4x, then launch.
const playbackCard = page.locator('.card').filter({ hasText: '物理与播放' })
const budgetInput = playbackCard.locator('.field').filter({ hasText: '穿门预算' }).locator('input')
await budgetInput.fill('3')
await budgetInput.press('Enter')
await page.waitForTimeout(150)
await playbackCard.locator('.speed-group button', { hasText: '4×' }).click()
await page.waitForTimeout(100)

await page.locator('button', { hasText: '发射' }).first().click()

// 3) The run must stop on the budget verdict, not win or hang.
let pill = ''
try {
  await page.waitForFunction(
    () => document.querySelector('.toolbar .phase-pill')?.textContent?.includes('穿门预算停止'),
    null,
    { timeout: 25000 },
  )
  pill = (await page.locator('.toolbar .phase-pill').first().textContent()) ?? ''
} catch {
  pill = (await page.locator('.toolbar .phase-pill').first().textContent().catch(() => '')) ?? ''
}
check('portal run reaches budget-stop phase', pill.includes('穿门预算停止'), pill)

const budgetBanner = await page.locator('.reason.portal-banner.budget').count()
check('budget banner with reason visible', budgetBanner >= 1)

// 4) The log contains three expanded portal events with door numbers and positions.
await page.waitForTimeout(400)
const portalContacts = await page.locator('.contact.portal-contact').count()
check('log has 3 portal traversal rows', portalContacts === 3, `${portalContacts}`)
const logText = (await page.locator('.contact-list').first().textContent()) ?? ''
check('log names the directed doors', logText.includes('入口门 A') && logText.includes('出口门 B'), logText.slice(0, 120))
check('log records entry/exit coordinates and s', logText.includes('s=') && logText.includes('→ 出口'))
check('log records transformed velocities', logText.includes('入射') && logText.includes('出射'))
const metricPortal = await page.locator('.metric', { hasText: '穿门次数' }).locator('.value').first().textContent()
check('portal metric reads 3', (metricPortal ?? '').trim() === '3', metricPortal ?? '')

// 5) No spurious launch errors and no console/page errors.
const errBanner = await page.locator('.reason').filter({ hasText: '无法发射' }).count()
check('no launch error banner', errBanner === 0)
check('no console/page errors', errors.length === 0, errors.slice(0, 3).join(' | '))

// 6) Editor flow: create a second pair by dragging door A in a free top-left area,
//    then undo with Ctrl+Z removes it (history wiring end-to-end).
await page.locator('.card').filter({ hasText: '关卡' }).locator('.tool', { hasText: '新传送门对' }).click()
await page.waitForTimeout(150)
await drag(120, 120, 260, 120)
await page.waitForTimeout(400)
const pairRowsAfterCreate = await page.locator('.portal-pair-row').count()
check('dragging creates a second portal pair', pairRowsAfterCreate === 2, `${pairRowsAfterCreate}`)
const toastText = (await page.locator('.toast').first().textContent().catch(() => '')) ?? ''
check('creation toast confirms pair', toastText.includes('传送门'), toastText.slice(0, 80))
await page.keyboard.press('Control+z')
await page.waitForTimeout(400)
const pairRowsAfterUndo = await page.locator('.portal-pair-row').count()
check('Ctrl+Z undoes portal pair creation', pairRowsAfterUndo === 1, `${pairRowsAfterUndo}`)
await page.keyboard.press('Control+Shift+Z')
await page.waitForTimeout(400)
const pairRowsAfterRedo = await page.locator('.portal-pair-row').count()
check('Ctrl+Shift+Z redoes portal pair creation', pairRowsAfterRedo === 2, `${pairRowsAfterRedo}`)
// Undo again to leave the seed document clean for any later check.
await page.keyboard.press('Control+z')
await page.waitForTimeout(200)

check('no errors after editor undo/redo', errors.length === 0, errors.slice(0, 3).join(' | '))

await browser.close()
const failures = results.filter((r) => !r.ok)
console.log(`\n${results.length - failures.length}/${results.length} portal e2e checks passed`)
process.exit(failures.length === 0 ? 0 : 1)
