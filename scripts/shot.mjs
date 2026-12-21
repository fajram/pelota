#!/usr/bin/env node
// Screenshot the running app (npm run dev) for visual checks.
//
//   node scripts/shot.mjs                         → shots/board.png
//   node scripts/shot.mjs --dark --out shots/dark.png
//
// Options: --url (default http://localhost:5173), --width/--height (1440x900).
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { parseArgs } from 'node:util'

const { values: o } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:5173' },
    out: { type: 'string', default: 'shots/board.png' },
    width: { type: 'string', default: '1440' },
    height: { type: 'string', default: '900' },
    dark: { type: 'boolean', default: false },
  },
})

const browser = await chromium.launch()
const page = await browser.newPage({
  viewport: { width: Number(o.width), height: Number(o.height) },
  deviceScaleFactor: 2,
  colorScheme: o.dark ? 'dark' : 'light',
})
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))

await page.goto(o.url)
await page.waitForSelector('.react-flow__node, .board-empty')
await page.evaluate(() => document.fonts.ready)
await page.waitForTimeout(400)

mkdirSync(dirname(o.out), { recursive: true })
await page.screenshot({ path: o.out })
await browser.close()

console.log(`Saved ${o.out}`)
if (errors.length) {
  console.error('Console errors:\n' + errors.map((e) => '  ' + e).join('\n'))
  process.exit(1)
}
