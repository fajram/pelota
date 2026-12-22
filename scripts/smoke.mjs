#!/usr/bin/env node
// End-to-end smoke test: the canvas, the local API, the MCP server (as an agent sees it), and the
// Claude Code hook, all against a throwaway data folder. Starts its own dev server; your
// ~/.pelota is never touched.  `npm run smoke`
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, utimesSync, writeFileSync, appendFileSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'primer-smoke-')))
const FILE = join(HOME, 'pelota.json')
const PORT = 5199
const URL = `http://localhost:${PORT}`
const REPO = join(HOME, 'code', 'primer-site')
const TRASH = join(HOME, 'Trash')
const WORKSPACES = join(HOME, 'home', 'Pelota')
mkdirSync(REPO, { recursive: true })
mkdirSync(TRASH, { recursive: true })
// The smoke test reads boards the way the server does (they live in folders now).
Object.assign(process.env, { PELOTA_HOME: HOME, PELOTA_WORKSPACES: WORKSPACES, PELOTA_TRASH: TRASH })
const { readState } = await import('../server/db.ts')

// ---------- Fixture: two boxes on one board, in the old single-file format (migrated on first read) ----------
writeFileSync(
  FILE,
  JSON.stringify({
    version: 1,
    boards: [
      {
        id: 'b1',
        name: 'Side projects',
        nodes: [
          { id: 'site', type: 'primer', position: { x: 0, y: 0 }, width: 480, height: 280, data: { title: 'Website relaunch', agentsMd: '# AGENTS.md\n\n## Goal\nShip the new site.\n', folders: [] } },
          { id: 'app', type: 'primer', position: { x: 620, y: 0 }, width: 420, height: 260, data: { title: 'Mobile app', agentsMd: '# AGENTS.md\n', folders: [], log: [{ id: 'h0', at: '2026-12-01T10:00:00Z', by: 'ChatGPT', text: 'Chose Expo for the app.' }] } },
          { id: 'i1', type: 'idea', parentId: 'site', position: { x: 24, y: 64 }, data: { text: 'Keep the old URLs working' } },
        ],
      },
    ],
  }),
)
const disk = () => readState()
const diskNodes = (board = 'b1') => disk().boards.find((b) => b.id === board).nodes
const diskBox = (id) => disk().boards.flatMap((b) => b.nodes).find((n) => n.id === id)

let failed = 0
const check = (c, m) => {
  if (!c) failed++
  console.log((c ? 'PASS ' : 'FAIL ') + m)
}
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms
  for (;;) {
    try {
      if (await fn()) return true
    } catch {
      // not yet
    }
    if (Date.now() > end) return false
    await new Promise((r) => setTimeout(r, 100))
  }
}

// ---------- A fake home and a fake `claude` CLI, so Connect never touches your real apps ----------
const FAKE_HOME = join(HOME, 'home')
const BIN = join(HOME, 'bin')
const CLAUDE_LOG = join(HOME, 'claude-calls.txt')
mkdirSync(join(FAKE_HOME, '.codex'), { recursive: true })
writeFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other"\n')
writeFileSync(join(FAKE_HOME, '.codex', 'AGENTS.md'), '# My rules\n\nUse British spelling.\n')
// A skill an older Pelota wrote (consolidate is now stack): connecting again removes it
mkdirSync(join(FAKE_HOME, '.codex', 'skills', 'pelota-consolidate'), { recursive: true })
writeFileSync(join(FAKE_HOME, '.codex', 'skills', 'pelota-consolidate', 'SKILL.md'), '---\nname: pelota-consolidate\n---\n')
writeFileSync(join(FAKE_HOME, '.codex', 'hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] } }))
mkdirSync(BIN)
writeFileSync(join(BIN, 'codex'), '#!/bin/sh\nexit 0\n')
chmodSync(join(BIN, 'codex'), 0o755)
writeFileSync(join(BIN, 'opencode'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
writeFileSync(
  join(BIN, 'claude'),
  // With claude-fail present, installing the plugin fails the way a broken marketplace does.
  `#!/bin/sh\necho "$*" >> "${CLAUDE_LOG}"\nif [ -f "${join(HOME, 'claude-fail')}" ] && [ "$1 $2" = "plugin install" ]; then echo 'Error: Marketplace "pelota" not found' >&2; exit 1; fi\nif [ "$1 $2" = "plugin install" ]; then touch "${join(HOME, 'claude-installed')}"; fi\nif [ "$1 $2" = "plugin uninstall" ]; then rm -f "${join(HOME, 'claude-installed')}"; [ -f "${join(HOME, 'claude-slow')}" ] && sleep 3; fi\nif [ "$1 $2" = "plugin list" ]; then\n  if [ -f "${join(HOME, 'claude-installed')}" ]; then echo "[{\\"id\\":\\"pelota@pelota\\",\\"enabled\\":true$(cat "${join(HOME, 'claude-folder')}" 2>/dev/null)}]"; else echo '[]'; fi\nfi\n`,
)
chmodSync(join(BIN, 'claude'), 0o755)

// ---------- Dev server and an agent (MCP client, named like Claude Code) ----------
const env = { ...process.env, PELOTA_HOME: HOME, PELOTA_WORKSPACES: WORKSPACES, PELOTA_TRASH: TRASH }
const LAUNCH_LOG = join(HOME, 'launches.txt')
const PICKED = join(HOME, 'code', 'mobile-app')
mkdirSync(PICKED, { recursive: true })
const viteEnv = { ...env, EDITOR: 'code', VISUAL: '', PELOTA_LAUNCH_AGENTS: join(HOME, 'LaunchAgents'), HOME: FAKE_HOME, PATH: `${BIN}:${process.env.PATH}`, PELOTA_LAUNCH_LOG: LAUNCH_LOG, PELOTA_PICK_FOLDER: PICKED, PELOTA_PICK_FILE: join(HOME, 'pick.txt'), PELOTA_FIND_ROOTS: `${join(HOME, 'code')}:${join(HOME, 'elsewhere')}`, PELOTA_TRACE: '1' }
viteEnv.PELOTA_TEST_VSCODE = join(FAKE_HOME, 'Applications/Development/VS Code Renamed.app')
const vite = spawn('node_modules/.bin/vite', ['--port', String(PORT), '--strictPort', '--bypass-lock'], { env: viteEnv, stdio: 'pipe' })
let viteOut = ''
vite.stdout.on('data', (d) => (viteOut += d))
vite.stderr.on('data', (d) => (viteOut += d))
if (!(await until(() => viteOut.includes('ready'), 20000))) throw new Error(`Vite didn't start:\n${viteOut}`)

const agent = new Client({ name: 'claude-code', version: 'test' })
await agent.connect(new StdioClientTransport({ command: 'node', args: ['server/mcp.ts'], env }))
const call = async (name, args = {}) => {
  const r = await agent.callTool({ name, arguments: args })
  return { text: r.content[0].text, error: !!r.isError }
}

const b = await chromium.launch()
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(e.message))
page.on('console', (m) => m.type() === 'error' && !m.text().includes('Failed to load resource') && errors.push(m.text()))
const box = (title) => page.locator('.primer', { hasText: title }).first()

try {
  await page.goto(URL)
  await page.waitForSelector('.react-flow__node')
  check((await page.locator('.primer').count()) === 2, 'the canvas loads boxes from the data file')
  const migrated = diskNodes().find((n) => n.id === 'h0')
  check(migrated?.type === 'idea' && migrated.parentId === 'app' && migrated.data.by === 'ChatGPT' && !('log' in diskBox('app').data), 'an old handoff log becomes signed post-its')
  const agentsFile = (boxId) => diskNodes().find((n) => n.type === 'file' && n.parentId === boxId && n.data.guide)
  check(!!agentsFile('site') && !!agentsFile('app') && !('agentsMd' in diskBox('site').data), 'every box has an AGENTS.md file (old ones moved into it)')
  check(diskBox('site').data.folder === join(WORKSPACES, 'Website relaunch') && readFileSync(join(WORKSPACES, 'Website relaunch', 'AGENTS.md'), 'utf8').includes('Ship the new site'), 'old data moves into folders: each board gets one, with its AGENTS.md')
  check(readdirSync(join(WORKSPACES, 'Website relaunch', 'pelota', 'notes')).includes('keep-the-old-urls-working.md'), 'and every post-it is a file in pelota/notes')
  check(readdirSync(HOME).some((f) => f.startsWith('backup-')), 'the old data file is kept as a backup')
  check((await page.locator('.file-card.is-agents-md').count()) === 2, 'and it shows as a file card in the box')
  check(['documents', 'images', 'files'].every((dir) => !existsSync(join(WORKSPACES, 'Website relaunch', 'pelota', dir))), 'file folders appear only when needed')
  const sq = await page.locator('.idea', { hasText: 'Keep the old URLs' }).boundingBox()
  check(Math.round(sq.width) === Math.round(sq.height), 'post-its are square')

    // A new board says what comes next, once: start with the canvas. Checked first, before the suite
    // opens any agent: one running anywhere ends the banner for good.
    {
      const canvasesBefore = disk().boards.length
      const ctx2 = await b.newContext({ viewport: { width: 1440, height: 900 } }) // its own localStorage: nothing closed yet
      const p2 = await ctx2.newPage()
      await p2.goto(URL)
      await p2.waitForSelector('.react-flow__node')
      await p2.locator('.board-switch').click()
      await p2.locator('.board-menu .board-new').click()
      await p2.waitForSelector('.board-empty')
      const startTip = p2.locator('.start-tip')
      // The first canvas has agents' post-its, which already ended the banner for this browser: start over on the empty one
      check((await p2.evaluate(() => localStorage.getItem('pelota.startTipDone'))) === '1', "a canvas an agent has worked on ends the new-board banner for good")
      await p2.evaluate(() => localStorage.removeItem('pelota.startTipDone'))
      await p2.locator('.react-flow__pane').dblclick({ position: { x: 500, y: 400 } })
      await p2.waitForTimeout(600)
      await p2.keyboard.type('Banner board')
      await p2.keyboard.press('Enter')
      const bannerBox = p2.locator('.primer', { hasText: 'Banner board' })
      await bannerBox.locator('button', { hasText: 'Keep in ~/Pelota' }).waitFor()
      check((await startTip.count()) === 0, 'a board still asking where it lives has no banner yet')
      await bannerBox.locator('button', { hasText: 'Keep in ~/Pelota' }).click()
      check(
        (await until(() => startTip.count().then((c) => c === 1))) && (await startTip.locator('p').textContent()) === 'Sketch an idea, drop a screenshot or double-click to write a post-it.',
        'a new board with no agent yet says what comes next: start with the canvas',
      )
      await startTip.locator('.sample-tip-close').click()
      check((await startTip.count()) === 0 && (await p2.evaluate(() => localStorage.getItem('pelota.startTipDone'))) === '1', 'its × closes it for good')
      await p2.evaluate(() => localStorage.removeItem('pelota.startTipDone'))
      await p2.reload()
      await p2.waitForSelector('.react-flow__pane')
      if (!(await until(() => bannerBox.count().then((c) => c === 1), 3000))) {
        await p2.locator('.board-switch').click()
        await p2.locator('.board-row').last().locator('button[role="menuitemradio"]').click()
      }
      await startTip.waitFor()
      await call('add_note', { board: 'Banner board', text: 'An agent was here' })
      check(
        (await until(() => startTip.count().then((c) => c === 0))) && (await until(() => p2.evaluate(() => localStorage.getItem('pelota.startTipDone') === '1'))),
        'and it goes once an agent has worked on the canvas, remembered from then on',
      )
      // Two MCP sessions read the same post-it while its canvas editor is open.
      const original = p2.locator('.idea', { hasText: 'An agent was here' })
      await original.dblclick()
      const field = p2.locator('.idea textarea')
      await field.waitFor()
      const shared = disk().boards.flatMap(b => b.nodes).find(n => n.data.text === 'An agent was here').id
      const other = new Client({ name: 'codex', version: 'test' })
      await other.connect(new StdioClientTransport({ command: 'node', args: ['server/mcp.ts'], env }))
      try {
        await other.callTool({ name: 'get_board', arguments: { board: 'Banner board' } })
        await call('update_note', { id: shared, text: 'First agent revision' })
        const stale = await other.callTool({ name: 'update_note', arguments: { id: shared, text: 'Stale revision' } })
        check(stale.isError && stale.content[0].text.includes('changed'), 'a stale agent must reread before replacing newer text')
      } finally {
        await other.close()
      }
      await field.fill('My concurrent revision')
      await p2.evaluate(() => window.saveCanvasBeforeQuit())
      await p2.reload()
      await p2.getByText('My concurrent revision', { exact: true }).waitFor()
      check(await p2.getByText('First agent revision', { exact: true }).count() === 1, 'both versions of a concurrent post-it edit survive reload')
      await p2.locator('.idea', { hasText: 'My concurrent revision' }).dblclick()
      await p2.route('**/api/patch', route => route.abort())
      await field.fill('Retry this draft')
      await p2.locator('.board-switch').click()
      await p2.locator('.board-row').first().locator('button[role="menuitemradio"]').click()
      await p2.waitForSelector('.toast')
      check(await p2.getByText('Retry this draft', { exact: true }).count() === 1, 'a failed save keeps the draft on its canvas instead of switching')
      await p2.unroute('**/api/patch')
      check(await p2.evaluate(() => window.saveCanvasBeforeQuit()), 'the draft can be retried after a failed switch')
      // Hold back autosave and kill just this renderer, bypassing unload handlers.
      const writer = await ctx2.newPage()
      await writer.goto(URL)
      await writer.locator('.idea', { hasText: 'Retry this draft' }).dblclick()
      await writer.route('**/api/patch', route => route.abort())
      await writer.locator('.idea textarea').fill('Interrupted before save')
      await p2.reload()
      await p2.getByText('Retry this draft', { exact: true }).waitFor()
      check(diskBox(shared).data.text === 'Retry this draft', 'a second window leaves live drafts alone')
      const session = await ctx2.newCDPSession(writer)
      const crashed = writer.waitForEvent('crash')
      void session.send('Page.crash').catch(() => {})
      await crashed
      await writer.close()
      await p2.reload()
      await p2.getByText('Interrupted before save', { exact: true }).waitFor()
      check(diskBox(shared).data.text === 'Interrupted before save' &&
        await p2.evaluate(() => !Object.keys(localStorage).some(k => k.startsWith('pelota.draft.'))),
        'after a crash the next window saves the draft and clears its local copy')
      const root = p2.locator('.idea', { hasText: 'Interrupted before save' })
      await root.click()
      await p2.keyboard.press('Tab')
      await field.fill('Recover the draft')
      await p2.keyboard.press('Tab')
      await field.fill('Check the saved file')
      await p2.keyboard.press('Enter')
      await field.fill('Temporary sibling')
      await p2.keyboard.press('Shift+Enter')
      check((await field.inputValue()).includes('\n'), 'Shift-Enter keeps editing a multiline branch')
      await p2.keyboard.press('Escape')
      await p2.evaluate(() => window.saveCanvasBeforeQuit())
      const siblings = disk().boards.flatMap(b => b.nodes).filter(n => ['Check the saved file', 'Temporary sibling'].includes(n.data.text?.trim()))
      check(siblings.length === 2 && siblings[0].data.branchFrom && siblings[0].data.branchFrom === siblings[1].data.branchFrom,
        'Enter in a branch editor creates a sibling with the same parent')
      await p2.keyboard.press('Meta+z')
      check(await until(async () => await p2.locator('.branches .branch-line').count() === 2), 'undo removes the sibling alone')
      await p2.locator('.idea', { hasText: 'Check the saved file' }).click()
      await p2.keyboard.press('Enter')
      await p2.locator('.idea textarea:focus').waitFor()
      check(await field.count() === 1 && await field.inputValue() === '', 'Enter on a selected child opens an empty sibling')
      await p2.keyboard.press('Escape')
      await p2.evaluate(() => window.saveCanvasBeforeQuit())
      check(await field.count() === 0 && await p2.locator('.branches .branch-line').count() === 2, 'Escape removes an empty sibling and its connection')
      const child = disk().boards.flatMap(b => b.nodes).find(n => n.data.text === 'Recover the draft')
      check(child?.data.branchFrom === shared && await p2.locator('.branches .branch-line').count() === 2,
        'Tab branches from a selected post-it and again from its editor')
      await call('add_note', { board: 'Banner board', branchFrom: shared, text: 'Review changes' })
      const report = await call('get_board', { board: 'Banner board' })
      check(report.text.includes('branch of ' + shared) && await until(async () => await p2.locator('.branches .branch-line').count() === 3),
        'an agent can read and extend a branch')
      const area = await bannerBox.boundingBox()
      await p2.mouse.move(area.x + 60, area.y + area.height - 15)
      await p2.keyboard.press('h')
      const title = 'Things to check before the next release'
      await p2.locator('.heading textarea').fill(title)
      await p2.locator('.heading textarea').blur()
      const label = p2.locator('.heading h3')
      await label.click()
      const grip = await p2.locator('.heading-grip').boundingBox()
      const start = await label.boundingBox()
      await p2.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
      await p2.mouse.down()
      await p2.mouse.move(start.x + start.width / 2, grip.y + grip.height / 2, { steps: 8 })
      await p2.mouse.up()
      check(await until(() => disk().boards.flatMap(b => b.nodes).some(n => n.data.text === title && n.data.wrap && n.height > 32)),
        'dragging a heading narrower saves its wrapped height without inserting newlines')
      await p2.reload()
      await p2.waitForSelector('.heading.wrap')
      check(await label.textContent() === title && await p2.locator('.branches .branch-line').count() === 3,
        'branches and wrapped headings survive reload')
      if (process.env.PELOTA_BRANCH_SHOTS) {
        await label.click()
        for (const colorScheme of ['dark', 'light']) {
          await p2.emulateMedia({ colorScheme })
          await p2.waitForTimeout(400)
          await p2.screenshot({ path: process.env.PELOTA_BRANCH_SHOTS + '-' + colorScheme + '.png' })
        }
      }
      const middle = p2.locator('.idea', { hasText: 'Recover the draft' })
      const leafNote = p2.locator('.idea', { hasText: 'Check the saved file' })
      const leafStart = await leafNote.boundingBox()
      const subtree = await middle.boundingBox()
      await p2.keyboard.down('Shift')
      await p2.mouse.move(subtree.x + 40, subtree.y + 50)
      await p2.mouse.down()
      await p2.mouse.move(subtree.x + 50, subtree.y + 70, { steps: 5 })
      await p2.mouse.up()
      await p2.keyboard.up('Shift')
      const shifted = await leafNote.boundingBox()
      const movedParent = await middle.boundingBox()
      const dx = movedParent.x - subtree.x, dy = movedParent.y - subtree.y
      check(dx > 4 && dy > 10 && Math.abs(shifted.y - leafStart.y - dy) < 1 && Math.abs(shifted.x - leafStart.x - dx) < 1,
        'Shift-drag moves the descendants with their parent')
      await p2.keyboard.press('Meta+z')
      check(await until(async () => Math.abs((await leafNote.boundingBox()).y - leafStart.y) < 1), 'one undo restores the branch')
      const pos = await middle.boundingBox()
      const strokes = () => p2.locator('.branches .branch-line').evaluateAll(paths => paths.map(p => p.getAttribute('d')).join())
      const beforeDrag = await strokes()
      await p2.mouse.move(pos.x + 40, pos.y + 50)
      await p2.mouse.down()
      await p2.mouse.move(pos.x + 60, pos.y + 65, { steps: 5 })
      await p2.mouse.up()
      check(await strokes() !== beforeDrag, 'connectors follow a dragged post-it')
      await middle.locator('.card-more').click()
      await p2.getByRole('menuitem', { name: 'Tidy branch' }).click()
      check(await until(async () => Math.abs((await middle.boundingBox()).y - (await leafNote.boundingBox()).y) < 1),
        'Tidy branch aligns a single child with its parent')
      await p2.keyboard.press('Meta+z')
      check(await until(async () => Math.abs((await leafNote.boundingBox()).y - leafStart.y) < 1), 'one undo restores the previous layout')
      await middle.locator('.card-more').click()
      check(await p2.locator('svg.branch-key[aria-label="Tab"][fill="none"]').count() === 1 && !await p2.getByText('Copy text', { exact: true }).count(),
        'the post-it menu shows the Tab symbol and omits Copy text')
      if (process.env.PELOTA_BRANCH_SHOTS) {
        for (const colorScheme of ['dark', 'light']) {
          await p2.emulateMedia({ colorScheme })
          await p2.locator('.card-menu').screenshot({ path: process.env.PELOTA_BRANCH_SHOTS + '-menu-' + colorScheme + '.png' })
        }
      }
      await p2.getByRole('menuitem', { name: 'Disconnect' }).click()
      check(await p2.locator('.branches .branch-line').count() === 2 && await middle.count() === 1,
        'disconnect removes only the incoming stroke')
      await p2.keyboard.press('Meta+z')
      check(await until(async () => await p2.locator('.branches .branch-line').count() === 3), 'undo restores the branch')
      await middle.locator('.card-more').click()
      await p2.getByRole('menuitem', { name: /^Branch/ }).click()
      await field.fill('Recheck')
      await p2.keyboard.press('Escape')
      check(await p2.locator('.branches .branch-line').count() === 4, 'Branch in the post-it menu creates another child')
      await p2.evaluate(() => window.saveCanvasBeforeQuit())
      const branchCanvas = join(diskBox(child.parentId).data.folder, 'pelota', 'board.canvas')
      const snapshot = JSON.parse(readFileSync(branchCanvas, 'utf8'))
      const fromPelota = snapshot.edges.find(e => e.toNode === child.id && e.fromNode === shared)
      check(!!fromPelota, 'the branch is an edge in the Obsidian canvas')
      snapshot.edges = snapshot.edges.filter(e => e.id !== fromPelota.id)
      writeFileSync(branchCanvas, JSON.stringify(snapshot))
      check(await until(async () => await p2.locator('.branches .branch-line').count() === 3), 'removing an edge in Obsidian disconnects it in Pelota')
      snapshot.edges.push({ id: 'custom-edge', fromNode: shared, toNode: child.id, label: 'review' })
      writeFileSync(branchCanvas, JSON.stringify(snapshot))
      check(await until(async () => await p2.locator('.branches .branch-line').count() === 4), 'an Obsidian connection appears in Pelota without reload')
      const startNote = p2.locator('.idea', { hasText: 'First agent revision' })
      const endNote = p2.locator('.idea', { hasText: 'Review changes' })
      const handle = startNote.locator('~ .branch-handle[data-side="right"]')
      const opacity = () => handle.evaluate(el => Number(getComputedStyle(el, '::after').opacity))
      const beginConnection = async () => {
        const from = await startNote.boundingBox()
        await p2.mouse.move(from.x + from.width, from.y + from.height / 2)
        await p2.mouse.down()
        const to = await endNote.boundingBox()
        await p2.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 6 })
      }
      await startNote.hover()
      check(await opacity() === 0, 'the branch dot stays hidden over the center of a post-it')
      const from = await startNote.boundingBox()
      await p2.mouse.move(from.x + from.width, from.y + from.height / 2)
      check(await until(async () => await opacity() > 0.9), 'the dot appears near the right midpoint without selecting the post-it')
      await p2.mouse.down()
      await p2.mouse.move(40, 140, { steps: 6 })
      await p2.mouse.up()
      check(await p2.locator('.branches .branch-line').count() === 4, 'dropping a connection on empty space cancels it')
      const leftDot = endNote.locator('~ .branch-handle[data-side="left"]')
      const rightDot = endNote.locator('~ .branch-handle[data-side="right"]')
      const endBox = await endNote.boundingBox()
      await p2.mouse.move(endBox.x, endBox.y + endBox.height / 2)
      check(await until(async () => await leftDot.evaluate(el => Number(getComputedStyle(el, '::after').opacity) > 0.9)) &&
        await rightDot.evaluate(el => getComputedStyle(el, '::after').opacity === '0'), 'only the near dot appears at the left midpoint')
      if (process.env.PELOTA_BRANCH_SHOTS) {
        for (const colorScheme of ['light', 'dark']) {
          await p2.emulateMedia({ colorScheme })
          await p2.screenshot({ animations: 'disabled', path: process.env.PELOTA_BRANCH_SHOTS + '-left-' + colorScheme + '.png' })
        }
      }
      await p2.mouse.down()
      await p2.mouse.move(from.x + from.width / 2, from.y + from.height / 2, { steps: 6 })
      await p2.mouse.up()
      await p2.evaluate(() => window.saveCanvasBeforeQuit())
      const leftId = await startNote.evaluate(el => el.closest('.react-flow__node').dataset.id)
      const rightId = await endNote.evaluate(el => el.closest('.react-flow__node').dataset.id)
      check(JSON.parse(readFileSync(branchCanvas, 'utf8')).edges.some(e => e.fromNode === rightId && e.toNode === leftId),
        'dragging the left dot connects right to left, preserving direction')
      await p2.keyboard.press('Meta+z')
      await p2.evaluate(() => window.saveCanvasBeforeQuit())
      await beginConnection()
      check(await p2.locator('.branch-target').count() === 1 && await p2.locator('.branch-preview').count() === 1,
        'the target lights up and a stroke follows the pointer')
      if (process.env.PELOTA_BRANCH_SHOTS) {
        for (const colorScheme of ['dark', 'light']) {
          await p2.emulateMedia({ colorScheme })
          await p2.waitForTimeout(180)
          await p2.screenshot({ path: process.env.PELOTA_BRANCH_SHOTS + '-drag-' + colorScheme + '.png' })
        }
      }
      await p2.keyboard.press('Escape')
      await p2.mouse.up()
      check(await p2.locator('.branch-target,.branch-preview').count() === 0 && await p2.locator('.branches .branch-line').count() === 4,
        'Escape clears the target and cancels the gesture')
      await beginConnection()
      await p2.mouse.up()
      check(await p2.locator('.branches .branch-line').count() === 5, 'dragging between existing notes adds a second incoming connection')
      await p2.keyboard.press('Meta+z')
      check(await p2.locator('.branches .branch-line').count() === 4, 'one undo removes only the new connection')
      await p2.getByRole('button', { name: 'Zoom out' }).click()
      await p2.waitForTimeout(300)
      await beginConnection()
      await p2.mouse.up()
      await beginConnection()
      await p2.mouse.up()
      await p2.evaluate(() => window.saveCanvasBeforeQuit())
      await p2.reload()
      check(await until(async () => await p2.locator('.branches .branch-line').count() === 5),
        'connecting at reduced zoom survives reload without duplicate edges')
      const noteCount = await p2.locator('.idea').count()
      const pickLine = async () => {
        const point = await p2.locator(`.branch[data-from="${leftId}"][data-to="${rightId}"] .branch-hit`).evaluate(path => {
          const length = path.getTotalLength()
          const { x, y } = path.getPointAtLength(Math.max(length / 2, length - 20)).matrixTransform(path.getScreenCTM())
          return { x, y }
        })
        await p2.mouse.click(point.x, point.y)
        return p2.locator('.branch:focus .branch-line')
      }
      const selectedLine = await pickLine()
      check(await selectedLine.count() === 1 && await selectedLine.evaluate(el => {
        const style = getComputedStyle(el)
        return !el.closest('svg').querySelector('polygon') && style.strokeWidth === '1px' &&
          style.stroke !== 'none' && style.stroke !== getComputedStyle(el.closest('svg')).stroke &&
          style.strokeDasharray === 'none' && style.animationName === 'none'
      }), 'a solid 1px connection selects independently without arrows or replay')
      if (process.env.PELOTA_BRANCH_SHOTS) {
        for (const colorScheme of ['light', 'dark']) {
          await p2.emulateMedia({ colorScheme })
          await p2.screenshot({ animations: 'disabled', path: process.env.PELOTA_BRANCH_SHOTS + '-selected-' + colorScheme + '.png' })
        }
      }
      for (const key of ['Backspace', 'Delete']) {
        if (key === 'Delete') await pickLine()
        await p2.keyboard.press(key)
        await p2.evaluate(() => window.saveCanvasBeforeQuit())
        const after = JSON.parse(readFileSync(branchCanvas, 'utf8'))
        check(await p2.locator('.branches .branch-line').count() === 4 && after.edges.length === 4 &&
          await p2.locator('.idea').count() === noteCount && after.edges.some(e => e.id === 'custom-edge'),
          key + ' removes only the selected connection and preserves the notes and other links')
        await p2.keyboard.press('Meta+z')
        check(await until(async () => await p2.locator('.branches .branch-line').count() === 5), 'undo restores the selected connection')
      }
      // Leave things as they were: back to the first canvas, and the one made here deleted
      await p2.locator('.board-switch').click()
      await p2.locator('.board-row').first().locator('button[role="menuitemradio"]').click()
      await p2.locator('.board-switch').click()
      const madeRow = p2.locator('.board-row:not(.is-current)').last()
      await madeRow.hover()
      p2.once('dialog', (d) => d.accept())
      await madeRow.locator('.board-delete').click()
      await until(() => disk().boards.length === canvasesBefore)
      await ctx2.close()
    }

  // 1. The person adds an idea → saved to disk
  const sb = await box('Website relaunch').boundingBox()
  await page.mouse.dblclick(sb.x + 300, sb.y + sb.height - 40)
  await page.waitForSelector('.idea textarea:focus')
  await page.keyboard.type('Launch checklist before Friday')
  await page.keyboard.press('Enter')
  check(
    await until(() => diskNodes().some((n) => n.data.text === 'Launch checklist before Friday' && n.parentId === 'site')),
    "the person's idea is saved to disk, inside its box",
  )
  const mine = page.locator('.idea', { hasText: 'Launch checklist before Friday' })
  check(
    await until(() => mine.locator('.idea-by').textContent().then((t) => t === 'You', () => false)) &&
      (await mine.locator('footer .avatar').count()) === 0,
    'the author line shows You without an avatar',
  )
  check((await page.locator('.file-card.is-agents-md footer').count()) === 0, 'AGENTS.md has no signature: it belongs to the project')

  // 2. The agent sees it
  const tools = (await agent.listTools()).tools.map((t) => t.name)
  check(['list_boards', 'get_board', 'add_note', 'update_note', 'remove_note', 'link_folder', 'search'].every((t) => tools.includes(t)) && !tools.includes('save_handoff'), 'the MCP server offers post-it tools (no handoffs)')
  check(!tools.some((t) => t.includes('box')), "agents' tools say board, not box (list_boards, get_board, create_board)")
  const got = await call('get_board', { board: 'website' })
  check(got.text.includes('Ship the new site') && got.text.includes('Launch checklist before Friday'), 'an agent reads the box: AGENTS.md and the new idea')

  // 3. The agent writes → the canvas updates without a reload, signed
  const added = await call('add_note', { board: 'Website relaunch', text: 'Next: set up analytics' })
  const noteId = added.text.match(/id ([\w-]+)/)[1]
  const agentNote = page.locator('.idea', { hasText: 'Next: set up analytics' })
  check(await until(() => agentNote.count().then((c) => c === 1)), "an agent's post-it appears on the canvas")
  check((await agentNote.locator('.idea-by').textContent()) === 'Claude' && diskNodes().find((n) => n.id === noteId)?.data.by === 'Claude Code', 'and it\'s signed by the agent, shown short ("Claude") to save room')
  check(await agentNote.evaluate((e) => Math.abs(e.querySelector('footer .idea-by').getBoundingClientRect().left - e.querySelector('p').getBoundingClientRect().left) < 1), 'its author lines up with the text above it')
  check((await call('get_board', { board: 'site' })).text.includes(`id ${noteId}, by Claude Code`), 'get_board gives agents post-it ids and authors')
  await call('update_note', { id: noteId, text: 'Analytics done; next: status page' })
  check(await until(() => page.locator('.idea', { hasText: 'Analytics done' }).count().then((c) => c === 1)), 'an agent updates a post-it in place')
  await call('add_note', { board: 'site', text: 'Add a status page' })

  // 4. Both write at once: nothing is lost
  const before = diskNodes().length
  const ib = await box('Mobile app').boundingBox()
  await page.mouse.dblclick(ib.x + ib.width - 50, ib.y + ib.height - 30)
  await page.waitForSelector('.idea textarea:focus')
  check(await until(async () => {
    const b = await box('Mobile app').boundingBox()
    const note = await page.locator('.idea.is-editing').boundingBox()
    return b.width > ib.width && b.height > ib.height && b.x + b.width > note.x + note.width && b.y + b.height > note.y + note.height
  }), 'double-click near the bottom right grows the board around the post-it while editing')
  await page.keyboard.type('Offline mode')
  if (process.env.PELOTA_EDGE_SHOTS) {
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(300)
      await box('Mobile app').screenshot({ path: process.env.PELOTA_EDGE_SHOTS + '-' + colorScheme + '.png' })
    }
  }
  await call('add_note', { board: 'Mobile app', text: 'Push notifications' })
  await page.keyboard.press('Enter')
  check(
    await until(() => {
      const t = diskNodes().map((n) => n.data.text)
      return t.includes('Offline mode') && t.includes('Push notifications') && diskNodes().length === before + 2
    }),
    'edits from the person and an agent at the same time both survive',
  )
  check(await until(() => page.locator('.idea', { hasText: 'Push notifications' }).count().then((c) => c === 1)), 'and both show on the canvas')

  // 5. What changed since you last looked: the agent's post-it is marked, yours isn't
  const noteNode = (text) => page.locator('.react-flow__node', { has: page.locator('.idea', { hasText: text }) })
  const pill = () => box('Mobile app').locator('.changes-count')
  // Changes, pinned and archived each have an icon beside a board's title, which opens its list
  const openCount = async (board, kind) => {
    if (await page.locator('.card-list, .archive-list').count()) await page.keyboard.press('Escape')
    await board.locator(`.head-icon.${kind}-count`).evaluate((el) => el.click())
  }
  check(await until(() => noteNode('Push notifications').locator('.changed-mark').count().then((c) => c === 1)), "a post-it an agent added shows it's new")
  check((await noteNode('Offline mode').locator('.changed-mark').count()) === 0, 'one you wrote yourself has no mark')
  check(await until(() => pill().textContent().then((t) => t.startsWith('1 new'))), 'the board says how many cards changed since you last looked')
  const resumeView = await page.evaluate(async () => {
    const v = window.primerView.getViewport()
    await window.primerView.setViewport({ ...v, x: v.x + 12, y: v.y + 8, zoom: v.zoom * 0.97 })
    return window.primerView.getViewport()
  })
  await page.reload()
  await page.waitForSelector('.react-flow__node')
  check(await until(() => page.evaluate(v => {
    const current = window.primerView?.getViewport()
    return current && current.x === v.x && current.y === v.y && current.zoom === v.zoom
  }, resumeView)), 'reloading restores canvas position and zoom')
  check(await until(() => noteNode('Push notifications').locator('.changed-mark').count().then((c) => c === 1)), 'marks survive a reload')
  await noteNode('Push notifications').click()
  check(await until(() => noteNode('Push notifications').locator('.changed-mark').count().then((c) => c === 0)) && (await pill().count()) === 0, 'pressing a marked card clears its mark')
  const pushId = diskNodes().find((n) => n.data.text === 'Push notifications').id
  await call('update_note', { id: pushId, text: 'Push notifications (iOS first)' })
  await call('add_note', { board: 'Mobile app', text: 'Dark mode icons' })
  check(await until(() => pill().textContent().then((t) => t.startsWith('2 changes'))), 'an agent editing a post-it marks it again')
  // The count opens a list of what changed: a row takes you to its card, Clear marks one as seen, Clear all the board
  await pill().click()
  const changeRow = (text) => page.locator('.card-list.is-changes .archived-note', { hasText: text })
  check((await box('Mobile app').locator('.head-icon.has-new').count()) === 1 && (await until(() => page.locator('.card-list.is-changes .archived-note').count().then((c) => c === 2))) && (await changeRow('iOS first').locator('.archived-meta').textContent()).endsWith('changed') && (await changeRow('Dark mode icons').locator('.archived-meta').textContent()).endsWith('new'), 'the count opens a list of the cards that changed, saying which are new')
  check((await changeRow('iOS first').locator('.previous-note').innerText()) === 'Was “Push notifications”' &&
    (await changeRow('Dark mode icons').locator('.previous-note').count()) === 0 &&
    (await changeRow('iOS first').innerText()).includes('Last viewed'), 'edited post-its show their last seen wording and the last viewed card appears once')
  check(await page.locator('.card-list.is-changes > .menu').evaluateAll((panels) => panels.length === 2 &&
    panels[0].textContent.includes('Last viewed') && panels[1].getBoundingClientRect().top > panels[0].getBoundingClientRect().bottom), 'Last viewed sits in its own box above the other changes')
  // Force overflow so the hover outline cannot inadvertently shrink the top panel.
  const changeList = page.locator('.card-list.is-changes')
  const panelHeight = await changeList.evaluate((el) => {
    el.style.maxHeight = '148px'
    return el.querySelector('.menu').offsetHeight
  })
  await changeRow('iOS first').hover()
  check(await changeList.evaluate((el, height) => {
    const [top, bottom] = el.querySelectorAll('.menu')
    const steady = top.offsetHeight === height && top.scrollHeight <= top.clientHeight && bottom.scrollHeight > bottom.clientHeight
    el.style.removeProperty('max-height')
    return steady
  }, panelHeight), 'hovering a long list keeps Last viewed steady and only the lower box scrolls')
  check((await until(() => noteNode('iOS first').locator('.idea').evaluate((el) => getComputedStyle(el).boxShadow.includes('1.5px')))) && (await changeRow('iOS first').evaluate((el) => getComputedStyle(el).backgroundColor)) === 'rgba(0, 0, 0, 0)' && (await noteNode('iOS first').evaluate((el) => !el.classList.contains('selected'))), 'pointing at a row outlines its card on the board, with no background on the row')
  await changeRow('Dark mode icons').locator('button', { hasText: 'Clear' }).click()
  check((await until(() => pill().textContent().then((t) => t.startsWith('1 change')))) && (await noteNode('Dark mode icons').locator('.changed-mark').count()) === 0 && (await changeRow('iOS first').count()) === 1, 'Clear on a row marks that card as seen and leaves the rest')
  await page.keyboard.press('Escape')
  const viewWas = await page.evaluate(() => window.primerView.getViewport())
  await page.evaluate(() => window.primerView.setViewport({ x: -6000, y: -6000, zoom: 0.3 }))
  await page.waitForTimeout(300)
  await openCount(box('Mobile app'), 'changes')
  await changeRow('iOS first').evaluate((el) => el.click())
  check((await until(() => noteNode('iOS first').evaluate((el) => el.classList.contains('selected')))) && (await page.locator('.card-list').count()) === 0 && (await until(async () => { const b = await noteNode('iOS first').boundingBox(); const v = page.viewportSize(); return !!b && b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width && b.y + b.height <= v.height })) && (await noteNode('iOS first').locator('.changed-mark').count()) === 1, 'pressing a row takes you to its card, selected and in view, still marked')
  check(await until(() => page.evaluate(() => window.primerView.getViewport().zoom === 1)), 'and zooms in when the canvas was too far out to read it')
  await page.evaluate((v) => window.primerView.setViewport(v), viewWas)
  await page.waitForTimeout(300)
  const titleY = async () => Math.round((await box('Mobile app').locator('.primer-title').boundingBox()).y * 10)
  const titleWithIcons = await titleY()
  await openCount(box('Mobile app'), 'changes')
  await page.locator('.card-list-foot button', { hasText: 'Clear all' }).click()
  check(await until(() => page.locator('.primer', { hasText: 'Mobile app' }).first().locator('.changes-count').count().then((c) => c === 0)) && (await noteNode('iOS first').locator('.changed-mark').count()) + (await noteNode('Dark mode icons').locator('.changed-mark').count()) === 0, 'Clear all marks the whole board as seen')
  check((await box('Mobile app').locator('.head-icon.is-empty').count()) === 3 && (await box('Mobile app').locator('.head-icon.has-new').count()) === 0, "a board's three header icons are always there, lighter and with no dot while they hold nothing")
  await box('Mobile app').locator('.head-icon').first().click()
  check(await until(() => page.locator('.card-list.is-changes .archived-meta', { hasText: 'Nothing has changed' }).count().then((c) => c === 1)), 'and an empty one opens a list that says so')
  await page.keyboard.press('Escape')
  check((await titleY()) === titleWithIcons, "and the title doesn't move when the icons come and go")
  await page.reload()
  await box('Mobile app').locator('.head-icon[data-kind="changes"]').click()
  const resume = page.locator('.card-list .resume-card', { hasText: 'iOS first' })
  check(await resume.isVisible() && (await resume.locator('button, .previous-note').count()) === 0, 'after clearing and reloading the last card is available without a stale change')
  await resume.click()
  check(await until(() => noteNode('iOS first').evaluate((el) => el.classList.contains('selected'))), 'the last viewed card can be selected again')
  await page.keyboard.press('Escape')
  check(await page.locator('.react-flow__pane').evaluate((el) =>
    getComputedStyle(el).cursor === 'default' && getComputedStyle(el, '::before').cursor === 'default'
  ), 'the canvas and its selection overlay both show the normal arrow')
  check(await box('Website relaunch').evaluate((el) =>
    getComputedStyle(el).cursor === 'default' && getComputedStyle(el.querySelector('header')).cursor === 'grab'
  ), 'blank board space shows the arrow while the header keeps its grab cursor')
  await page.locator('.react-flow__pane').click({ position: { x: 5, y: 300 } })

  // 6. Folders: an agent moves a board into a repo, the hook loads it there
  await call('link_folder', { board: 'site', folder: REPO })
  check(await until(() => box('Website relaunch').locator('.folder-badge').getAttribute('aria-description').then((t) => t?.endsWith('/primer-site'))), 'a folder set by an agent shows on the box')
  check(existsSync(join(REPO, 'pelota', 'notes', 'next-set-up-analytics.md')) && existsSync(join(REPO, 'AGENTS.md')) && !existsSync(join(WORKSPACES, 'Website relaunch', 'pelota')), "the board's files move into the repo (pelota/ and AGENTS.md)")
  const hook = spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: `${REPO}/src/pages` }), encoding: 'utf8' })
  const ctxText = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext
  check(ctxText.includes('Website relaunch') && ctxText.includes('Ship the new site') && ctxText.includes('Analytics done') && ctxText.includes('add_note'), 'the Claude Code hook loads the linked box in a subfolder')
  const other = spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: '/somewhere/else' }), encoding: 'utf8' })
  check(JSON.parse(other.stdout).hookSpecificOutput.additionalContext.includes('link_folder'), 'in an unlinked folder it offers to link a board')
  const direct = spawnSync('node', ['server/hook.ts'], { env: { ...env, PELOTA_BOX: 'app' }, input: JSON.stringify({ cwd: '/somewhere/else' }), encoding: 'utf8' })
  check(JSON.parse(direct.stdout).hookSpecificOutput.additionalContext.includes('"Mobile app"'), 'PELOTA_BOX loads a box in any folder, no link needed')
  // The hook stays under Claude Code's inline limit, and doesn't repeat an AGENTS.md Claude Code loads itself
  const guidePath = join(REPO, 'AGENTS.md')
  const guideBefore = readFileSync(guidePath, 'utf8')
  writeFileSync(guidePath, `# AGENTS.md\n\nBIG-GUIDE-MARKER\n${'Keep the copy short and plain. '.repeat(600)}\n`)
  const hookCtx = () => JSON.parse(spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: REPO }), encoding: 'utf8' }).stdout).hookSpecificOutput.additionalContext
  const big = hookCtx()
  check(big.length < 10000 && !big.includes('BIG-GUIDE-MARKER') && big.includes(`Read it first: ${guidePath}`) && big.includes('Analytics done'), 'a big AGENTS.md goes to the hook as its path, keeping it under 10,000 characters')
  writeFileSync(join(REPO, 'CLAUDE.md'), '@AGENTS.md\n')
  const loaded = hookCtx()
  check(loaded.includes('Already in your context') && !loaded.includes('BIG-GUIDE-MARKER') && !loaded.includes('Read it first'), 'when CLAUDE.md imports AGENTS.md, the hook leaves it out')
  rmSync(join(REPO, 'CLAUDE.md'))
  writeFileSync(guidePath, guideBefore)
  const scoped = new Client({ name: 'codex-mcp-client', version: 'test' })
  await scoped.connect(new StdioClientTransport({ command: 'node', args: ['server/mcp.ts'], env: { ...env, PELOTA_BOX: 'app' } }))
  const own = await scoped.callTool({ name: 'get_board', arguments: {} })
  await scoped.close()
  check(own.content[0].text.includes('# Mobile app'), "get_board with no arguments returns the session's box")

  // 6b. The folder is the board: changes made outside Pelota show on the canvas
  writeFileSync(join(REPO, 'pelota', 'notes', 'from-finder.md'), 'Written in an editor\n')
  check(await until(() => page.locator('.idea', { hasText: 'Written in an editor' }).count().then((c) => c === 1)), 'a post-it file added in the folder appears on the canvas')
  const finderNote = () => diskNodes().find((n) => n.data.text === 'Written in an editor')
  const placed = finderNote().position
  renameSync(join(REPO, 'pelota', 'notes', 'from-finder.md'), join(REPO, 'pelota', 'notes', 'renamed-in-finder.md'))
  await new Promise((r) => setTimeout(r, 600))
  check(await until(() => finderNote()?.position.x === placed.x && finderNote()?.position.y === placed.y), 'renaming the file in Finder keeps its card in place')
  writeFileSync(join(REPO, 'pelota', 'notes', 'renamed-in-finder.md'), 'Edited in an editor\n')
  check(await until(() => page.locator('.idea', { hasText: 'Edited in an editor' }).count().then((c) => c === 1)), 'editing the file updates the card')
  rmSync(join(REPO, 'pelota', 'notes', 'renamed-in-finder.md'))
  check(await until(() => page.locator('.idea', { hasText: 'Edited in an editor' }).count().then((c) => c === 0)), 'deleting the file removes the card')

  // 6c. The board is also JSON Canvas (pelota/board.canvas), so Obsidian can open it and move its cards
  const canvasFile = join(REPO, 'pelota', 'board.canvas')
  const readCanvas = () => JSON.parse(readFileSync(canvasFile, 'utf8'))
  const noteRel = 'notes/next-set-up-analytics.md'
  const vaultSettings = join(REPO, 'pelota', '.obsidian')
  const snippet = join(vaultSettings, 'snippets', 'pelota-cards.css')
  const appearance = join(vaultSettings, 'appearance.json')
  check(!existsSync(vaultSettings), "a board Obsidian hasn't opened gets no .obsidian folder")
  // As Obsidian does when the board is opened as a vault: its settings folder, with the person's preferences.
  mkdirSync(vaultSettings)
  writeFileSync(appearance, '{"enabledCssSnippets":["mine"]}')
  check(await until(() => existsSync(snippet) && readFileSync(snippet, 'utf8').includes('.canvas-node-content.markdown-embed')) && readFileSync(appearance, 'utf8') === '{"enabledCssSnippets":["mine"]}' &&
    readFileSync(join(REPO, 'pelota', '.gitignore'), 'utf8').split('\n').includes('.obsidian/workspace*.json'), "once Obsidian has opened a board, Pelota adds the optional snippet without enabling it and keeps Obsidian's window layout out of git")
  // Obsidian relays snippet CSS into a separate document during canvas editing.
  const vaultPage = await b.newPage()
  const fields = '<div class="inline-title">Title</div><div class="metadata-container">Properties</div><div contenteditable>Body</div>'
  await vaultPage.setContent(`<div class="markdown-source-view">${fields}</div><div class="canvas-node"><iframe></iframe></div>`)
  const editorFrame = vaultPage.frames()[1]
  await editorFrame.setContent(`<div class="markdown-source-view mod-inside-iframe">${fields}</div>`)
  for (const target of [vaultPage, editorFrame]) await target.addStyleTag({ path: snippet })
  check(await editorFrame.locator('.inline-title').isHidden() && await editorFrame.locator('.metadata-container').isHidden() &&
    await editorFrame.locator('[contenteditable]').isVisible() && await vaultPage.locator('.inline-title').isVisible() &&
    await vaultPage.locator('.metadata-container').isVisible(), 'the embedded Obsidian editor hides title and properties while regular tabs keep both')
  await vaultPage.close()
  writeFileSync(snippet, '/* customized */')
  const cv = readCanvas()
  const cvNote = cv.nodes.find((n) => n.file === noteRel)
  const diskNote = diskNodes().find((n) => n.id === cvNote?.id)
  check(
    cv.nodes[0].type === 'group' && cv.nodes[0].id === 'site' && cv.nodes[0].label === 'Website relaunch' && cv.nodes[0].pelotaBoard && !cv.nodes.some((n) => n.type === 'file' && (n.file === 'AGENTS.md' || n.file.startsWith('pelota/'))) &&
      cvNote?.color === '3' && diskNote && cvNote.x - cv.nodes[0].x === diskNote.position.x && cvNote.y - cv.nodes[0].y === diskNote.position.y,
    "pelota/board.canvas has the board as a group, with each card's file where it sits",
  )
  // As Obsidian would save it: the board moved, a post-it moved inside it, and a text card and an arrow of its own added.
  const moved = { x: diskNote.position.x + 40, y: diskNote.position.y + 8 }
  // (Obsidian moves a group's cards with it.)
  cv.nodes = cv.nodes.map((n) => ({ ...n, x: n.x + 1000 + (n.id === cvNote.id ? 40 : 0), y: n.y + 500 + (n.id === cvNote.id ? 8 : 0) }))
  cv.nodes.push({ id: 'obsidian-text', type: 'text', text: 'Added in Obsidian', x: 1000, y: 900, width: 200, height: 60 })
  const customGroup = 'a1234567-1234-4321-8123-123456789abc'
  cv.nodes.push({ ...cv.nodes[0], pelotaBoard: undefined, id: customGroup, label: 'My section' })
  // The board's frame from before it was marked, where Obsidian puts groups when it saves: first.
  cv.nodes.splice(1, 0, { ...cv.nodes[0], pelotaBoard: undefined, id: 'b1234567-1234-4321-8123-123456789abc', label: 'Website' })
  mkdirSync(join(REPO, 'pelota', 'research'))
  writeFileSync(join(REPO, 'pelota', 'research', 'reference.md'), 'Reference')
  const reference = { id: 'obsidian-ref', type: 'file', file: 'research/reference.md', x: 1110, y: 980, width: 210, height: 140 }
  const arrow = { id: 'obsidian-arrow', fromNode: 'obsidian-text', toNode: reference.id, label: 'Read this' }
  cv.nodes.push(reference, { ...reference, id: 'duplicate-view', file: noteRel, subpath: '#Summary' })
  cv.nodes.push({ id: 'obsidian-file', type: 'file', file: 'notes/long-gone.md', x: 1200, y: 900, width: 200, height: 132 })
  cv.nodes.find((n) => n.id === cvNote.id).file = 'pelota/' + noteRel
  cv.edges = [arrow, { id: 'obsidian-edge', fromNode: 'obsidian-text', toNode: cvNote.id }]
  writeFileSync(canvasFile, JSON.stringify(cv, null, '\t'))
  const others = diskNodes().filter((n) => n.parentId === 'site' && n.id !== cvNote.id).map((n) => [n.id, n.position.x, n.position.y])
  check(
    await until(() => {
      const n = diskNodes().find((m) => m.id === cvNote.id)
      return n?.position.x === moved.x && n.position.y === moved.y && others.every(([id, x, y]) => diskNodes().some((m) => m.id === id && m.position.x === x && m.position.y === y))
    }),
    'moving a card in board.canvas (as Obsidian does) moves it on the canvas, and moving the whole board there moves nothing',
  )
  check(await until(() => { const c = readCanvas(); return c.nodes.some((n) => n.id === 'obsidian-text') && c.edges.some((e) => e.id === 'obsidian-edge') && c.nodes[0].x === cv.nodes[0].x }), "a later save keeps the text card, the arrow and the board's place from the other app")
  // Put the post-it back, so the tests below find their cards where they expect.
  const back = readCanvas()
  const converted = back.nodes.find(n => n.id === 'obsidian-text')
  check(converted?.type === 'file' && converted.file.startsWith('notes/') && converted.text === undefined &&
    readFileSync(join(REPO, 'pelota', converted.file), 'utf8').trim() === 'Added in Obsidian' &&
    await until(() => page.locator('.idea', { hasText: 'Added in Obsidian' }).count().then(count => count === 1)),
    'a new Obsidian text card becomes one visible Markdown post-it with the same id')
  check(readFileSync(snippet, 'utf8') === '/* customized */' && readFileSync(appearance, 'utf8') === '{"enabledCssSnippets":["mine"]}', 'saving preserves custom CSS and Obsidian preferences')
  check(back.nodes.some((n) => JSON.stringify(n) === JSON.stringify(reference)) &&
    back.nodes.some((n) => n.id === 'duplicate-view' && n.subpath === '#Summary') &&
    back.edges.some((e) => JSON.stringify(e) === JSON.stringify(arrow)), 'Obsidian references, arrows and alternate views of a note survive a Pelota save')
  check(back.nodes.filter((n) => n.type === 'group').length === 2 && back.nodes.some((n) => n.id === customGroup) &&
    back.nodes.some((n) => n.id === cvNote.id && n.file === noteRel) && !back.nodes.some((n) => n.id === 'obsidian-file'), 'legacy paths and stale frames migrate, a file node for no card goes, and custom UUID groups survive')
  back.nodes = back.nodes.map((n) => (n.id === cvNote.id ? { ...n, x: back.nodes[0].x + diskNote.position.x, y: back.nodes[0].y + diskNote.position.y } : n))
  writeFileSync(canvasFile, JSON.stringify(back, null, '\t'))
  // readState sees the edited canvas before the watcher and browser have
  // applied it. Wait for the UI too before creating the next heading.
  check(await until(async () => {
    const position = await page.evaluate(id => window.primerStore.getState().nodes.find(n => n.id === id)?.position, cvNote.id)
    const saved = diskBox(cvNote.id)?.position
    return [position, saved].every(p => p?.x === diskNote.position.x && p.y === diskNote.position.y)
  }), 'the post-it returns to its original position on disk and in the browser')

  // 6d. Headings: text on a board that holds the post-its below it, kept in .board.json and board.canvas
  const metaFile = join(REPO, 'pelota', '.board.json')
  const headBox = await box('Website relaunch').boundingBox()
  await page.mouse.move(headBox.x + headBox.width - 120, headBox.y + headBox.height - 60)
  await page.keyboard.press('h')
  await page.waitForSelector('.heading textarea:focus')
  await page.keyboard.type('Todo')
  await page.keyboard.press('Enter')
  await page.keyboard.type('A'.repeat(85))
  await page.keyboard.press('Shift+Enter')
  await page.keyboard.type('Last')
  await page.locator('.heading textarea').blur()
  const longHeading = 'Todo\n' + 'A'.repeat(85) + '\nLast'
  check(await until(() => readCanvas().nodes.some((n) => n.text === '## ' + longHeading && n.width > 480 && n.height === 88)), 'headings grow beyond 480px and 80 characters and save Enter and Shift-Enter')
  // A still-running 0.1.15 agent can rewrite both files with only the first line.
  {
    const legacy = readCanvas()
    const title = legacy.nodes.find((n) => n.text === '## ' + longHeading)
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
    title.text = '## Todo'
    title.height = 32
    meta.headings[title.id].text = 'Todo'
    delete meta.headings[title.id].h
    writeFileSync(metaFile, JSON.stringify(meta))
    writeFileSync(canvasFile, JSON.stringify(legacy))
    check(await until(() => diskBox(title.id)?.data.text === longHeading &&
      readCanvas().nodes.some((n) => n.id === title.id && n.height === 88 && n.text === '## ' + longHeading) &&
      JSON.parse(readFileSync(metaFile, 'utf8')).headings[title.id].text === longHeading),
      'a legacy first-line rewrite recovers the complete heading and its height in both files')
  }
  await page.locator('.heading h3').dblclick({ position: { x: 12, y: 12 } })
  await page.locator('.heading textarea').fill('Discard this')
  await page.keyboard.press('Escape')
  check(await page.locator('.heading h3').textContent() === longHeading, 'Escape cancels a heading edit')
  await page.keyboard.press('Meta+z')
  await page.waitForSelector('.heading', { state: 'detached' })
  await page.mouse.move(headBox.x + headBox.width - 120, headBox.y + headBox.height - 60)
  await page.keyboard.press('h')
  await page.locator('.heading textarea').fill('Todo')
  await page.locator('.heading textarea').blur()
  const headingId = () => Object.keys(JSON.parse(readFileSync(metaFile, 'utf8')).headings ?? {})[0]
  check(
    (await page.locator('.heading h3', { hasText: 'Todo' }).count()) === 1 &&
      (await until(() => headingId() && JSON.parse(readFileSync(metaFile, 'utf8')).headings[headingId()].text === 'Todo' && readCanvas().nodes.some((n) => n.id === headingId() && n.type === 'text' && n.text === '## Todo'))),
    'H makes a heading on the board under the pointer, kept in .board.json and as a JSON Canvas text node',
  )
  const heading = page.locator('.heading')
  const ink = await heading.evaluate((el) => getComputedStyle(el).color)
  await heading.click()
  check(await heading.evaluate((el, color) => {
    const style = getComputedStyle(el)
    const spread = parseFloat(style.boxShadow.match(/([\d.]+)px$/)?.[1])
    return el.classList.contains('is-selected') && style.color === color &&
      Math.abs(spread * window.primerView.getViewport().zoom - 1.5) < 0.001 && !!el.querySelector('.heading-grip')
  }, ink), 'selected heading keeps its ink and has the same 1.5px ring as a post-it and a width grip')
  if (process.env.PELOTA_HEADING_SHOTS) {
    for (const colorScheme of ['dark', 'light']) {
      await page.emulateMedia({ colorScheme })
      await page.waitForTimeout(300)
      await box('Website relaunch').screenshot({ path: process.env.PELOTA_HEADING_SHOTS + '-' + colorScheme + '.png' })
    }
  }
  const initial = await heading.boundingBox()
  const countCards = () => page.locator('.react-flow__node').count()
  const beforeCopy = await countCards()
  await page.keyboard.press('Meta+c')
  await page.mouse.move(initial.x - 50, initial.y)
  await page.keyboard.press('Meta+v')
  check(await until(async () => await heading.count() === 2 && await countCards() === beforeCopy + 1), 'paste duplicates only the selected heading')
  await page.keyboard.press('Meta+z')
  check(await until(async () => await heading.count() === 1), 'one undo removes the pasted heading')
  await page.mouse.move(initial.x + 20, initial.y + 12)
  await page.keyboard.down('Alt')
  await page.mouse.down()
  await page.mouse.move(initial.x - 60, initial.y - 28, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  check(await until(() => Object.keys(JSON.parse(readFileSync(metaFile, 'utf8')).headings ?? {}).length === 2), 'Option-drag saves a second heading')
  await page.keyboard.press('Meta+z')
  check(await until(() => Object.keys(JSON.parse(readFileSync(metaFile, 'utf8')).headings ?? {}).length === 1), 'undo removes just the Option-drag copy')
  // Dragged, it stays where it's dropped; ⌘Z puts it back
  const headAt = () => JSON.parse(readFileSync(metaFile, 'utf8')).headings?.[headingId()]
  const start = { ...headAt() }
  const hdBox = await page.locator('.heading').boundingBox()
  await page.mouse.move(hdBox.x + 20, hdBox.y + 16)
  await page.mouse.down()
  await page.mouse.move(hdBox.x - 40, hdBox.y + 30, { steps: 8 })
  await page.mouse.up()
  check(await until(() => headAt()?.x < start.x - 20 && headAt().y > start.y) && (await page.locator('.heading').count()) === 1, 'a dragged heading stays where it was dropped')
  await page.keyboard.press('Meta+z')
  check(await until(() => headAt()?.x === start.x && headAt().y === start.y), '⌘Z undoes the move')
  const afterMove = () => headAt()?.x < start.x - 20 && headAt().y > start.y
  await page.keyboard.press('Meta+Shift+z')
  check(await until(afterMove), '⌘⇧Z redoes a move')
  await page.keyboard.press('Meta+z')
  check(await until(() => headAt()?.x === start.x && headAt().y === start.y), 'the redone move can be undone again')
  // Renamed and moved above a post-it in board.canvas (as Obsidian would): the post-it is under it for agents
  const hc = readCanvas()
  const g = hc.nodes[0]
  hc.nodes = hc.nodes.map((n) => (n.id === headingId() ? { ...n, text: '## Next up', x: g.x + diskNote.position.x, y: g.y + diskNote.position.y - 40 } : n))
  writeFileSync(canvasFile, JSON.stringify(hc, null, '\t'))
  check(await until(() => page.locator('.heading h3', { hasText: 'Next up' }).count().then((c) => c === 1)), 'renaming a heading in board.canvas renames it on the canvas')
  {
    // An older Pelota (an agent's MCP server from before headings) saves .board.json without them,
    // keeping board.canvas's text node: the heading is read back from there
    const id = headingId()
    const meta = JSON.parse(readFileSync(metaFile, 'utf8'))
    delete meta.headings
    writeFileSync(metaFile, JSON.stringify(meta, null, 2))
    check(
      (await until(() => JSON.parse(readFileSync(metaFile, 'utf8')).headings?.[id]?.text === 'Next up')) && (await page.locator('.heading h3', { hasText: 'Next up' }).count()) === 1,
      "a heading lost from .board.json by an older Pelota comes back from board.canvas",
    )
  }
  const section = async () => {
    const t = (await call('get_board', { board: 'site' })).text
    const at = t.indexOf('### Next up')
    return at < 0 ? '' : t.slice(at, t.indexOf('\n## ', at) < 0 ? undefined : t.indexOf('\n## ', at)).split('\n### ')[0]
  }
  check(await until(async () => (await section()).includes(diskNote.data.text.trim().split('\n')[0])), "get_board lists a post-it under the heading above it in its column")
  // Copy a heading and just one of its notes across boards, then undo after sync.
  {
    const target = await box('Mobile app').boundingBox()
    const before = new Set(diskNodes().map((n) => n.id))
    const pasted = () => diskNodes().filter((n) => n.parentId === 'app' && !before.has(n.id))
    await page.evaluate((ids) => {
      const store = window.primerStore.getState()
      store.setNodes(store.nodes.map((n) => ({ ...n, selected: ids.includes(n.id) })))
    }, [headingId(), cvNote.id])
    await page.keyboard.press('Meta+c')
    await page.mouse.move(target.x + 60, target.y + 90)
    await page.keyboard.press('Meta+v')
    check(await until(() => {
      const cards = pasted()
      const title = cards.find((n) => n.type === 'heading')
      const note = cards.find((n) => n.type === 'idea')
      return cards.length === 2 && title && note && note.position.x === title.position.x && note.position.y === title.position.y + 40
    }), 'multi-card paste across boards preserves the selection and spacing')
    await page.keyboard.press('Meta+z')
    check(await until(() => pasted().length === 0), 'one undo removes both saved copies')
  }
  // Deleting it leaves the cards where they are
  await page.locator('.heading', { hasText: 'Next up' }).click()
  await page.keyboard.press('Backspace')
  check(
    await until(() => !JSON.parse(readFileSync(metaFile, 'utf8')).headings && !readCanvas().nodes.some((n) => n.type === 'text' && n.text === '## Next up') && diskNodes().find((m) => m.id === cvNote.id)?.position.y === diskNote.position.y),
    'deleting a heading removes it from both files and moves no cards',
  )
  await page.keyboard.press('Meta+z')
  check(await until(() => JSON.parse(readFileSync(metaFile, 'utf8')).headings?.[headingId()]?.text === 'Next up'), '⌘Z brings a deleted heading back')
  await page.locator('.heading', { hasText: 'Next up' }).click()
  await page.keyboard.press('Backspace')
  await until(() => !JSON.parse(readFileSync(metaFile, 'utf8')).headings)

  // 7. The person edits AGENTS.md and an agent's post-it
  const card = (id) => page.locator(`.react-flow__node[data-id="${id}"]`)
  await card(agentsFile('site').id).dblclick()
  await page.waitForFunction(() => document.querySelector('.doc-editor')?.value.includes('Ship the new site'))
  {
    const source = '# Ideas\n\n- [x] **Done**\n\n[Docs](https://www.pelota.dev/docs)\n\n`npm test`\n\n![Example](https://example.invalid/picture)\n\n<img src="https://example.invalid/raw">\n\n[Bad](javascript:alert(1))'
    const views = page.locator('.doc-views')
    const preview = page.locator('.doc-preview')
    let requested = false
    const watchImage = (request) => { if (request.url().startsWith('https://example.invalid/')) requested = true }
    page.on('request', watchImage)
    await page.locator('.doc-editor').fill(source)
    await views.getByRole('button', { name: 'Preview' }).click()
    if (!(await until(() => preview.locator('h1').isVisible(), 5000))) {
      throw new Error(`Preview did not render: ${await page.locator('.modal.doc').allTextContents()} ${errors.join(' ')} ${viteOut.slice(-500)}`)
    }
    check(await preview.locator('h1').innerText() === 'Ideas' && await preview.locator('input:checked:disabled').count() === 1 &&
      await preview.locator('strong').innerText() === 'Done' && await preview.locator('code').innerText() === 'npm test', 'Markdown preview formats the current edit, including read-only tasks')
    check(!requested && await preview.locator('img').count() === 0 && await preview.locator('a').count() === 1 &&
      await preview.locator('a').getAttribute('rel') === 'noopener noreferrer', 'preview keeps images local and only links out to web URLs')
    page.off('request', watchImage)
    await page.keyboard.press('Escape')
    await until(() => readFileSync(join(REPO, 'AGENTS.md'), 'utf8') === source)
    await card(agentsFile('site').id).dblclick()
    check(await until(() => preview.locator('h1').count().then((n) => n === 1)), 'reopening Markdown remembers Preview')
    const panel = page.locator('.doc-panel')
    check(await preview.isVisible() && await page.evaluate(() =>
      document.querySelector('.board').getBoundingClientRect().right <= document.querySelector('.doc-panel').getBoundingClientRect().left + 1),
      'docking keeps the Markdown preview and reserves space beside the canvas')
    await page.locator('.zoom button').first().click()
    check(await panel.isVisible(), 'using canvas controls leaves the panel open')
    const width = (await panel.boundingBox()).width
    await panel.getByRole('button', { name: 'Collapse panel' }).click()
    check(!await panel.isVisible() && await page.locator('.board').evaluate(el => el.clientWidth === innerWidth), 'collapsing returns the full width to the canvas')
    await page.getByRole('button', { name: 'Expand panel' }).click()
    check(await preview.isVisible() && (await panel.boundingBox()).width === width, 'reopening keeps the preview and panel width')
    await views.getByRole('button', { name: 'Source' }).click()
    check(await page.locator('.doc-editor').inputValue() === source, 'switching back preserves the exact Markdown')
  }
  await page.locator('.doc-editor').fill('# AGENTS.md\n\n## Goal\nShip the new site by Friday.\n')
  await page.keyboard.press('Escape')
  check(await until(() => readFileSync(join(REPO, 'AGENTS.md'), 'utf8').includes('by Friday')), "AGENTS.md is the project's real file")
  check(await until(async () => (await call('get_board', { board: 'site' })).text.includes('by Friday')), "an agent sees the person's AGENTS.md edit")
  await page.locator('.idea', { hasText: 'Analytics done' }).dblclick()
  await page.keyboard.press('End')
  await page.keyboard.type(' (checked)')
  await page.keyboard.press('Enter')
  check(await until(() => diskNodes().some((n) => n.data.text?.endsWith('(checked)') && !n.data.by)), "editing an agent's post-it makes it yours")

  // 8. Errors are helpful
  const bad = await call('get_board', { board: 'nope' })
  check(bad.error && bad.text.includes('Website relaunch'), 'an unknown box lists the real ones')
  const secret = await call('add_source', { board: 'site', url: 'https://x.dev/mcp', kind: 'mcp', name: 'X', token: 'sk-live-123' })
  check(secret.error, 'a raw token is refused (only $NAME references)')

  // 9. Delete and undo
  await page.locator('.idea', { hasText: 'Add a status page' }).click()
  await page.keyboard.press('Backspace')
  check(await until(() => !diskNodes().some((n) => n.data.text === 'Add a status page')), 'deleting a card saves')
  await page.locator('.toast button', { hasText: 'Undo' }).click()
  check(await until(() => diskNodes().some((n) => n.data.text === 'Add a status page')), 'undo brings it back on disk')

  // 10. Boards
  await page.locator('.board-switch').click()
  await page.locator('.board-menu .board-new').click()
  await page.waitForSelector('input.board-name:focus')
  check((await page.locator('input.board-name').inputValue()) === 'Canvas — 2', 'a new canvas is numbered (Canvas — 2), ready to rename')
  check((await page.locator('.board-empty').textContent()) === 'Drop a project folder here, or double-click to add a board. Try a sample board' && (await page.locator('.board-empty .sample-link').textContent()) === 'Try a sample board' && (await page.locator('[role="dialog"]').count()) === 0, 'an empty canvas says how to start in one line, ending with a sample board to try, and no welcome screen or tips')
  check((await page.locator('.feedback').count()) === 1, 'a second canvas has the Feedback link even while empty (only a fresh install hides it)')
  await page.keyboard.type('Client work')
  await page.keyboard.press('Enter')
  check(await until(() => disk().boards.some((x) => x.name === 'Client work' && x.nodes.length === 0)), 'a new board is created and named on disk')
  const created = await call('create_board', { title: 'Brand refresh', canvas: 'Client work' })
  check(!created.error && (await until(() => page.locator('.primer', { hasText: 'Brand refresh' }).count().then((c) => c === 1))), 'an agent can create a box on the open board')
  const offCentre = async (title) => {
    const box = await page.locator('.primer', { hasText: title }).boundingBox()
    const pane = await page.locator('.react-flow').boundingBox()
    return Math.max(Math.abs(box.x + box.width / 2 - (pane.x + pane.width / 2)), Math.abs(box.y + box.height / 2 - (pane.y + pane.height / 2)))
  }
  check(await until(async () => (await offCentre('Brand refresh')) < 4), "a canvas's first board is centred in view, even one an agent made")
  {
    const savedViewport = await page.evaluate(() => localStorage.getItem("pelota.view.b1"))
    const resume = disk().boards.flatMap(b => b.nodes).find(n => n.parentId === 'site' && n.type === 'idea')
    await page.evaluate(async ({folder, id}) => {
      localStorage.setItem('pelota.lastCard.site', id)
      await window.openPelotaProject(folder)
    }, {folder: diskBox('site').data.folder, id: resume.id})
    check(await until(async () => {
      const card = await page.locator('.react-flow__node[data-id="' + resume.id + '"]').boundingBox({timeout: 1500})
      const pane = await page.locator('.react-flow').boundingBox()
      return card && Math.abs(card.x + card.width / 2 - pane.x - pane.width / 2) < 4 &&
        Math.abs(card.y + card.height / 2 - pane.y - pane.height / 2) < 4
    }), 'Open in Pelota switches canvases and centres the last viewed card')
    await page.evaluate(folder => window.openPelotaProject(folder), join(WORKSPACES, 'Brand refresh'))
    check(await until(async () => (await offCentre('Brand refresh')) < 4), 'Open in Pelota centres a board with no last card')
    await page.evaluate(saved => {
      if (saved) localStorage.setItem('pelota.view.b1', saved)
      else localStorage.removeItem('pelota.view.b1')
    }, savedViewport)
    const href = await page.locator('a.feedback').getAttribute('href')
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    check(href?.startsWith('https://github.com/fajram/pelota/issues/new?') && decodeURIComponent(href).includes(`Pelota ${version}`) && (await page.locator('a.feedback').getAttribute('target')) === '_blank', 'with a board, a Feedback link opens a new GitHub issue with the version filled in')
  }
  check(existsSync(join(WORKSPACES, 'Brand refresh', 'pelota', '.board.json')) && readFileSync(join(WORKSPACES, 'Brand refresh', 'pelota', '.gitignore'), 'utf8').includes('conversations/'), 'a board made without a folder gets ~/Pelota/<title>, with conversations kept out of git')
  await call('add_note', { board: 'Brand refresh', text: 'Collected the logo files', agent: 'ChatGPT' })
  check(await until(() => page.locator('.idea .idea-by', { hasText: 'ChatGPT' }).count().then((c) => c === 1)), 'agents can sign as another tool')
  await call('remove_note', { id: (await call('search', { query: 'logo files' })).text.match(/post-it ([\w-]+)/)[1] })
  check(await until(() => page.locator('.idea', { hasText: 'Collected the logo' }).count().then((c) => c === 0)), 'an agent removes a post-it that is done')
  // Tidy: select a few scattered post-its, one button lines them up (masonry); Undo puts them back
  for (const t of ['Tidy one', 'Tidy two', 'Tidy three']) await call('add_note', { board: 'Brand refresh', text: t })
  const tidyNote = (t) => page.locator('.react-flow__node', { has: page.locator('.idea', { hasText: t }) })
  await until(() => tidyNote('Tidy three').count().then((c) => c === 1))
  // The third card can already be in a different column. Wait for the drag itself to save.
  const diskTidy = () => Object.fromEntries(disk().boards.flatMap((b) => b.nodes).filter((n) => /^Tidy /.test(n.data?.text ?? '')).map((n) => [n.data.text, n.position]))
  const originalThree = diskTidy()['Tidy three']
  const three = await tidyNote('Tidy three').boundingBox()
  await page.mouse.move(three.x + 20, three.y + 20)
  await page.mouse.down()
  await page.mouse.move(three.x + 60, three.y + 70, { steps: 10 }) // scattered: off the grid, still on its board
  await page.mouse.up()
  check(await until(() => diskTidy()['Tidy three'].x !== originalThree.x), 'the post-it was dragged off the grid')
  await tidyNote('Tidy one').click()
  check((await page.locator('.tidy-button').count()) === 0, 'Tidy is not offered for a single card')
  await tidyNote('Tidy two').click({ modifiers: ['Meta'] })
  await tidyNote('Tidy three').click({ modifiers: ['Meta'] })
  check(await until(() => page.locator('.tidy-button[aria-label="Tidy up"]').isVisible()), 'selecting several cards on a board offers Tidy above them')
  check(!(await page.locator('.react-flow__nodesselection-rect').isVisible().catch(() => false)), 'several selected cards keep their own highlight, with no box drawn around them all')
  const scattered = JSON.stringify(diskTidy())
  await page.locator('.tidy-button[aria-label="Tidy up"]').click()
  check(await until(() => JSON.stringify(diskTidy()) !== scattered), 'Tidy moves them, and saves')
  const t = diskTidy(), rs = Object.values(t).map((p) => ({ ...p, w: 160, h: 160 }))
  const overlaps = rs.some((a, i) => rs.some((b, j) => i < j && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h))
  check(!overlaps && t['Tidy three'].x === t['Tidy one'].x && t['Tidy three'].y > t['Tidy one'].y && t['Tidy two'].y === t['Tidy one'].y, 'into masonry columns in reading order, without overlaps')
  await page.locator('.toast button', { hasText: 'Undo' }).click()
  check(await until(() => JSON.stringify(diskTidy()) === scattered), 'Undo puts the tidied cards back where they were')
  check((await page.evaluate(() => window.primerStore.getState().nodes.filter((n) => n.selected).length)) === 3, 'and keeps them selected, to try again')
  await page.evaluate(() => window.primerStore.setState((s) => ({ nodes: s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)) }))) // as clicking away does
  await tidyNote('Tidy one').click()
  await tidyNote('Tidy three').click({ modifiers: ['Meta'] })
  await page.keyboard.press('Control+Alt+KeyT')
  check(await until(() => page.locator('.toast', { hasText: 'Tidied 2 cards' }).count().then((c) => c === 1)) && (await until(() => diskTidy()['Tidy three'].y === diskTidy()['Tidy one'].y || diskTidy()['Tidy three'].x === diskTidy()['Tidy one'].x)), '⌃⌥T tidies the selected cards too (two nearly in line: lined up)')
  // Stack, beside Tidy (each with its icon), and agents' tidy and stack follow the selection
  const stackButton = page.locator('.tidy-button[aria-label="Stack"]')
  check(await stackButton.isVisible(), 'Stack sits beside Tidy above the selected cards')
  const SELECTION = join(HOME, 'selection.json')
  check(await until(() => existsSync(SELECTION) && JSON.parse(readFileSync(SELECTION, 'utf8')).ids.length === 2), 'the canvas tells the server which cards are selected')
  const selectedNotes = (await call('get_selection', { board: 'Brand refresh' })).text
  check(selectedNotes.includes('use update_note on its id') && selectedNotes.includes('Answer questions without editing') && selectedNotes.includes('Change project files only when'), 'selection guidance distinguishes card edits, questions and implementation')
  check(selectedNotes.includes('Tidy one') && selectedNotes.includes('Tidy three') && !selectedNotes.includes('Tidy two'), 'get_selection reads just the two selected notes')
  check((await call('get_selection', { board: 'site' })).text.includes('No cards selected'), 'an agent on another board sees none of them')
  const twoAt = diskTidy()['Tidy two']
  const agentStacked = (await call('stack_board', { board: 'Brand refresh' })).text
  check(agentStacked.startsWith('Stacked the 2 cards selected on "Brand refresh": post-its (2)') && JSON.stringify(diskTidy()['Tidy two']) === JSON.stringify(twoAt), `an agent's stack_board stacks only the selected cards (${agentStacked})`)
  const agentTidied = (await call('arrange_board', { board: 'Brand refresh' })).text
  check(agentTidied.startsWith('Tidied the 2 cards selected on "Brand refresh"') && JSON.stringify(diskTidy()['Tidy two']) === JSON.stringify(twoAt), `and arrange_board tidies only them (${agentTidied})`)
  const spread = JSON.stringify(diskTidy())
  // The canvas has the agent's moves before the person stacks
  const canvasTidy = () => page.evaluate(() => Object.fromEntries(window.primerStore.getState().nodes.filter((n) => /^Tidy /.test(n.data?.text ?? '')).map((n) => [n.data.text, n.position])))
  await until(async () => JSON.stringify(await canvasTidy()) === spread)
  await stackButton.click()
  check(
    (await until(() => page.locator('.toast', { hasText: 'Stacked 2 post-its' }).count().then((c) => c === 1))) &&
      (await until(() => { const d = diskTidy(); return Math.abs(d['Tidy one'].x - d['Tidy three'].x) <= 36 && Math.abs(d['Tidy one'].y - d['Tidy three'].y) <= 36 && JSON.stringify(d['Tidy two']) === JSON.stringify(twoAt) })),
    'Stack on the canvas piles the selected post-its where they are, and saves',
  )
  await page.keyboard.press('Meta+z')
  check(await until(() => JSON.stringify(diskTidy()) === spread), '⌘Z unstacks them')
  await page.keyboard.press('Control+Alt+KeyS')
  check(await until(() => JSON.stringify(diskTidy()) !== spread), '⌃⌥S stacks the selection too')
  await page.keyboard.press('Meta+z')
  await until(() => JSON.stringify(diskTidy()) === spread)
  {
    // A neat stack holds 10, each card a step further down and right; the 11th starts another beside it
    const { stack } = await import('../src/tidy.ts')
    const convs = Array.from({ length: 12 }, (_, i) => ({ id: `c${i}`, type: 'file', data: { kind: 'conversation' }, x: 0, y: 0, w: 200, h: 132 }))
    const { at, stacks } = stack(convs, 0, 0, 2000)
    const p = (i) => at.get(`c${i}`)
    check(stacks.length === 1 && p(9).x === 54 && p(9).y === 54 && p(10).y === 0 && p(10).x > p(9).x + 200 && p(11).x === p(10).x + 6, 'a stack holds 10 cards, each stepped, then another starts beside it')
  }
  await page.evaluate(() => window.primerStore.setState((s) => ({ nodes: s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)) }))) // as clicking away does
  await tidyNote('Tidy one').click()
  check(await until(async () => {
    const one = (await call('get_selection', { board: 'Brand refresh' })).text
    return one.includes('Tidy one') && !one.includes('Tidy three')
  }), 'the same agent can follow a change to one selected card')
  const { selectionOn } = await import('../server/selection.ts')
  const selectedBox = JSON.parse(readFileSync(SELECTION, 'utf8')).box
  check(!selectionOn(selectedBox), 'one card does not limit Tidy or Stack')
  await page.evaluate(() => window.primerStore.setState((s) => ({ nodes: s.nodes.map((n) => n.selected ? { ...n, selected: false } : n) })))
  check(await until(() => !existsSync(SELECTION)), 'clearing the selection removes it for agents')
  // Tidy boards: select two boards (⌘-click), Tidy lines them up; Undo puts them back
  const madeTidy = (await call('create_board', { title: 'Tidy board', canvas: 'Client work' })).text
  if (!(await until(() => page.locator('.primer', { hasText: 'Tidy board' }).count().then((c) => c === 1), 8000))) {
    // Seen now and then: say what each side knows, then reload so the rest of the run goes on
    const onDisk = disk().boards.map((b) => `${b.name}: ${b.nodes.filter((n) => n.type === 'primer').length}`).join(', ')
    const onCanvas = await page.evaluate(() => { const s = window.primerStore.getState(); return `canvas ${s.boardId}, ${s.nodes.filter((n) => n.type === 'primer').map((n) => n.data.title).join(' | ')}, offline ${s.offline}, sync ${JSON.stringify(window.primerSync())}` })
    check(false, `a board an agent makes reaches the canvas (create_board said: ${madeTidy.slice(0, 120)}; on disk: ${onDisk}, version ${disk().version}; canvas: ${onCanvas})`)
    await page.reload()
    await page.waitForSelector('.primer')
  }
  const boardsAt = () => JSON.stringify(disk().boards.find((b) => b.name === 'Client work').nodes.filter((n) => n.type === 'primer').map((n) => n.position))
  await page.keyboard.press('Escape')
  await page.locator('.primer', { hasText: 'Brand refresh' }).locator('.primer-title').first().click()
  await page.locator('.primer', { hasText: 'Tidy board' }).locator('.primer-title').first().click({ modifiers: ['Meta'] })
  check(await until(() => page.locator('.tidy-button[aria-label="Tidy up"]').isVisible()), 'selecting two boards offers Tidy above them')
  const boardsBefore = boardsAt()
  await page.locator('.tidy-button[aria-label="Tidy up"]').click()
  check(await until(() => page.locator('.toast', { hasText: 'Tidied 2 boards' }).count().then((c) => c === 1)) && (await until(() => boardsAt() !== boardsBefore)), 'Tidy arranges the boards, and saves')
  const [tb1, tb2] = disk().boards.find((b) => b.name === 'Client work').nodes.filter((n) => n.type === 'primer')
  const apart = (a, b) => a.position.x + (a.width ?? 420) <= b.position.x || b.position.x + (b.width ?? 420) <= a.position.x || a.position.y + (a.height ?? 260) <= b.position.y || b.position.y + (b.height ?? 260) <= a.position.y
  check(apart(tb1, tb2), 'tidied boards don\'t overlap')
  await page.locator('.toast button', { hasText: 'Undo' }).click()
  check(await until(() => boardsAt() === boardsBefore), 'Undo puts the boards back')

  await page.locator('.board-switch').click()
  await page.locator('.board-menu button', { hasText: 'Side projects' }).click()
  await page.waitForSelector('.primer', { hasText: 'Website relaunch' })

  // 12. Connecting agents (first launches use this): Claude Code and Codex
  await page.locator('.board-switch').click()
  check((await page.locator('.board-menu', { hasText: 'Agents' }).count()) === 0, 'the canvas menu has no Agents item')
  await page.keyboard.press('Escape')
  await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 700 } })
  const agentsApi = (body) => page.evaluate(async (b) => (await (await fetch(b ? '/api/agents/connect' : '/api/agents', b ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) } : {})).json()).agents, body)
  const statusOf = (agents, id) => agents.find((a) => a.id === id)?.status
  check((await agentsApi()).length === 2, 'Pelota offers exactly Claude Code and Codex')
  // This folder was Primer's marketplace (the old name): it's removed first, or Pelota's plugin isn't found.
  const KNOWN = join(FAKE_HOME, '.claude', 'plugins', 'known_marketplaces.json')
  mkdirSync(join(FAKE_HOME, '.claude', 'plugins'), { recursive: true })
  const knownBefore = existsSync(KNOWN) ? readFileSync(KNOWN, 'utf8') : null
  writeFileSync(KNOWN, JSON.stringify({ primer: { source: { source: 'directory', path: process.cwd() } } }))
  check(statusOf(await agentsApi({ id: 'claude-code' }), 'claude-code') === 'connected', 'connecting Claude Code works')
  const calls = readFileSync(CLAUDE_LOG, 'utf8')
  check(calls.indexOf('plugin marketplace remove primer') > -1 && calls.indexOf('plugin marketplace remove primer') < calls.indexOf('plugin marketplace add'), "Primer's marketplace (the old name) is removed before Pelota's is added")
  if (knownBefore === null) rmSync(KNOWN)
  else writeFileSync(KNOWN, knownBefore)
  check(calls.includes('plugin marketplace add') && calls.includes('plugin install pelota@pelota'), 'by adding and installing the plugin')
  check(statusOf(await agentsApi({ id: 'codex' }), 'codex') === 'connected', 'connecting Codex works')
  const toml = readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8')
  const guide = readFileSync(join(FAKE_HOME, '.codex', 'AGENTS.md'), 'utf8')
  check(toml.includes('[mcp_servers.pelota]') && toml.includes('run.sh') && toml.includes('[mcp_servers.other]') && toml.includes('model = "gpt-5"'), "Codex gets Pelota's MCP server, keeping its other settings")
  check(toml.includes('add_note = { approval_mode = "approve" }') && toml.includes('get_selection = { approval_mode = "approve" }') && toml.includes('get_board = { approval_mode = "approve" }') && !toml.includes('link_folder') && !toml.includes('update_agents_md'), "Codex may run Pelota's board tools without asking; ones that change other folders still ask")
  check(guide.includes('Use British spelling.') && guide.includes('call `get_board`') && guide.includes('add_note'), "Codex's AGENTS.md tells it to load the box and keep it current, keeping the person's rules")
  const { taskGuide } = await import('../server/taskGuide.ts')
  check(guide.includes(taskGuide) && agent.getInstructions()?.includes(taskGuide), 'Codex and MCP preserve the task request with one outcome')
  const skill = readFileSync(join(FAKE_HOME, '.codex', 'skills', 'pelota-tidy', 'SKILL.md'), 'utf8')
  check(skill.startsWith('---\nname: pelota-tidy\n') && skill.includes('arrange_board') && skill.includes('tidy_board') && !skill.includes('$ARGUMENTS') && guide.includes('pelota-tidy'), 'Codex gets the same tidy as Claude Code, as a skill ($pelota-tidy)')
  const skill2 = readFileSync(join(FAKE_HOME, '.codex', 'skills', 'pelota-stack', 'SKILL.md'), 'utf8')
  check(skill2.startsWith('---\nname: pelota-stack\n') && skill2.includes('stack_board') && guide.includes('pelota-stack'), 'and the same stack ($pelota-stack)')
  check(!existsSync(join(FAKE_HOME, '.codex', 'skills', 'pelota-consolidate')), "and the old consolidate skill (now stack) is removed")
  const codexHooks = () => JSON.parse(readFileSync(join(FAKE_HOME, '.codex', 'hooks.json'), 'utf8')).hooks
  const hookCmds = (event) => (codexHooks()[event] ?? []).flatMap((g) => g.hooks.map((h) => h.command))
  check(hookCmds('SessionStart').some((c) => c.includes('pelota-hook.mjs')) && hookCmds('Stop').some((c) => c.includes('pelota-stop.mjs')) && hookCmds('Stop').includes('say done'), "Codex gets Pelota's SessionStart and Stop hooks, keeping its other hooks")
  check(statusOf(await agentsApi({ id: 'codex', off: true }), 'codex') === 'ready', 'Disconnect works')
  check(JSON.stringify(codexHooks()) === JSON.stringify({ Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] }), "and takes only Pelota's hooks out of Codex's hooks.json")
  check(!existsSync(join(FAKE_HOME, '.codex', 'skills', 'pelota-tidy')) && !existsSync(join(FAKE_HOME, '.codex', 'skills', 'pelota-stack')), 'and removes the skills')
  const toml2 = readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8')
  const guide2 = readFileSync(join(FAKE_HOME, '.codex', 'AGENTS.md'), 'utf8')
  check(!toml2.includes('pelota') && toml2.includes('[mcp_servers.other]') && !guide2.includes('pelota') && guide2.includes('British'), 'and removes only what Pelota added')
  await agentsApi({ id: 'codex' })

  // 13. Launch an agent from a specific board, with no agent controls in the creation toolbar.
  const agentsMenu = page.locator('.agent-menu')
  const showAgents = async (title = 'Mobile app') => {
    await box(title).locator('.folder-badge').click()
    await page.locator('.folder-menu .board-agents').click()
    await agentsMenu.locator('[role="menuitem"]').first().waitFor()
  }
  await box('Mobile app').locator('.folder-badge').click()
  await page.locator('.board-agents').hover()
  await agentsMenu.locator('button', { hasText: 'Codex' }).hover()
  check(await agentsMenu.isVisible(), 'hovering Agents opens a reachable submenu')
  await page.locator('.board-agents').press('ArrowRight')
  check(await until(() => agentsMenu.locator('button:focus').count()), 'right arrow focuses an agent')
  await page.keyboard.press('ArrowLeft')
  check(!await agentsMenu.count(), 'left arrow returns to board options')
  await page.locator('.board-agents').click()
  check(await agentsMenu.locator(':scope > button').evaluateAll(rows => rows.length === 5 &&
    rows.slice(0, 3).map(row => row.textContent).join(',') === 'Claude CodeOpen,CodexOpen,OpenCodeOpen' &&
    rows.slice(3).every(row => !row.querySelector('[role="img"]') && row.scrollWidth <= row.clientWidth)),
    'the five agents share a single list without editor icons')
  check((await page.locator('.topbar .dock, .topbar .board-agents').count()) === 0, 'the creation toolbar has no agent group')
  check(!await agentsMenu.locator('[role="menuitemradio"]').count(), 'agent choices launch directly without a destination picker')
  await page.keyboard.press('Escape')
  check(await page.locator('.brand').evaluate((e) => { const r = e.getBoundingClientRect(), b = document.querySelector('.board-bar').getBoundingClientRect(), m = e.querySelector('svg.brand-mark'), c = m?.querySelector('circle')?.getBoundingClientRect(), p = m?.querySelector('path')?.getBoundingClientRect(); return !!c && !!p && m.getAttribute('aria-label').startsWith('Pelota') && e.textContent.trim() === '' && e.tagName === 'A' && e.href === 'https://www.pelota.dev/' && e.target === '_blank' && document.elementFromPoint(c.left + c.width / 2, c.top + c.height / 2)?.closest('a') === e && m.getBoundingClientRect().height > 24 && r.left < 40 && r.right < b.left && Math.abs((Math.min(c.top, p.top) + Math.max(c.bottom, p.bottom)) / 2 - (b.top + b.bottom) / 2) < 1.5 }), 'the Pelota logo alone, a bouncing ball with no word beside it, sits top left, level with the top bar, and pressing it opens pelota.dev in a new tab')
  const launchAgent = async (agent, title) => {
    await showAgents(title)
    await agentsMenu.locator('[role="menuitem"]', { hasText: agent }).click()
  }
  const installs = () => readFileSync(CLAUDE_LOG, 'utf8').split('plugin install pelota@pelota').length - 1
  const installedBefore = installs()
  const brand = page.locator('.brand')
  await brand.hover()
  const logoTip = page.locator('.tip.is-floating', { hasText: 'pelota.dev' })
  await logoTip.waitFor()
  check(await logoTip.evaluate(el => getComputedStyle(el).backgroundColor === 'rgb(0, 0, 0)') && !await brand.getAttribute('title'), 'the logo uses a black tooltip instead of a native title')
  await page.keyboard.press('Escape')
  check(!await logoTip.count(), 'Escape dismisses a floating tooltip')
  await launchAgent('Claude Code', 'Mobile app')
  check(await until(() => page.locator('.toast', { hasText: 'Connected Claude Code to Pelota' }).count().then((c) => c === 1)) && installs() === installedBefore + 1, 'opening Claude Code without the plugin installs it first, and says so')
  // Claude Code's own copy of the plugin is stale (Pelota changed since it was installed).
  const STALE = join(FAKE_HOME, '.claude', 'plugins', 'cache', 'pelota', 'pelota', '0.1.0')
  mkdirSync(join(STALE, 'server'), { recursive: true })
  writeFileSync(join(STALE, 'server', 'pelota-mcp.mjs'), '// an old build\n')
  writeFileSync(join(FAKE_HOME, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'pelota@pelota': [{ scope: 'user', installPath: STALE, version: '0.1.0' }] } }))
  const uninstalls = () => readFileSync(CLAUDE_LOG, 'utf8').split('plugin uninstall pelota@pelota').length - 1
  const uninstalledBefore = uninstalls()
  await launchAgent('Claude Code', 'Mobile app')
  check(await until(() => uninstalls() === uninstalledBefore + 1 && readFileSync(CLAUDE_LOG, 'utf8').trimEnd().endsWith('plugin install pelota@pelota')), "opening Claude Code refreshes its stale copy of the plugin first")
  // While that refresh runs, the plugin is uninstalled for a moment: the agent still says connected.
  writeFileSync(join(STALE, 'server', 'pelota-mcp.mjs'), '// an old build\n')
  writeFileSync(join(HOME, 'claude-slow'), '')
  const slowBefore = uninstalls()
  await launchAgent('Claude Code', 'Mobile app')
  await until(() => !existsSync(join(HOME, 'claude-installed')))
  const during = await page.evaluate(() => fetch('/api/agents').then((r) => r.json()))
  rmSync(join(HOME, 'claude-slow'))
  check(uninstalls() === slowBefore + 1 && during.agents.find((a) => a.id === 'claude-code')?.status === 'connected', "the connection check doesn't say Claude Code lost the plugin while Pelota refreshes it")
  // Newer Claude Code runs the plugin from Pelota's own folder: nothing to reinstall, even with a stale copy.
  await until(() => existsSync(join(HOME, 'claude-installed')))
  writeFileSync(join(STALE, 'server', 'pelota-mcp.mjs'), '// an old build\n')
  writeFileSync(join(HOME, 'claude-folder'), `,"readFromFolder":${JSON.stringify(join(process.cwd(), 'plugin'))}`)
  const folderBefore = uninstalls()
  const launchLogAt = readFileSync(LAUNCH_LOG, 'utf8').length
  await launchAgent('Claude Code', 'Mobile app')
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').length > launchLogAt) && uninstalls() === folderBefore, 'Claude Code reading the plugin from its folder is opened without a reinstall')
  rmSync(join(HOME, 'claude-folder'))
  // Pelota's folder moved (the repo was renamed): Claude Code's marketplace still points at the old one.
  rmSync(STALE, { recursive: true, force: true })
  cpSync('plugin', STALE, { recursive: true }) // the copy is current: only the path is wrong
  const knownSaved = existsSync(KNOWN) ? readFileSync(KNOWN, 'utf8') : null
  writeFileSync(KNOWN, JSON.stringify({ pelota: { source: { source: 'directory', path: join(HOME, 'old', 'primer') }, installLocation: join(HOME, 'old', 'primer') } }))
  const logBefore = readFileSync(CLAUDE_LOG, 'utf8').length
  await launchAgent('Claude Code', 'Mobile app')
  const since = () => readFileSync(CLAUDE_LOG, 'utf8').slice(logBefore)
  check(await until(() => /plugin marketplace remove pelota[\s\S]*plugin marketplace add [\s\S]*plugin install pelota@pelota/.test(since())) && since().includes(`plugin marketplace add ${process.cwd()}`), "when Pelota's folder moved, opening Claude Code points its plugin at the new folder")
  writeFileSync(KNOWN, JSON.stringify({ pelota: { source: { source: 'directory', path: process.cwd() } } }))
  const logNow = readFileSync(CLAUDE_LOG, 'utf8').length
  await launchAgent('Claude Code', 'Mobile app')
  await page.waitForTimeout(800)
  check(!readFileSync(CLAUDE_LOG, 'utf8').slice(logNow).includes('plugin uninstall'), 'and leaves it alone when the folder and copy are right')
  if (knownSaved === null) rmSync(KNOWN, { force: true })
  else writeFileSync(KNOWN, knownSaved)
  const WS = join(FAKE_HOME, 'Pelota', 'Mobile app')
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`terminal ${WS} :: PELOTA_BOX='app' claude`)), "opening Claude Code on a box opens Claude in the box's folder, with the box")
  check(await until(() => box('Mobile app').locator('.folder-badge').getAttribute('aria-description').then((t) => t?.endsWith('/Mobile app'))), 'a box in ~/Pelota shows that folder')
  await launchAgent('OpenCode', 'Mobile app')
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').split('\n').some(l => l.includes(`terminal ${WS} :: PELOTA_BOX='app' OPENCODE_CONFIG_CONTENT=`) && l.includes('pelota-mcp.mjs') && l.includes('opencode --prompt') && l.includes('pelota_get_board'))), 'OpenCode opens in the project with a session-local Pelota MCP connection')
  // An agent running in a board's folder in Terminal (a stand-in named claude) shows as running, and pressing that shows Terminal
  mkdirSync(join(HOME, 'fake-agent'), { recursive: true })
  symlinkSync('/bin/sleep', join(HOME, 'fake-agent', 'claude'))
  const fakeAgent = spawn(join(HOME, 'fake-agent', 'claude'), ['60'], { cwd: WS, stdio: 'ignore' })
  // The Codex app's background service (a stand-in codex started as app-server) isn't an agent
  symlinkSync('/usr/bin/tail', join(HOME, 'fake-agent', 'codex'))
  const fakeService = spawn(join(HOME, 'fake-agent', 'codex'), ['-F', 'app-server'], { cwd: WS, stdio: 'ignore' })
  check(await until(() => page.locator('.running-agents[aria-label^="1 agent running:"]').count().then((c) => c === 1), 8000), 'an agent running in a board\'s folder in Terminal shows as running')
  await new Promise((r) => setTimeout(r, 4500))
  check(await page.locator('.running-agents').evaluate(el => el.querySelector('.tip').textContent.startsWith('1 agent running\n')), "the Codex app's background service in a board's folder isn't counted as an agent")
  fakeService.kill()
  await page.locator('.running-agents').hover()
  check((await page.locator('.running-agents .tip').textContent()) === '1 agent running\nClaude Code on Mobile app (Terminal)' && (await until(() => page.locator('.running-agents .tip').evaluate((t) => getComputedStyle(t).opacity === '1'))), 'and its tooltip says which agent, on which board, where')
  const showAt = readFileSync(LAUNCH_LOG, 'utf8').length
  await page.locator('.running-agents').click()
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').slice(showAt).includes('show Terminal app Claude Code')), 'a single agent targets its Terminal session directly')
  await showAgents()
  check(await agentsMenu.locator('button', { hasText: 'Claude Code' }).locator('.agent-active').count() === 1, 'a running CLI shows Active in the board menu')
  const activeAgent = agentsMenu.locator('button', { hasText: 'Claude Code' })
  const beforeFocus = readFileSync(LAUNCH_LOG, 'utf8').length
  await activeAgent.click()
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').slice(beforeFocus) === 'show Terminal app Claude Code\n'), 'Active targets this board and agent without launching another session')
  await showAgents()
  await activeAgent.click({ modifiers: ['Alt'] })
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').slice(beforeFocus).includes(`terminal ${WS} :: PELOTA_BOX='app' claude`)), 'Option-click opens another agent on the same board')
  const secondAgent = spawn(join(HOME, 'fake-agent', 'claude'), ['60'], { cwd: WS, stdio: 'ignore' })
  const terminal = page.locator('.topbar .running-agents')
  check(await until(() => terminal.getAttribute('aria-expanded').then(v => v === 'false'), 8000), 'two sessions enable the terminal dropdown')
  await terminal.click()
  const sessionRows = page.locator('.running-menu button')
  check(await sessionRows.count() === 2 && (await sessionRows.last().textContent()).includes('Claude Code 2'), 'same-project sessions have distinct entries')
  const focusRequest = page.waitForRequest(r => r.url().endsWith('/api/running/show'))
  await sessionRows.last().click()
  const selected = (await focusRequest).postDataJSON()
  check(selected.session && selected.box === 'app' && selected.agent === 'Claude Code' && await sessionRows.count() === 0, 'selecting a session targets that entry and closes the dropdown')
  secondAgent.kill()
  fakeAgent.kill()
  check(await until(() => page.locator('.topbar .running-agents:disabled').isVisible(), 8000), 'the terminal stays visible and disabled when the agent stops')
  // Codex not connected (or its config reset): opening it connects it, keeping its other settings.
  writeFileSync(join(FAKE_HOME, '.codex', 'config.toml'), '[tui]\nscreen_reader_detection_done = true\n')
  rmSync(join(FAKE_HOME, '.codex', 'AGENTS.md'))
  await launchAgent('Codex', 'Mobile app')
  check(await until(() => diskBox('app').data.agents?.includes('Codex')), 'launch still records the agent on disk')
  check(await until(() => page.locator('.toast', { hasText: 'Connected Codex to Pelota' }).count().then((c) => c === 1)), 'opening an unconnected Codex onto a board connects it, and says so')
  check(readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8').includes('[mcp_servers.pelota]') && readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8').includes('[tui]') && readFileSync(join(FAKE_HOME, '.codex', 'AGENTS.md'), 'utf8').includes('get_board'), "so Codex sessions started outside Pelota load boards too, keeping Codex's settings")
  check(await until(() => /PELOTA_BOX='app' codex -c 'mcp_servers\.pelota\.command="sh"' -c 'mcp_servers\.pelota\.args=\["[^"]+run\.sh","[^"]+pelota-mcp\.mjs"\]' -c 'developer_instructions="This session was opened from Pelota.*get_board.*what changed since your last session.*wait for the person.*' 'Load the Pelota board “Mobile app”\.'/.test(readFileSync(LAUNCH_LOG, 'utf8'))), 'opening Codex opens it in the same folder with Pelota connected, told to load the board and wait')
  check(!/codex .*tui\.show_tooltips/.test(readFileSync(LAUNCH_LOG, 'utf8')), "in Terminal, Codex's screen is left as the person set it")
  // Once Codex trusts Pelota's session hook, it starts quietly (the hook loads the board)
  appendFileSync(join(FAKE_HOME, '.codex', 'config.toml'), `\n[hooks.state.${JSON.stringify(`${join(FAKE_HOME, '.codex', 'hooks.json')}:session_start:0:0`)}]\ntrusted_hash = "sha256:test"\n`)
  const quietAt = readFileSync(LAUNCH_LOG, 'utf8').length
  await launchAgent('Codex', 'Mobile app')
  const quietLog = () => readFileSync(LAUNCH_LOG, 'utf8').slice(quietAt)
  check(await until(() => /^terminal .*\n.*codex .*session hook/m.test(quietLog())) && !quietLog().includes('Load the Pelota board'), 'with its session hook trusted, Codex starts quietly in Terminal')
  // Clear errors: each setup failure says what happened and what to do, and marks the agent's icon.
  const PLUGINS = join(FAKE_HOME, '.claude', 'plugins', 'installed_plugins.json')
  const plugins = readFileSync(PLUGINS, 'utf8')
  rmSync(PLUGINS)
  writeFileSync(join(HOME, 'claude-fail'), '')
  const launchesBefore = readFileSync(LAUNCH_LOG, 'utf8')
  await page.locator('.toast .link[aria-label="Dismiss"]').click({ timeout: 500 }).catch(() => {})
  await launchAgent('Claude Code', 'Mobile app')
  check(
    await until(() => page.locator('.toast.is-error', { hasText: `Claude Code couldn't install Pelota's plugin (Marketplace "pelota" not found). Try again from the board’s Agents menu.` }).count().then((c) => c === 1)),
    "when Claude Code can't install the plugin, the error says why and what to do",
  )
  check(readFileSync(LAUNCH_LOG, 'utf8') === launchesBefore, "and Claude Code doesn't open without it")
  await showAgents()
  const claudeIcon = agentsMenu.locator('[role="menuitem"]', { hasText: 'Claude Code' })
  check(await until(async () => (await claudeIcon.getAttribute('data-tip'))?.includes("couldn't install")), 'the menu shows the setup problem until it works')
  rmSync(join(HOME, 'claude-fail'))
  await claudeIcon.click()
  await until(() => readFileSync(LAUNCH_LOG, 'utf8') !== launchesBefore)
  // The mock CLI doesn't write Claude's installation registry.
  writeFileSync(PLUGINS, plugins)
  await showAgents()
  check(await until(async () => (await claudeIcon.locator('small').textContent()) === 'Open'), 'once installing works, Open replaces Retry')
  await page.keyboard.press('Escape')
  const CODEX_TOML = join(FAKE_HOME, '.codex', 'config.toml')
  const codexToml = readFileSync(CODEX_TOML, 'utf8')
  writeFileSync(CODEX_TOML, '[tui]\n')
  chmodSync(CODEX_TOML, 0o444)
  await launchAgent('Codex', 'Mobile app')
  check(
    await until(() => page.locator('.toast.is-error', { hasText: "Couldn't connect Codex: ~/.codex/config.toml can't be changed (Pelota isn't allowed to change it)." }).count().then((c) => c === 1)),
    "when Codex's settings can't be changed, the error names the file and why",
  )
  chmodSync(CODEX_TOML, 0o644)
  writeFileSync(CODEX_TOML, codexToml)
  const launchRoute = '**/api/launch?canvas=' + encodeURIComponent(await page.evaluate(() => window.primerStore.getState().boardId))
  await page.route(launchRoute, (r) => r.abort('connectionrefused'))
  await launchAgent('Codex', 'Mobile app')
  check(await until(() => page.locator('.toast.is-error', { hasText: "Pelota isn't running. Start it again with npx pelota" }).count().then((c) => c === 1)), "when Pelota's server is gone, the canvas says so and how to start it")
  await page.unroute(launchRoute)
  await page.locator('.toast .link[aria-label="Dismiss"]').click({ timeout: 500 }).catch(() => {})
  // Tidying: a post-it unchanged for a week fades, and agents are told and shown how to clean up.
  const OLD_NOTE = join(WS, 'pelota', 'notes', 'use-stripe-checkout.md')
  writeFileSync(OLD_NOTE, 'Use Stripe Checkout, not Elements\n')
  const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000)
  utimesSync(OLD_NOTE, tenDaysAgo, tenDaysAgo)
  const oldIdea = page.locator('.idea', { hasText: 'Use Stripe Checkout' })
  check(await until(() => oldIdea.evaluate((e) => e.classList.contains('is-stale') && getComputedStyle(e).opacity === '0.5').catch(() => false)), 'a post-it unchanged for a week fades on the canvas')
  await oldIdea.hover()
  check(await until(() => oldIdea.evaluate((e) => getComputedStyle(e).opacity === '1')), 'and shows fully when hovered')
  await page.mouse.move(5, 300)
  check((await call('get_board', { board: 'app' })).text.includes('This board needs tidying (1 unchanged for 7 days or more). When you next update it, call tidy_board'), 'get_board tells agents a board needs tidying, and why')
  const tidy = (await call('tidy_board', { board: 'app' })).text
  const oldId = /Use Stripe Checkout, not Elements \[id ([^,]+), by the person, unchanged 10 days\]/.exec(tidy)?.[1]
  check(!!oldId && tidy.includes('## How to tidy') && tidy.includes('Merge post-its that say the same thing'), 'tidy_board lists each post-it with its age, and how to clean up')
  await call('remove_note', { id: oldId })
  check(await until(() => oldIdea.count().then((c) => c === 0)), 'an agent tidying removes it from the canvas')
  // Arrange: the same masonry as Tidy on the canvas, like with like, AGENTS.md first.
  for (const t of ['Arrange test one', 'Arrange test two', 'Arrange test three']) await call('add_note', { board: 'app', text: t })
  const appCards = () => disk().boards.flatMap((b) => b.nodes).filter((n) => n.parentId === 'app')
  check(await until(() => page.locator('.idea', { hasText: 'Arrange test three' }).count().then((c) => c === 1)), 'new post-its for arranging reach the canvas')
  const arranged = (await call('arrange_board', { board: 'Mobile app' })).text
  const cards = appCards()
  const guideCard = cards.find((n) => n.data.guide)
  check(arranged.startsWith('Arranged "Mobile app" in columns') && guideCard.position.x === 24 && guideCard.position.y === 64, 'arrange_board lays the board out in masonry columns, AGENTS.md first')
  const rects = async () => {
    await page.waitForTimeout(300)
    return Promise.all(appCards().map((n) => page.locator(`.react-flow__node[data-id="${n.id}"]`).boundingBox()))
  }
  check(await until(async () => {
    const r = await rects()
    if (r.some((x) => !x)) return false
    const overlap = r.some((a, i) => r.some((b, j) => i < j && a.x < b.x + b.width - 1 && b.x < a.x + a.width - 1 && a.y < b.y + b.height - 1 && b.y < a.y + a.height - 1))
    const tops = new Set(r.map((x) => Math.round(x.y)))
    return !overlap && tops.size < r.length
  }), 'on the canvas the cards sit in columns, none overlapping')
  check((await call('arrange_board', { board: 'app' })).text.includes('already tidy'), 'arranging again changes nothing')
  {
    // Like with like: each kind of card in a band of its own, post-its first and saved conversations last
    await call('write_file', { board: 'app', name: 'Grouping one.md', content: '# One' })
    await call('write_file', { board: 'app', name: 'Grouping two.md', content: '# Two' })
    const grouped = (await call('arrange_board', { board: 'app' })).text
    const kinds = appCards().filter((n) => !n.data.guide && !n.data.pinned)
    const ys = (is) => kinds.filter(is).map((n) => n.position.y)
    const notesY = ys((n) => n.type === 'idea'), docY = ys((n) => n.type === 'file' && n.data.kind === 'text')
    check(notesY.length > 1 && docY.length > 1 && Math.max(...notesY) + 160 <= Math.min(...docY) && new Set(docY).size === 1, `arranging groups the cards by kind: post-its together, then the documents in a band of their own (${notesY.length} post-its, ${docY.length} documents; ${grouped})`)
    check((await call('arrange_board', { board: 'app' })).text.includes('already tidy'), 'and grouped, arranging again changes nothing')
    {
      // A pinned card stays where it is, and the others are laid out around it, never on it
      const { byKind } = await import('../src/tidy.ts')
      const note = (id, x, y) => ({ id, type: 'idea', data: {}, x, y, w: 160, h: 160 })
      const pin = { x: 200, y: 64, w: 160, h: 160 }
      const some = Array.from({ length: 8 }, (_, i) => note(`n${i}`, 30 * i, 500))
      const laid = byKind(some, 24, 64, 700, 16, [pin]).at
      const hits = (p) => p.x < pin.x + pin.w && pin.x < p.x + 160 && p.y < pin.y + pin.h && pin.y < p.y + 160
      const again = byKind(some.map((n) => ({ ...n, ...laid.get(n.id) })), 24, 64, 700, 16, [pin]).at
      check(![...laid.values()].some(hits) && [...laid].every(([id, p]) => again.get(id).x === p.x && again.get(id).y === p.y), 'tidying lays cards out around a pinned one, and doing it again changes nothing')
    }
    // Headings keep their cards: arranging moves only the loose ones, and a section moves down whole when it must
    await call('create_board', { title: 'Sections kept' })
    await call('add_note', { board: 'Sections kept', text: 'Loose one' })
    await call('add_heading', { board: 'Sections kept', text: 'Todo' })
    await call('add_note', { board: 'Sections kept', text: 'Held under Todo', heading: 'Todo' })
    for (const t of ['Loose two', 'Loose three', 'Loose four', 'Loose five', 'Loose six']) await call('add_note', { board: 'Sections kept', text: t })
    const sec = () => disk().boards.flatMap((b) => b.nodes).filter((n) => n.parentId === disk().boards.flatMap((b) => b.nodes).find((x) => x.type === 'primer' && x.data.title === 'Sections kept')?.id)
    const off = () => { const h = sec().find((n) => n.type === 'heading'), c = sec().find((n) => n.data.text === 'Held under Todo'); return { dx: c.position.x - h.position.x, dy: c.position.y - h.position.y, hy: h.position.y } }
    const was = off()
    const out = (await call('arrange_board', { board: 'Sections kept' })).text
    const now = off()
    const looseYs = sec().filter((n) => n.type === 'idea' && n.data.text.startsWith('Loose')).map((n) => n.position.y)
    check(now.dx === was.dx && now.dy === was.dy && looseYs.some((y) => y + 160 <= now.hy) && looseYs.every((y) => y + 160 <= now.hy || y > now.hy), `arranging leaves a heading's post-it under it, and the section sits below the loose cards (${out})`)
    check((await call('arrange_board', { board: 'Sections kept' })).text.includes('already tidy') && off().hy === now.hy, 'and arranging that board again changes nothing')
  }
  // Stack: one messy pile of post-its, a neat stack for each other kind.
  const piledText = (await call('stack_board', { board: 'app' })).text
  check(/^Stacked "Mobile app": AGENTS\.md \(1\), post-its \(\d+\)/.test(piledText), `stack_board makes a stack per kind of card (${piledText})`)
  const noteIds = appCards().filter((n) => n.type === 'idea').map((n) => n.id)
  check(await until(async () => {
    const r = await Promise.all(noteIds.map((id) => page.locator(`.react-flow__node[data-id="${id}"]`).boundingBox()))
    const piledUp = r.every((a) => a && r.every((b) => b && Math.abs(a.x - b.x) <= 36 && Math.abs(a.y - b.y) <= 36))
    const marked = await page.locator('.idea.is-piled').count()
    return piledUp && marked === noteIds.length
  }), 'on the canvas the post-its lie in one pile, each a little off')
  const topNote = async () => {
    const z = await Promise.all(noteIds.map(async (id) => [id, Number(await page.locator(`.react-flow__node[data-id="${id}"]`).evaluate((e) => getComputedStyle(e).zIndex))]))
    const top = z.sort((a, b) => b[1] - a[1])[0][0]
    return page.locator(`.react-flow__node[data-id="${top}"] .idea`).textContent()
  }
  check(await until(async () => (await topNote()).includes('Arrange test three')), 'the newest post-it is on top of the pile')
  check((await call('arrange_board', { board: 'app' })).text.startsWith('Arranged'), 'arranging spreads the pile out again')
  await box('Mobile app').locator('.folder-badge').click()
  await page.locator('.folder-menu button', { hasText: 'Show in Finder' }).click()
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`reveal ${WS}`)), 'Show in Finder opens the folder')
  {
    const stub = (app, bin) => {
      const dir = join(FAKE_HOME, 'Applications', app + '.app', 'Contents/Resources/app/bin')
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, bin), '')
    }
    const setupEditor = async (editor) => {
      const offset = readFileSync(LAUNCH_LOG, 'utf8').length
      await showAgents()
      if (editor === 'Cursor') check(await agentsMenu.locator('button.is-missing', { hasText: 'VS CodeInstall' }).count() === 1, 'missing editors offer installation')
      const label = editor === 'Cursor' ? 'Grok Build' : editor
      await agentsMenu.locator('button', { hasText: label + 'Connect' }).click()
      const setup = () => readFileSync(LAUNCH_LOG, 'utf8').slice(offset).match(/editor-mcp (.+)/)?.[1]
      if (!await until(() => !!setup())) throw Error('No editor setup request')
      const url = new globalThis.URL(setup())
      const cursor = editor === 'Cursor'
      const config = JSON.parse(cursor ? Buffer.from(url.searchParams.get('config'), 'base64').toString() : decodeURIComponent(url.search.slice(1)))
      check((cursor ? url.protocol === 'cursor:' && url.host === 'anysphere.cursor-deeplink' && url.pathname === '/mcp/install' && url.searchParams.get('name') === 'pelota'
        : url.protocol === 'vscode:' && url.pathname === 'mcp/install' && config.name === 'pelota') &&
        config.command === process.execPath && config.args.length === 1 && config.args[0] === join(process.cwd(), 'plugin/server/pelota-mcp.mjs'), editor + ' gets its native Pelota MCP install link')
      const dir = join(FAKE_HOME, cursor ? '.cursor' : 'Library/Application Support/Code/User')
      mkdirSync(dir, {recursive: true})
      const file = join(dir, 'mcp.json')
      const settings = '{\n// existing config\n"' + (cursor ? 'mcpServers' : 'servers') + '":{"pelota":' + JSON.stringify(config) + ',},}'
      writeFileSync(file, settings)
      const { boardDenied, editorAccess } = await import('../server/editorAccess.ts')
      const name = cursor ? 'cursor-vscode' : 'Visual Studio Code'
      check(!editorAccess(editor, 'app'), editor + ' starts unverified even when configured')
      await showAgents()
      check(await until(async () => await agentsMenu.locator('button', { hasText: label + 'Open editor' }).count() === 1), editor + ' offers Open editor once configured')
      await page.keyboard.press('Escape')
      boardDenied(name, Object.assign(new Error('blocked'), { code: 'EPERM', path: join(WS, 'pelota', '.board.json') }))
      await showAgents()
      const row = agentsMenu.locator('button', { hasText: label })
      check(await until(async () => (await row.textContent()).includes('Retry') && (await row.getAttribute('data-tip')).includes('project folder')), editor + ' explains denied access on the affected board')
      await page.keyboard.press('Escape')
      const client = new Client({ name, version: '1' })
      try {
        await client.connect(new StdioClientTransport({ command: config.command, args: config.args, env }))
        const board = await client.callTool({ name: 'get_board', arguments: { folder: WS } })
        check(!board.isError && board.content[0].text.includes('# Mobile app'), editor + ' can load the project board from the generated command')
      } finally { await client.close() }
      check(editorAccess(editor, 'app')?.status === 'verified' && !editorAccess(editor, 'site'), editor + ' verifies only the board actually read')
      await showAgents()
      await page.evaluate(() => window.dispatchEvent(new Event('focus')))
      const active = row.locator('.agent-active')
      check(await until(async () => await active.count() === 1 && await active.innerText() === 'Active', 8000) &&
        !await agentsMenu.locator('.agent-dot').count(), editor + ' shows activity as text in the submenu without circles')
      await row.click()
      const after = () => readFileSync(LAUNCH_LOG, 'utf8').slice(offset)
      check(await until(() => after().includes('editor ' + JSON.stringify([cursor ? 'cursor' : 'code', WS]))) &&
        after().split('editor-mcp ').length === 2 && readFileSync(file, 'utf8') === settings, editor + ' opens the project without reinstalling or changing settings')
    }
    stub('Grok Build', 'cursor')
    await setupEditor('Cursor')
    await box('Mobile app').locator('.folder-badge').click()
    await page.getByRole('menuitem', { name: 'Open in Editor' }).click()
    const launched = (...args) => readFileSync(LAUNCH_LOG, 'utf8').includes('editor ' + JSON.stringify(args))
    check(await until(() => launched('cursor', WS)), 'Open in Editor sends the board folder to Cursor when only Cursor is installed')
    const source = join(REPO, 'src', 'Checkout.tsx')
    mkdirSync(join(REPO, 'src'), { recursive: true })
    const checkout = ('// Checkout ' + 'wrap '.repeat(22) + '\n').repeat(41) + 'const price = calculatePrice(cart)\n'
    writeFileSync(source, checkout)
    symlinkSync(LAUNCH_LOG, join(REPO, 'outside.ts'))
    const body = 'See src/Checkout.tsx and src/Checkout.tsx:42. Also `src/My Card.tsx`, outside.ts, missing.md and https://example.org/test.ts [Docs](https://example.org/docs).'
    const res = await call('add_note', { board: 'site', text: body })
    const note = res.text.match(/id ([\w-]+)/)[1]
    const refs = page.locator(`.react-flow__node[data-id="${note}"] .note-ref`)
    check(await until(async () => (await refs.allTextContents()).join('|') === 'src/Checkout.tsx|https://example.org/test.ts|Docs'), 'only an exact project path and web links resolve, skipping missing files, aliases and line references')
    check(await refs.last().getAttribute('href') === 'https://example.org/docs', 'Markdown links keep the destination behind their label')
    const project = page.getByLabel('Project source')
    async function pickSource(name) {
      await page.evaluate(() => {
        const store = window.primerStore
        store.setState({ nodes: store.getState().nodes.map(n => ({ ...n, selected: n.id === 'site' })) })
      })
      await page.keyboard.press('Meta+Shift+f')
      await page.locator('.link-picker input').fill(name)
      await page.locator('.project-search button', { hasText: name }).filter({ hasText: /File$/ }).click()
      await project.waitFor()
    }
    await page.evaluate(() => {
      const store = window.primerStore
      store.setState({ nodes: store.getState().nodes.map(n => ({ ...n, selected: n.id === 'site' })) })
    })
    await page.keyboard.press('Meta+p')
    check(!await page.locator('.project-search').count(), 'the old file-only shortcut is gone')
    await page.keyboard.press('Meta+Shift+f')
    const searchInput = page.locator('.project-search input')
    check(await searchInput.evaluate(el => getComputedStyle(el).borderBottomWidth === '0px'), 'no divider before there are results')
    await searchInput.fill('also `src/My')
    await page.locator('.project-search button', { hasText: 'Post-it' }).click()
    check(await until(() => page.evaluate(id => window.primerStore.getState().nodes.some(n => n.id === id && n.selected), note)), 'search selects a post-it by content')
    for (let i = 0; i < 10; i++) writeFileSync(join(REPO, 'src', 'result-' + i + '.txt'), 'scrolltest')
    await page.keyboard.press('Meta+Shift+f')
    await searchInput.fill('scrolltest')
    const results = page.locator('.project-search .picker-results')
    await results.locator('button').nth(9).waitFor()
    check(await results.evaluate(el => el.clientHeight <= 240 && el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth), 'project results stay short and scroll')
    const first = results.locator('button').first()
    await first.hover()
    check(await first.evaluate(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)' && getComputedStyle(el.querySelector('.picker-title'), '::after').content.includes('→')), 'hover shows an arrow without a background')
    await searchInput.fill('calculateprice')
    await results.locator('button', { hasText: 'Checkout.tsx' }).waitFor()
    await searchInput.press('Enter')
    await project.waitFor()
    check(await until(() => project.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd) === 'calculatePrice')), 'content search selects the match in the file')
    for (let i = 0; i < 10; i++) rmSync(join(REPO, 'src', 'result-' + i + '.txt'))
    await page.locator('.code-editor .hljs-keyword').first().waitFor()
    await project.evaluate(el => { el.focus(); el.scrollTop = el.scrollHeight })
    await project.evaluate(el => {
      const at = el.value.indexOf('(cart)')
      el.setSelectionRange(at, at)
    })
    check(await until(() => page.evaluate(() => CSS.highlights.get('pair')?.size === 2)), 'matching brackets highlight in the active editor')
    await project.focus()
    await project.evaluate(el => el.setSelectionRange(el.value.indexOf('const price'), el.value.length - 1))
    check(await page.locator('.doc-panel').getByRole('button', { name: /add (to )?post-it/i }).count() === 0, 'selecting code offers no post-it action')
    await project.press('Meta+f')
    const findCode = page.locator('.code-find input').first()
    const options = page.getByRole('button', { name: 'Find options' })
    const findAction = async name => {
      await options.click()
      await page.locator('.find-options .menu button', { hasText: name }).click()
    }
    const fields = page.locator('.code-find .find-field')
    check(await page.locator('.code-find button').count() === 1 && await fields.evaluateAll(els =>
      els.length === 2 && els[0].offsetWidth === els[1].offsetWidth && els[0].offsetLeft === els[1].offsetLeft), 'Find and Replace line up with a single options button')
    if (process.env.PELOTA_EDITOR_SHOTS) {
      await findCode.fill('')
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        await page.locator('.code-find').screenshot({ path: process.env.PELOTA_EDITOR_SHOTS + '-empty-' + colorScheme + '.png' })
      }
    }
    await findCode.fill('wrap')
    await findAction('Next match')
    check(await page.locator('.find-field [role=status]').innerText().then(s => s === '2 of 902'), 'Next match advances from the Find menu')
    await findCode.press('Shift+Enter')
    check(await page.locator('.find-field [role=status]').innerText().then(s => s === '1 of 902'), 'Shift Enter returns to the previous match')
    if (process.env.PELOTA_EDITOR_SHOTS) {
      const bounds = await page.locator('.doc-panel').boundingBox()
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        await page.screenshot({ clip: { ...bounds, height: 320 }, path: process.env.PELOTA_EDITOR_SHOTS + '-find-' + colorScheme + '.png' })
        await options.click()
        await page.screenshot({ clip: { ...bounds, height: 320 }, path: process.env.PELOTA_EDITOR_SHOTS + '-menu-' + colorScheme + '.png' })
        await page.keyboard.press('Escape')
      }
    }
    await page.getByRole('button', { name: 'Collapse panel' }).click()
    await page.getByRole('button', { name: 'Expand panel' }).click()
    check(!await page.locator('.code-find').count() && await project.isVisible(), 'collapsing dismisses Find and Replace and keeps the editor')
    await project.press('Meta+f')
    await findCode.fill('cart')
    await page.getByLabel('Replacement', { exact: true }).fill('basket')
    check(await page.evaluate(() => CSS.highlights.get('code-match')?.size === 1), 'the current match stays highlighted while typing')
    if (process.env.PELOTA_EDITOR_SHOTS) {
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        await page.locator('.doc-panel').screenshot({ path: process.env.PELOTA_EDITOR_SHOTS + '-' + colorScheme + '.png' })
      }
    }
    await findAction(/^Replace$/)
    check((await project.inputValue()).includes('(basket)') && readFileSync(source, 'utf8') === checkout, 'replace keeps project edits in the draft')
    await findCode.press('Escape')
    await project.press('Meta+z')
    check(await project.inputValue() === checkout, 'native undo restores the replaced match')
    await project.press('Meta+f')
    await findCode.fill('cart')
    await page.getByLabel('Replacement', { exact: true }).fill('basket')
    await page.getByLabel('Replacement', { exact: true }).press('Enter')
    check((await page.locator('.doc-tab.is-current').textContent()).includes('•'), 'an edited project tab has a visible dot')
    if (process.env.PELOTA_EDITOR_SHOTS) {
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        const panel = await page.locator('.doc-panel').boundingBox()
        await page.screenshot({ clip: { ...panel, height: 255 }, path: process.env.PELOTA_EDITOR_SHOTS + '-dirty-' + colorScheme + '.png' })
      }
    }
    await findCode.press('Meta+s')
    check(await until(() => readFileSync(source, 'utf8').includes('(basket)')), 'Command S from Find writes the replacement to disk')
    await page.locator('.doc-content:not([hidden]) .save-status').waitFor()
    await findCode.press('Escape')
    await project.fill(checkout)
    await project.press('Meta+s')
    check(await until(() => readFileSync(source, 'utf8') === checkout), 'the project source is restored')
    await pickSource('Checkout.tsx')
    check(await until(async () => await project.count() === 1 && await project.inputValue() === checkout), 'search reuses the project tab')
    const external = page.locator('.doc-panel').getByRole('button', { name: 'Open in Grok Build' })
    await external.click()
    check(await until(() => launched('cursor', source)), 'the panel can open the file in Cursor')
    check(await project.evaluate(el => el.wrap === 'off' && el.scrollWidth > el.clientWidth), 'project source starts unwrapped')
    const rightInset = await project.evaluate(el => el.parentElement.getBoundingClientRect().right - el.getBoundingClientRect().right)
    await project.evaluate(el => { el.scrollLeft = 120 })
    check(await until(() => project.evaluate(el => el.scrollLeft > 0 && el.previousElementSibling.scrollLeft === el.scrollLeft)), 'highlighting scrolls horizontally with the source')
    const wrap = page.getByRole('button', { name: 'Wrap lines', exact: true })
    await wrap.click()
    check(rightInset === 20 && await project.evaluate(el => parseFloat(getComputedStyle(el).paddingRight)) === rightInset, 'unwrapped text clips at the wrapped right inset')
    check(await project.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollLeft === 0), 'wrapping fits long lines to the editor')
    await page.getByRole('button', { name: 'Unwrap lines' }).click()
    check(await project.inputValue() === checkout && await project.evaluate(el => el.scrollWidth > el.clientWidth), 'unwrapping preserves source text')
    await wrap.click()
    await project.fill('function test() {\n  if (true) {\n    return "}" + "' + 'hello '.repeat(20) + '"\n  }\n}')
    await project.evaluate(el => {
      const at = el.value.indexOf('if (true) {') + 11
      el.setSelectionRange(at, at)
    })
    check(await until(() => project.evaluate(el => {
      const guides = el.parentElement.querySelectorAll('.code-lines i')
      const active = el.parentElement.querySelector('.code-lines i.active')
      return guides.length === 4 && active && active.offsetHeight < active.parentElement.offsetHeight
    })), 'nested bracket guides highlight the active pair and leave wrapped continuations clear')
    await project.evaluate(el => {
      const at = el.value.indexOf('return')
      el.setSelectionRange(at, at)
    })
    const activeRow = page.locator('.code-lines > .is-active')
    check(await until(() => activeRow.evaluate(row => {
      const style = getComputedStyle(row, '::after')
      return row.dataset.number === '3' && parseFloat(style.height) === row.offsetHeight && parseFloat(style.width) === row.parentElement.clientWidth
    })), 'the active line highlight spans the full width and all wrapped rows')
    await project.evaluate(el => el.setSelectionRange(el.selectionStart, el.selectionStart + 6))
    check(await until(() => activeRow.evaluate(row => getComputedStyle(row, '::after').content === 'none')), 'selecting text hides the row highlight')
    await project.evaluate(el => el.setSelectionRange(el.value.indexOf('if'), el.value.indexOf('\n  }') - 8))
    if (process.env.PELOTA_EDITOR_SHOTS) {
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        const panel = await page.locator('.doc-panel').boundingBox()
        await page.screenshot({ clip: { ...panel, height: 310 }, path: process.env.PELOTA_EDITOR_SHOTS + '-selected-' + colorScheme + '.png' })
      }
    }
    await project.fill(checkout + '// local edit\n')
    check(await page.locator('.code-lines i').count() === 0, 'editing away a block clears its guides')
    await project.press('Meta+s')
    check(await until(() => readFileSync(source, 'utf8') === checkout + '// local edit\n'), 'saving a project tab edits the real source file')
    await project.fill('// inserted\n// twice\n' + checkout)
    await project.press('Meta+s')
    check(await until(() => readFileSync(source, 'utf8') === '// inserted\n// twice\n' + checkout), 'a second save updates the same file')
    await project.evaluate(el => el.setSelectionRange(el.value.indexOf('const price'), el.value.length - 1))
    const beforeMove = '// inserted\n// twice\n' + checkout
    const statement = 'const price = calculatePrice(cart)'
    await project.press('Meta+x')
    await project.press('Meta+ArrowUp')
    await project.press('Meta+v')
    await project.press('Enter')
    const movedText = statement + '\n' + beforeMove.replace(statement, '')
    check(await project.inputValue() === movedText, 'cut and paste moves a statement without leaving the original')
    await project.press('Meta+s')
    check(await until(() => readFileSync(source, 'utf8') === movedText) &&
      await project.inputValue() === movedText, 'saving a moved line preserves exactly the displayed text')
    await project.fill(beforeMove)
    await project.evaluate(el => el.previousElementSibling.append('stale syntax layer'))
    await project.press('Meta+s')
    check(await until(async () => (await page.locator('.project-warning').textContent()).includes('Save stopped')) &&
      readFileSync(source, 'utf8') === movedText, 'a stale syntax layer stops the save before it touches disk')
    check(await project.evaluate(el => el.previousElementSibling?.tagName !== 'PRE') &&
      await project.inputValue() === beforeMove, 'the actual draft is visible for review without the stale highlighting')
    await project.press('Meta+s')
    check(await until(() => readFileSync(source, 'utf8') === beforeMove), 'saving succeeds after the displayed code matches the draft')
    await project.fill('local draft')
    await refs.first().evaluate(el => el.click())
    check(await project.inputValue() === 'local draft' && await page.locator('.doc-tab.is-current').count() === 1, 'a post-it reopens the file without replacing a draft')
    check(!(await page.evaluate(() => window.saveCanvasBeforeQuit())), 'a project draft prevents a clean desktop quit')
    page.once('dialog', d => d.dismiss())
    await project.press('Escape')
    check(await project.inputValue() === 'local draft', 'canceling close preserves the unsaved project draft')
    writeFileSync(source, '// Checkout\n')
    await page.locator('.doc-panel .link').click()
    check(await until(() => page.locator('.project-warning').innerText().then(t => t.includes('changed on disk'))) &&
      await project.inputValue() === 'local draft' && readFileSync(source, 'utf8') === '// Checkout\n', 'an external edit blocks the save and leaves the draft intact')
    page.once('dialog', d => d.accept())
    await project.press('Escape')
    await project.waitFor({ state: 'detached' })
    stub('Development/VS Code Renamed', 'code')
    await setupEditor('VS Code')
    writeFileSync(join(REPO, 'src', 'My Card.tsx'), '')
    await pickSource('My Card.tsx')
    await page.getByRole('button', { name: 'Open in VS Code' }).click()
    await project.press('Escape')
    check(await until(() => launched('code', join(REPO, 'src', 'My Card.tsx'))), 'VS Code opens a quoted path with spaces as one argument')
    const status = (value) => page.evaluate(async (body) => (await fetch('/api/editor', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).status, { note, value })
    check(await status('outside.ts') >= 400, 'legacy note requests cannot open a project file')
    check(diskNodes().find((n) => n.id === note).data.text === body, 'editor links keep the original Markdown intact')
    const post = page.locator(`.react-flow__node[data-id="${note}"] .idea`)
    await post.dispatchEvent('dblclick')
    const editor = post.locator('textarea')
    await editor.fill('Read this')
    await editor.evaluate(el => el.setSelectionRange(5, 9))
    await editor.press('Meta+k')
    const destination = page.getByLabel('Link destination')
    await destination.press('Escape')
    check(await until(() => editor.evaluate(el => document.activeElement === el && el.selectionStart === 5 && el.selectionEnd === 9)), 'cancel linking restores the post-it selection')
    await editor.press('Meta+k')
    await destination.fill('My Card.tsx')
    check(await page.locator('.link-picker button', { hasText: 'My Card.tsx' }).count() === 0, 'source files are absent from the link picker')
    await destination.fill('https://example.org')
    await destination.press('Enter')
    check(await editor.inputValue() === 'Read [this](https://example.org)', 'linking a selection writes Markdown')
    await editor.press('Escape')
    await call('remove_note', { id: note })
  }
  await box('Mobile app').locator('.folder-badge').click()
  await page.locator('.folder-menu button', { hasText: 'Change folder' }).click()
  check(await until(() => box('Mobile app').locator('.folder-badge').getAttribute('aria-description').then((t) => t?.endsWith('/mobile-app'))), 'Change folder switches the box to your repo')
  check(diskBox('app').data.folder === PICKED && existsSync(join(PICKED, 'pelota', 'notes')) && !existsSync(join(WS, 'pelota')), 'and its files move there')
  await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 700 } })
  check((await box('Website relaunch').locator('.box-agents, .box-agent').count()) === 0, 'the board header has no agent circles')

  // 16. Files, images and sketches: the box is a desktop
  const siteBox = await box('Website relaunch').boundingBox()
  const over = { x: siteBox.x + siteBox.width - 200, y: siteBox.y + siteBox.height - 80 }
  {
    const siteFile = join(REPO, 'thinking.html')
    writeFileSync(siteFile, '<p>Original</p>')
    const dropCode = async text => {
      const dataTransfer = await page.evaluateHandle(content => {
        const d = new DataTransfer()
        d.items.add(new File([content], 'thinking.html', { type: 'text/html' }))
        return d
      }, text)
      await page.dispatchEvent('.board', 'drop', { dataTransfer, clientX: over.x - 180, clientY: over.y })
    }
    await dropCode('<p>Different</p>')
    await page.locator('.toast', { hasText: 'Couldn’t match thinking.html' }).waitFor()
    await dropCode('<p>Original</p>')
    const link = page.locator('.idea .project-ref', { hasText: 'thinking.html' })
    await link.waitFor()
    await link.evaluate(el => el.click())
    const html = page.getByLabel('Project source')
    await html.fill('<p>Edited</p>')
    await html.press('Meta+s')
    check(await until(() => readFileSync(siteFile, 'utf8') === '<p>Edited</p>') &&
      !existsSync(join(REPO, 'pelota/documents/thinking.html')), 'a dropped HTML link saves the original without creating a copy')
    await page.getByRole('button', { name: 'Open in VS Code' }).click()
    check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(JSON.stringify(['code', siteFile]))), 'the drop opens the same file in VS Code')
    writeFileSync(siteFile, '<p>External</p>')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    check(await until(async () => await html.inputValue() === '<p>External</p>'), 'returning to Pelota refreshes a clean project tab')
    await html.fill('Draft')
    writeFileSync(siteFile, 'Another edit')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await html.press('Meta+s')
    await page.locator('.project-warning').waitFor()
    check(await html.inputValue() === 'Draft' && readFileSync(siteFile, 'utf8') === 'Another edit', 'external saves preserve both the local draft and the on-disk edit')
    page.once('dialog', d => d.accept())
    await html.press('Escape')
    await html.waitFor({ state: 'detached' })
  }
  // Drop a text file on the box
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add(new File(['# Copy deck\n\nHeadline: Faster checkout, fewer steps.'], 'Copy deck.md', { type: 'text/markdown' }))
    return d
  })
  await page.dispatchEvent('.board', 'drop', { dataTransfer: dt, clientX: over.x, clientY: over.y })
  check(await until(() => diskNodes().some((n) => n.type === 'file' && n.data.name === 'Copy deck.md' && n.parentId === 'site')), 'a dropped text file lands in the box')
  check(await until(() => page.locator('.file-card', { hasText: 'Copy deck.md' }).count().then((c) => c === 1)), 'and shows on the canvas')
  await page.locator('.file-card', { hasText: 'Copy deck.md' }).click()
  await page.keyboard.press('Meta+c')
  // Paste at the edge so the board grows. Hold its save response until after
  // Undo, forcing the board refresh to race the pending removal.
  const releaseCopy = Promise.withResolvers()
  await page.route('**/api/patch', async (route) => {
    if (!route.request().postDataJSON().upserts.some((n) => n.data.copyFrom)) return route.continue()
    const response = await route.fetch()
    await releaseCopy.promise
    await route.fulfill({ response })
  })
  await page.mouse.move(over.x + 100, over.y)
  await page.keyboard.press('Meta+v')
  const duplicateDeck = join(REPO, 'pelota', 'documents', 'Copy deck 2.md')
  check(await until(() => readFileSync(duplicateDeck, 'utf8') === readFileSync(join(REPO, 'pelota', 'documents', 'Copy deck.md'), 'utf8')), 'a file duplicate has its own complete contents')
  await page.keyboard.press('Meta+z')
  releaseCopy.resolve()
  check(await until(() => !existsSync(duplicateDeck) && existsSync(join(REPO, 'pelota', 'documents', 'Copy deck.md'))), 'undo removes only the duplicate file even with its save in flight')
  await page.unroute('**/api/patch')
  const fileRect = await page.locator('.file-card', { hasText: 'Copy deck.md' }).boundingBox()
  await page.mouse.move(fileRect.x + 35, fileRect.y + 30)
  await page.keyboard.down('Alt')
  await page.mouse.down()
  await page.mouse.move(fileRect.x - 60, fileRect.y - 20, { steps: 6 })
  await page.mouse.up()
  await page.keyboard.up('Alt')
  check(await until(() => readFileSync(duplicateDeck).equals(readFileSync(join(REPO, 'pelota', 'documents', 'Copy deck.md')))), 'Option-drag creates a second file in the folder')
  await page.keyboard.press('Meta+z')
  check(await until(() => !existsSync(duplicateDeck)), 'undo removes the Option-drag file from disk')
  // Paste an image
  await page.mouse.move(siteBox.x + siteBox.width - 60, siteBox.y + siteBox.height - 60)
  await page.evaluate(async () => {
    const c = document.createElement('canvas')
    c.width = 400
    c.height = 200
    const g = c.getContext('2d')
    g.fillStyle = '#5b5bd6'
    g.fillRect(0, 0, 400, 200)
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'))
    const d = new DataTransfer()
    d.items.add(new File([blob], 'image.png', { type: 'image/png' }))
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true }))
  })
  check(await until(() => diskNodes().some((n) => n.type === 'file' && n.data.kind === 'image' && n.parentId === 'site')), 'a pasted image is saved into the box')
  const imgNode = diskNodes().find((n) => n.type === 'file' && n.data.kind === 'image')
  check(imgNode.width === 320 && imgNode.height === 160, 'at a sensible size, keeping its shape')
  check(await until(() => page.locator('.file-card.kind-image img').evaluate((i) => i.complete && i.naturalWidth === 400).catch(() => false)), 'and the image shows on the canvas')
  const withFiles = (await call('get_board', { board: 'site' })).text
  check(withFiles.includes('Headline: Faster checkout') && withFiles.includes('## Images') && withFiles.includes(`${REPO}/pelota/images/Pasted image`), 'agents get the text file inline and the image path, in the folder')
  // Any kind of file
  const pdf = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add(new File(['%PDF-1.4 brief'], 'Brief.pdf', { type: 'application/pdf' }))
    return d
  })
  await page.dispatchEvent('.board', 'drop', { dataTransfer: pdf, clientX: over.x - 60, clientY: over.y })
  check(await until(() => existsSync(join(REPO, 'pelota', 'files', 'Brief.pdf')) && page.locator('.file-card.kind-other', { hasText: 'Brief.pdf' }).count().then((c) => c === 1)), 'any file (a PDF) can go on a board, as a file in its folder')
  // Dropped where the pasted image may sit (cards can overlap), so send the double-click to the card itself.
  await page.locator('.file-card.kind-other', { hasText: 'Brief.pdf' }).dispatchEvent('dblclick')
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`open ${join(REPO, 'pelota', 'files', 'Brief.pdf')}`)), 'double-clicking it opens it in its own app')
  await page.locator('.file-card.kind-other', { hasText: 'Brief.pdf' }).locator('.card-more').evaluate((el) => el.click())
  await page.getByRole('menuitem', { name: 'Show in Finder' }).click()
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`select ${join(REPO, 'pelota', 'files', 'Brief.pdf')}`)), 'Show in Finder selects the individual file')
  {
    // A post-it is a file too: its own Markdown file in pelota/notes/
    const anyNote = page.locator('.idea:has(.card-more)').first()
    await page.keyboard.press('Escape')
    await anyNote.locator('.card-more').evaluate((el) => el.click())
    await page.getByRole('menuitem', { name: 'Show in Finder' }).evaluate((el) => el.click()) // the post-it may sit off screen here
    check(await until(() => /^select .*\/pelota\/notes\/[^/]+\.md$/m.test(readFileSync(LAUNCH_LOG, 'utf8'))), "and on a post-it, its Markdown file in pelota/notes/")
  }
  const seen = await agent.callTool({ name: 'read_file', arguments: { id: imgNode.id } })
  check(seen.content[0].type === 'image' && seen.content[0].mimeType === 'image/png', 'read_file shows an agent the image itself')
  // The last thing clicked stays on top; boxes are solid
  // Deselect by clicking empty canvas, wherever there is some
  const clickEmpty = async () => {
    const pt = await page.evaluate(() => {
      for (let y = 120; y < innerHeight - 120; y += 20)
        for (let x = 20; x < innerWidth - 20; x += 20) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
      return null
    })
    await page.mouse.click(pt.x, pt.y)
  }
  // Click wherever a partly covered card still shows
  const clickVisible = async (loc) => {
    const r = await loc.boundingBox()
    const pt = await loc.evaluate((el, r) => {
      for (let y = r.y + 6; y < r.y + r.height; y += 12)
        for (let x = r.x + 6; x < r.x + r.width; x += 12) if (el.contains(document.elementFromPoint(x, y))) return { x, y }
      return null
    }, r)
    if (!pt) throw new Error('card fully covered')
    await page.mouse.click(pt.x, pt.y)
  }
  const zOf = (sel) => page.locator(sel).first().evaluate((el) => Number(getComputedStyle(el.closest('.react-flow__node')).zIndex) || 0)
  const imgBox = await page.locator('.file-card.kind-image').boundingBox()
  await page.mouse.move(imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2)
  await page.mouse.down()
  // Keep the image on its board regardless of how wide the neighbouring boards grew.
  const siteBounds = await box('Website relaunch').boundingBox()
  const appBounds = await box('Mobile app').boundingBox()
  await page.mouse.move(Math.min(imgBox.x + imgBox.width / 2 + 140, siteBounds.x + siteBounds.width - 40, appBounds.x - 80), imgBox.y + imgBox.height / 2 - 60, { steps: 6 })
  await page.mouse.up()
  await clickVisible(page.locator('.file-card', { hasText: 'Copy deck.md' }))
  await clickEmpty()
  check((await zOf('.file-card:has-text("Copy deck.md")')) > (await zOf('.file-card.kind-image')), 'the last card clicked stays on top, even after deselecting')
  await clickVisible(page.locator('.file-card.kind-image'))
  await clickEmpty()
  check((await zOf('.file-card.kind-image')) > (await zOf('.file-card:has-text("Copy deck.md")')), 'and clicking the other brings it back up')
  // Pressing a card in a box lifts the whole box above the other one
  const zBox = (title) => box(title).evaluate((el) => Number(getComputedStyle(el.closest('.react-flow__node')).zIndex) || 0)
  await clickVisible(page.locator('.idea', { hasText: 'Push notifications' }))
  await clickVisible(page.locator('.file-card', { hasText: 'Copy deck.md' }))
  await clickEmpty()
  const appIdea = await zOf('.idea:has-text("Push notifications")')
  check((await zBox('Website relaunch')) > appIdea, "clicking a card brings its whole box to the front, above the other box's cards")
  check(await zOf('.idea:has-text("Keep the old URLs")') > (await zBox('Website relaunch')), "and the box's cards stay above it")
  // A new card lifts its box; toolbar cards go into the selected box
  await clickVisible(box('Mobile app').locator('header'))
  check((await zBox('Mobile app')) > (await zBox('Website relaunch')), 'pressing a box lifts it')
  const sb2 = await box('Website relaunch').boundingBox()
  await page.mouse.move(sb2.x + sb2.width - 120, sb2.y + 70)
  await page.keyboard.press('n')
  await page.waitForSelector('.idea textarea:focus')
  await page.keyboard.type('Check the new pricing page')
  await page.keyboard.press('Enter')
  await clickEmpty()
  check((await zBox('Website relaunch')) > (await zBox('Mobile app')), 'adding a card to a box brings that box to the front')
  await clickVisible(box('Mobile app').locator('header'))
  await page.keyboard.press('s')
  check(await until(() => page.locator('.source.is-mcp input:focus').count().then((n) => n === 1)), 'S still opens the MCP server form')
  await page.keyboard.press('Escape')
  await clickEmpty()
  // MCP: add GitHub to a box; agents opened on it start with GitHub connected
  await clickVisible(box('Mobile app').locator('header'))
  await box('Mobile app').locator('.folder-badge').click()
  await page.getByRole('menuitem', { name: 'Add MCP server…' }).click()
  await page.waitForSelector('.source input:focus')
  await page.locator('.source input[placeholder="Name"]').fill('GitHub')
  await page.locator('.source input[placeholder="https://…/mcp"]').fill('https://api.githubcopilot.com/mcp/')
  // A pasted secret is never written: not while it's typed, and not to the Trash afterwards
  await page.locator('.source input[placeholder^="$TOKEN_NAME"]').fill('sk-live-RAWSECRET')
  await page.locator('.source .source-hint').waitFor()
  await page.waitForTimeout(2500)
  const onDisk = () => spawnSync('grep', ['-rl', 'sk-live-RAWSECRET', HOME], { encoding: 'utf8' }).stdout.trim()
  check(onDisk() === '' && diskNodes().some((n) => n.type === 'source' && n.data.kind === 'mcp' && n.data.name === 'GitHub' && !n.data.token), "a raw secret typed as an MCP card's token is never written to disk; the card says to use its name")
  await page.locator('.source input[placeholder^="$TOKEN_NAME"]').fill('$GITHUB_TOKEN')
  await page.locator('.source button[type="submit"]').click()
  check(
    await until(() => diskNodes().some((n) => n.type === 'source' && n.data.kind === 'mcp' && n.data.name === 'GitHub' && n.data.token === '$GITHUB_TOKEN' && n.parentId === 'app')),
    "board options adds an MCP server to its own board",
  )
  check(
    await until(() =>
      page.locator('.source', { hasText: 'GitHub' }).evaluate((c) => {
        const h = c.querySelector('header'), d = c.querySelector('.source-detail')
        return h?.querySelector('.file-icon')?.textContent.trim() === '🔌' && h.querySelector('.file-name')?.textContent === 'GitHub' && d?.textContent === 'api.githubcopilot.com/mcp$GITHUB_TOKEN' && d.offsetTop - h.offsetTop - h.offsetHeight === 6
      }).catch(() => false),
    ),
    'an MCP card is laid out like a file card: its emoji (🔌) and name, then its address and token below',
  )
  const ghCard = page.locator('.source', { hasText: 'GitHub' })
  await ghCard.hover()
  check(
    await until(() => ghCard.locator('.tip').evaluate((t) => getComputedStyle(t).opacity === '1' && t.textContent.startsWith('https://api.githubcopilot.com/mcp') && t.getBoundingClientRect().top > t.parentElement.getBoundingClientRect().bottom).catch(() => false)) &&
      (await ghCard.getAttribute('title')) === null,
    "hovering a source card shows its address in Pelota's own tooltip, below the card",
  )
  await page.mouse.move(5, 500)
  check((await call('get_board', { board: 'app' })).text.includes('## MCP servers for this project'), 'agents see the MCP servers in the box')
  await launchAgent('Claude Code', 'Mobile app')
  check(
    await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`claude --mcp-config '{"mcpServers":{"github":{"type":"http","url":"https://api.githubcopilot.com/mcp/","headers":{"Authorization":"Bearer \${GITHUB_TOKEN}"}}}}'`)),
    "Claude Code opens with the box's GitHub connected, token read from the environment",
  )
  await launchAgent('Codex', 'Mobile app')
  check(
    await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`keep the board'\\''s post-its current."' -c 'mcp_servers.github.url="https://api.githubcopilot.com/mcp/"' -c 'mcp_servers.github.bearer_token_env_var="GITHUB_TOKEN"'`)),
    'and so does Codex',
  )
  await launchAgent('OpenCode', 'Mobile app')
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').split('\n').some(line =>
    line.includes('pelota-opencode.mjs') && line.includes('"github":{"type":"remote","url":"https://api.githubcopilot.com/mcp/"') &&
    line.includes('"Authorization":"Bearer {env:GITHUB_TOKEN}"'))), 'OpenCode receives the session plugin and board MCP servers with token references')
  check(readFileSync(LAUNCH_LOG, 'utf8').includes(`[ -z "\${GITHUB_TOKEN:-}" ]`), 'with a warning if the token is missing')
  check(await box('Website relaunch').evaluate((el) => !/rgba\(.*, 0(\.\d+)?\)$/.test(getComputedStyle(el).backgroundColor)), 'boxes are opaque')
  // A box can't be made smaller than its content
  await box('Website relaunch').locator('header').click({ position: { x: 300, y: 20 } })
  const handle = page.locator('.react-flow__node-primer.selected .react-flow__resize-control.bottom.right, .react-flow__node-primer.selected .react-flow__resize-control.handle.bottom.right').first()
  const hb = await handle.boundingBox()
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2)
  await page.mouse.down()
  await page.mouse.move(hb.x - 500, hb.y - 400, { steps: 8 })
  await page.mouse.up()
  await new Promise((r) => setTimeout(r, 600))
  const siteNow = diskBox('site')
  const kids = diskNodes().filter((n) => n.parentId === 'site')
  const sizeOf = (n) => (n.type === 'idea' ? { w: 160, h: 160 } : n.type === 'source' ? { w: 200, h: 58 } : { w: n.width ?? 200, h: n.height ?? 132 })
  check(kids.every((n) => n.position.x + sizeOf(n).w <= siteNow.width && n.position.y + sizeOf(n).h <= siteNow.height), "resizing a box stops at its content: it's never smaller than what's inside")
  // A new text file from the toolbar
  await card(agentsFile('site').id).click()
  const toolOrder = await page.locator('.toolbar button').evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label')))
  check(toolOrder.join(',') === 'Board,Post-it,Pencil,Text file,Add files,Heading', 'the toolbar holds the six creation tools')
  check(await page.locator('.toolbar button[aria-label="Add files"] .octicon-paperclip').count() === 1, 'Add files uses a paperclip')
  await page.locator('.toolbar button[aria-label="Board"]').hover()
  check(await until(() => page.locator('.toolbar button[aria-label="Board"] .tip').evaluate((t) => getComputedStyle(t).opacity === '1' && t.textContent === 'BoardB' && getComputedStyle(t).backgroundColor === 'rgb(0, 0, 0)')), 'toolbar buttons are icons only, with a tooltip naming them and their key on hover')
  check((await page.locator('.toolbar button').evaluateAll((bs) => bs.every((b) => b.getBoundingClientRect().width <= 44))), 'no labels in the toolbar: every button is a square icon')
  await page.locator('.toolbar button[aria-label="Text file"]').click()
  await page.waitForSelector('.file-title')
  // The name field is as wide as the name: a long one isn't cut off
  await page.locator('.file-title').fill('Research notes from the customer interviews in December.md')
  check(await page.locator('.file-title').evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "a long file name shows whole in the viewer's title")
  await page.locator('.file-title').fill('Research.md')
  await page.locator('.doc-editor').click()
  await page.keyboard.type('Competitors: Shopify checkout is 3 steps.')
  await page.keyboard.press('Escape')
  check(
    await until(() => diskNodes().some((n) => n.type === 'file' && n.data.name === 'Research.md' && n.parentId === 'site' && n.data.preview?.includes('3 steps'))),
    'Text makes a new file in the selected box, named and saved as you type',
  )
  // The pencil
  await page.locator('.toolbar button[aria-label="Pencil"]').click()
  const bb = await box('Website relaunch').boundingBox()
  const penY = Math.min(bb.y + bb.height, 870) - 30 // the board may run past the window
  await page.mouse.move(bb.x + 40, penY)
  await page.mouse.down()
  for (let i = 1; i <= 12; i++) await page.mouse.move(bb.x + 40 + i * 10, penY - Math.sin(i / 2) * 14)
  const inkPaths = page.locator('.pencil-ink path')
  await page.keyboard.press('Meta+z')
  await page.mouse.move(bb.x + 165, penY)
  await page.mouse.up()
  check(await inkPaths.count() === 0, 'undo while the pen is down cancels the live stroke through pointerup')
  await page.keyboard.press('Meta+Shift+z')
  check(await inkPaths.count() === 1, 'redo restores the live stroke')
  await page.keyboard.down('Shift')
  await page.mouse.down()
  await page.mouse.move(bb.x + 180, penY - 10)
  await page.mouse.move(bb.x + 230, penY - 3)
  await page.keyboard.up('Shift')
  await page.mouse.up()
  const line = (await inkPaths.last().getAttribute('d')).split(' ')
  check(line.length === 6 && line[2] === line[5], 'Shift draws a straight horizontal line even when released just before the mouse')
  await page.keyboard.press('Meta+z')
  check(await inkPaths.count() === 1, 'undo removes just the last completed pencil stroke')
  await page.keyboard.press('Meta+Shift+z')
  check(await inkPaths.count() === 2, 'redo restores the second stroke')
  await page.keyboard.press('Meta+z')
  await page.keyboard.press('Escape')
  const sketchSaved = await until(() => diskNodes().some((n) => n.type === 'drawing' && n.parentId === 'site' && n.data.paths.length === 1))
  if (!sketchSaved) console.log('DEBUG sketch', JSON.stringify(diskNodes().filter((n) => n.type === 'drawing').map((n) => [n.parentId, n.data.paths.length])), await inkPaths.count(), await page.locator('.toast').allTextContents())
  check(sketchSaved, 'a pencil sketch is saved into the box it was drawn on')
  const sketch = (await call('get_board', { board: 'site' })).text.match(/## Sketches[\s\S]*?- (\S+\.svg)/)?.[1]
  check(!!sketch && readFileSync(sketch, 'utf8').includes('<path d="M'), 'agents get the sketch as an SVG file')
  await page.keyboard.press('Meta+z')
  check(await until(() => !diskNodes().some((n) => n.type === 'drawing' && n.parentId === 'site')), 'undo after leaving the pencil removes the sketch as one step')
  await page.keyboard.press('Meta+Shift+z')
  check(await until(() => diskNodes().some((n) => n.type === 'drawing' && n.parentId === 'site' && n.data.paths.length === 1)), 'redo restores the saved sketch')
  {
    // Sketches sit behind the cards, even pressed; ] and [ bring the selection to the front or back
    const layers = () => page.evaluate(() => Object.fromEntries(window.primerStore.getState().nodes.filter((n) => n.parentId === 'site').map((n) => [n.id, { z: n.zIndex ?? 0, sketch: n.type === 'drawing', card: n.type === 'idea' }])))
    const drawingId = await page.evaluate(() => window.primerStore.getState().nodes.find((n) => n.parentId === 'site' && n.type === 'drawing').id)
    await page.evaluate((id) => window.primerStore.getState().bringToFront(id), drawingId) // as pressing it does
    await page.evaluate((ids) => window.primerStore.setState((s) => ({ nodes: s.nodes.map((n) => ({ ...n, selected: ids.includes(n.id) })) })), [drawingId, imgNode.id, diskNodes().find((n) => n.data.text?.startsWith('Keep the old URLs')).id])
    check(await until(async () => {
      const r = await agent.callTool({ name: 'get_selection', arguments: { board: 'site' } })
      const text = r.content.map((c) => c.text).join(' ')
      return text.includes('Keep the old URLs') && text.includes('<path d="M') && r.content.some((c) => c.type === 'image' && c.mimeType === 'image/png')
    }), 'a selected post-it, sketch and screenshot reach an agent together')
    let L = await layers()
    const cardsZ = () => Object.values(L).filter((x) => !x.sketch).map((x) => x.z)
    check(L[drawingId].z < Math.min(...cardsZ()), 'a pencil sketch stays behind the cards on its board, even when pressed')
    const cardId = Object.entries(L).find(([, x]) => x.card)[0]
    await page.evaluate((id) => window.primerStore.setState((s) => ({ nodes: s.nodes.map((n) => ({ ...n, selected: n.id === id })) })), cardId)
    await page.keyboard.press(']')
    L = await layers()
    check(L[cardId].z === Math.max(...cardsZ()), '] brings the selected card to the front')
    await page.keyboard.press('[')
    L = await layers()
    check(L[cardId].z === Math.min(...cardsZ()) && L[cardId].z > L[drawingId].z, '[ sends it to the back of the cards, still above the sketch')
    await page.evaluate(() => window.primerStore.setState((s) => ({ nodes: s.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)) })))
  }
  // AGENTS.md stays
  await card(agentsFile('site').id).click()
  await page.keyboard.press('Backspace')
  await new Promise((r) => setTimeout(r, 600))
  check(!!agentsFile('site'), "a box's AGENTS.md can't be deleted")
  // Deleting a card cleans up its file (to the trash, so Undo brings it back)
  const img = diskNodes().find((n) => n.type === 'file' && n.parentId === 'site' && n.data.kind === 'image')
  if (!img) console.log('Image missing', imgBox, siteBounds, appBounds, diskNodes().filter(n => n.data.kind === 'image'), siteNow)
  await clickVisible(card(img.id))
  await page.keyboard.press('Backspace')
  check(await until(() => !existsSync(join(REPO, 'pelota', 'images', img.data.name)) && existsSync(join(TRASH, img.data.name))), 'deleting a card moves its file to the Trash')
  await page.locator('.toast button', { hasText: 'Undo' }).click()
  check(await until(() => existsSync(join(REPO, 'pelota', 'images', img.data.name)) && !existsSync(join(TRASH, img.data.name))), 'Undo brings the file back')
  // Every card belongs to a board: dragged out, it goes back
  const deck = page.locator('.file-card', { hasText: 'Copy deck.md' })
  const deckId = await deck.evaluate((el) => el.closest('.react-flow__node').dataset.id)
  const deckAt = diskNodes().find((n) => n.id === deckId).position
  const db0 = await deck.boundingBox()
  await page.mouse.move(db0.x + 20, db0.y + 10)
  await page.mouse.down()
  const emptyPt = await page.evaluate(() => {
    for (let y = innerHeight - 140; y > 120; y -= 20)
      for (let x = 20; x < innerWidth - 20; x += 20) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
    return null
  })
  await page.mouse.move(emptyPt.x, emptyPt.y, { steps: 10 })
  await page.mouse.up()
  await new Promise((r) => setTimeout(r, 700))
  const deckNow = diskNodes().find((n) => n.id === deckId)
  check(deckNow.parentId === 'site' && deckNow.position.x === deckAt.x && deckNow.position.y === deckAt.y, 'a card dragged off its board goes back (no loose cards)')
  // A dialog covers the canvas, whatever's been brought to the front
  await card(agentsFile('site').id).dblclick()
  await page.waitForSelector('.modal')
  const mb = await page.locator('.modal').boundingBox()
  check(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('.modal'), { x: mb.x + mb.width / 2, y: mb.y + mb.height - 40 }), 'open files sit above every card')
  await page.keyboard.press('Escape')

  // 17. Conversations are saved into the box when they end
  const transcript = join(HOME, 'session.jsonl')
  writeFileSync(
    transcript,
    [
      { type: 'user', message: { role: 'user', content: 'Add Sign in with Apple to the login screen' } },
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: 'Added it to app/login.tsx.' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'app/login.tsx' } }] } },
    ].map((l) => JSON.stringify(l)).join('\n'),
  )
  rmSync(join(PICKED, 'pelota', '.gitignore'), { force: true }) // deleted since the folder was made
  const ended = spawnSync('node', ['server/session-end.ts'], { env, input: JSON.stringify({ transcript_path: transcript, cwd: PICKED, session_id: 'sess-1' }) })
  check(ended.status === 0, 'the session-end hook runs')
  check(await until(() => existsSync(join(PICKED, 'pelota', '.gitignore')) && readFileSync(join(PICKED, 'pelota', '.gitignore'), 'utf8').split('\n').includes('conversations/')), "saving a conversation puts conversations/ back in the board's .gitignore when it's missing")
  check(await until(() => page.locator('.file-card.kind-conversation', { hasText: 'Claude Code' }).count().then((c) => c === 1)), "a finished Claude Code conversation appears in its folder's box")
  const talk = diskNodes().find((n) => n.data.kind === 'conversation')
  const talkText = readFileSync(join(PICKED, 'pelota', 'conversations', talk.data.name), 'utf8')
  check(talk.parentId === 'app' && talkText.includes('**You:** Add Sign in with Apple') && talkText.includes('Edit: app/login.tsx') && !talkText.includes('private'), 'as readable text: what was said and what was done, no hidden thinking')
  {
    const openTalk = () => page.evaluate(id => window.primerStore.getState().setOpenFile(id), talk.id)
    const docView = () => page.evaluate(() => localStorage.getItem('pelota.markdownView'))
    const originalView = await docView()
    await openTalk()
    await page.locator('.doc-preview strong').first().waitFor()
    check(await page.locator('.doc-preview strong', { hasText: 'You:' }).count() > 0 &&
      !await page.locator('.doc-preview').evaluate(el => el.isContentEditable), 'conversations default to read-only Preview with formatted speakers')
    if (process.env.PELOTA_TALK_SHOTS) {
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        await page.locator('.modal.doc').screenshot({ path: process.env.PELOTA_TALK_SHOTS + '-' + colorScheme + '.png' })
      }
      await page.emulateMedia({ colorScheme: null })
    }
    await page.getByRole('button', { name: 'Source', exact: true }).click()
    const source = page.locator('.doc-editor')
    check(await source.inputValue() === talkText && !await source.isEditable(), 'conversation Source shows the exact read-only transcript')
    await page.keyboard.press('Escape')
    await source.waitFor({ state: 'detached' })
    await openTalk()
    check(await until(async () => await source.isVisible() && await source.inputValue() === talkText) &&
      await docView() === originalView, 'conversation view is remembered separately from document view')
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.locator('.doc-preview').waitFor()
    await page.keyboard.press('Escape')
    await source.waitFor({ state: 'detached' })
    check(await docView() === originalView && readFileSync(join(PICKED, 'pelota', 'conversations', talk.data.name), 'utf8') === talkText,
      'switching conversation views leaves the transcript and document preference intact')
  }
  spawnSync('node', ['server/session-end.ts'], { env, input: JSON.stringify({ transcript_path: transcript, cwd: PICKED, session_id: 'sess-1' }) })
  check(diskNodes().filter((n) => n.data.kind === 'conversation').length === 1, 'a resumed session updates its file instead of adding another')
  check((await call('get_board', { board: 'app' })).text.includes('## Past conversations'), 'agents see past conversations listed in the box')
  // Stop hook: changed files without updating the board → sent back once to update it
  const stopRun = (session, uses, extra = {}) => {
    const file = join(HOME, `stop-${session}.jsonl`)
    writeFileSync(file, uses.map((u, i) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `${session}-${i}`, ...u }] } })).join('\n'))
    const out = spawnSync('node', ['server/stop.ts'], { env, input: JSON.stringify({ transcript_path: file, cwd: PICKED, session_id: session, ...extra }), encoding: 'utf8' }).stdout
    return out ? JSON.parse(out) : null
  }
  const editLogin = { name: 'Edit', input: { file_path: join(PICKED, 'app', 'login.tsx') } }
  const stopAsked = stopRun('s1', [editLogin])
  check(stopAsked?.decision === 'block' && stopAsked.reason.includes('login.tsx') && stopAsked.reason.includes('(id app)') && !stopAsked.reason.includes('[id '), 'the Stop hook sends Claude back to update the board after changing files, naming the board, briefly')
  check(stopRun('s1', [editLogin]) === null && stopRun('s2', [editLogin], { stop_hook_active: true }) === null, 'it asks once about the same changes, and never twice in a row')
  check(stopRun('s3', [editLogin, { name: 'mcp__plugin_pelota_pelota__update_note', input: {} }]) === null, "it stays quiet when the board was updated after the changes")
  check(stopRun('s4', [{ name: 'Bash', input: { command: 'ls -la 2>/dev/null && git status' } }, { name: 'Read', input: { file_path: 'x' } }, { name: 'Write', input: { file_path: join(PICKED, 'pelota', 'notes', 'x.md') } }]) === null, 'and when nothing changed but the board itself (reads, read-only commands)')
  check(stopRun('s5', [{ name: 'Bash', input: { command: "sed -i '' 's/a/b/' app.ts" } }])?.reason.includes('ran commands that change files'), 'shell commands that change files count too')
  // Codex, after Pelota opened it
  check(readFileSync(LAUNCH_LOG, 'utf8').includes('pelota-codex-import.mjs'), "Pelota's Codex launch saves the conversation when Codex exits")
  const codexRun = join(HOME, 'codex-run')
  const sessions = join(FAKE_HOME, '.codex', 'sessions', '2026', '12', '08')
  mkdirSync(codexRun, { recursive: true })
  mkdirSync(sessions, { recursive: true })
  writeFileSync(
    join(sessions, 'rollout-1.jsonl'),
    [
      { type: 'session_meta', payload: { cwd: realpathSync(codexRun) } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the Android build' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed the Gradle version.' }] } },
    ].map((l) => JSON.stringify(l)).join('\n'),
  )
  spawnSync('node', [join(process.cwd(), 'server/codex-import.ts'), 'app', String(Date.now() - 60_000)], { env: { ...env, HOME: FAKE_HOME }, cwd: codexRun })
  check(await until(() => page.locator('.file-card.kind-conversation', { hasText: 'Codex' }).count().then((c) => c === 1)), 'a Codex conversation is saved into the box too')
  // A Codex session in a board's folder is saved as it goes, even if its Terminal window is closed
  // (so the importer above never runs): the server watches Codex's session files.
  const live = join(sessions, 'rollout-2.jsonl')
  const liveLines = [
    { type: 'session_meta', payload: { cwd: realpathSync(diskBox('app').data.folder) } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Add a smiley face' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Added a smiley post-it.' }] } },
  ]
  writeFileSync(live, liveLines.map((l) => JSON.stringify(l)).join('\n'))
  const convFiles = () => readdirSync(join(diskBox('app').data.folder, 'pelota', 'conversations')).filter((f) => f.startsWith('Codex'))
  const convText = () => convFiles().map((f) => readFileSync(join(diskBox('app').data.folder, 'pelota', 'conversations', f), 'utf8')).join('\n')
  check(await until(() => convText().includes('Add a smiley face'), 8000), 'a Codex session in the board\'s folder is saved without the importer (Terminal closed)')
  writeFileSync(live, [...liveLines, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Make it bigger' }] } }].map((l) => JSON.stringify(l)).join('\n'))
  const codexBefore = convFiles().length
  check(await until(() => convText().includes('Make it bigger'), 8000) && convFiles().length === codexBefore, 'and updated as the session goes on, in the same file')
  {
    const { Pelota } = await import('../plugin/server/pelota-opencode.mjs')
    const directory = diskBox('app').data.folder
    const dir = join(directory, 'pelota', 'conversations')
    const files = () => readdirSync(dir).filter(f => f.startsWith('OpenCode '))
    const session = { directory, time: { created: Date.now() } }
    const messages = [
      { info: { role: 'user' }, parts: [{ type: 'text', text: 'Use pelota_get_board for the current folder. Wait.' }] },
      { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'Automatic introduction' }] },
    ]
    const previous = process.env.PELOTA_BOX
    process.env.PELOTA_BOX = 'app'
    const plugin = await Pelota({ client: { session: { get: () => ({ data: session }), messages: () => ({ data: messages }) } } })
    if (previous === undefined) delete process.env.PELOTA_BOX
    else process.env.PELOTA_BOX = previous
    const idle = () => plugin.event({ event: { type: 'session.idle', properties: { sessionID: 'ses_pelota' } } })
    await idle()
    check(!files().length, 'opening OpenCode alone creates no conversation card')
    messages.push({ info: { role: 'user', summary: {} }, parts: [{ type: 'text', text: 'Which branch?' }] })
    session.parentID = 'parent'
    await idle()
    delete session.parentID
    session.directory = HOME
    await idle()
    check(!files().length, 'OpenCode excludes subagents and sessions in other folders')
    session.directory = directory
    await idle()
    const file = files()[0]
    messages.push({ info: { role: 'assistant' }, parts: [
      { type: 'reasoning', text: 'Hidden' }, { type: 'tool', text: 'Hidden' }, { type: 'text', synthetic: true, text: 'Hidden' },
      { type: 'text', text: 'Main branch.' },
    ] })
    await idle()
    const text = file && readFileSync(join(dir, file), 'utf8')
    check(files().length === 1 && text?.includes('**You:** Which branch?') && text.includes('**OpenCode:** Main branch.') &&
      !/Hidden|Automatic|pelota_get_board/.test(text), 'OpenCode updates one conversation with only the visible exchange')
  }
  // The layout is committed with a shared board: it keeps a session's id, never its path (a home folder, a user name)
  const appLayout = join(diskBox('app').data.folder, 'pelota', '.board.json')
  const sessionsIn = () => Object.values(JSON.parse(readFileSync(appLayout, 'utf8')).cards).map((c) => c.session).filter(Boolean)
  check(sessionsIn().includes('rollout-2') && sessionsIn().every((x) => !x.includes('/')) && !readFileSync(appLayout, 'utf8').includes(FAKE_HOME), "a conversation's layout entry keeps its session's id, not its path")
  // One saved by an older Pelota, with the path: the session still updates the same file, and the path goes
  writeFileSync(appLayout, readFileSync(appLayout, 'utf8').replace('"session": "rollout-2"', `"session": ${JSON.stringify(live)}`))
  check(readFileSync(appLayout, 'utf8').includes(live), '(test setup: an old layout entry with the path)')
  writeFileSync(live, [...liveLines, { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'And rounder' }] } }].map((l) => JSON.stringify(l)).join('\n'))
  check(await until(() => convText().includes('And rounder'), 8000) && convFiles().length === codexBefore && (await until(() => sessionsIn().includes('rollout-2') && !readFileSync(appLayout, 'utf8').includes(FAKE_HOME), 8000)), 'an older entry with the path still matches its session, and the path is taken out')
  // A session written while Pelota wasn't watching (restarting, or not running) is caught up when it starts,
  // and a start that finds it already saved leaves the file alone
  const CATCH_HOME = join(HOME, 'catch-home')
  const today = new Date()
  const todayDir = join(CATCH_HOME, '.codex', 'sessions', String(today.getFullYear()), String(today.getMonth() + 1).padStart(2, '0'), String(today.getDate()).padStart(2, '0'))
  mkdirSync(todayDir, { recursive: true })
  writeFileSync(join(todayDir, 'rollout-3.jsonl'), [
    { type: 'session_meta', payload: { cwd: realpathSync(diskBox('app').data.folder) } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Written while Pelota was restarting' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Saved anyway.' }] } },
  ].map((l) => JSON.stringify(l)).join('\n'))
  const startWatching = () => spawnSync('node', ['--input-type=module', '-e', "const { ensureWatching } = await import('./server/watch.ts'); ensureWatching(); setTimeout(() => process.exit(0), 2500)"], { env: { ...env, HOME: CATCH_HOME }, encoding: 'utf8' })
  startWatching()
  const caught = convFiles().find((f) => readFileSync(join(diskBox('app').data.folder, 'pelota', 'conversations', f), 'utf8').includes('Written while Pelota was restarting'))
  check(!!caught, 'a Codex session written while Pelota was restarting is saved when it starts watching')
  const caughtAt = caught && statSync(join(diskBox('app').data.folder, 'pelota', 'conversations', caught)).mtimeMs
  startWatching()
  check(caught && statSync(join(diskBox('app').data.folder, 'pelota', 'conversations', caught)).mtimeMs === caughtAt, 'and the next start leaves an already-saved conversation alone')

  // 18. Zoom to 100%
  await page.locator('.zoom button[aria-label="Zoom out"]').click()
  await page.locator('.zoom button[aria-label="Zoom out"]').click()
  check(await until(() => page.locator('.zoom-pct .zoom-value').textContent().then((t) => t !== '100%')), 'zoom out changes the percentage')
  check(await page.evaluate(() => {
    const width = getComputedStyle(document.querySelector('.react-flow')).getPropertyValue('--selection-width')
    return Math.abs(parseFloat(width) * window.primerView.getViewport().zoom - 1.5) < 0.001
  }), 'selection outlines stay 1.5 screen pixels wide when zoomed out')
  await page.locator('.zoom-pct').click()
  check(await until(() => page.locator('.zoom-pct .zoom-value').textContent().then((t) => t === '100%')), 'clicking the percentage zooms to 100%')
  check(await page.locator('.zoom button[aria-label="Zoom in"]').isDisabled(), 'zoom in is disabled at 100%')
  await page.locator('.react-flow__pane').click({ position: { x: 1400, y: 700 } })
  await page.keyboard.press('Meta+Equal')
  await page.mouse.move(700, 450)
  await page.keyboard.down('Control') // a trackpad pinch arrives as Ctrl+wheel
  await page.mouse.wheel(0, -600)
  await page.keyboard.up('Control')
  await page.waitForTimeout(300)
  check((await page.locator('.zoom-pct .zoom-value').textContent()) === '100%', 'nothing zooms past 100% (⌘+ or the trackpad)')
  await page.locator('.zoom button[aria-label="Zoom out"]').click()
  await page.keyboard.press('Shift+Digit0')
  check(await until(() => page.locator('.zoom-pct .zoom-value').textContent().then((t) => t === '100%')), 'Shift+0 zooms to 100%')

  // 19. Changes are pushed to the canvas the moment they're saved (no waiting for a poll)
  await page.evaluate(() => {
    window.primerEvents = 0
    new EventSource('/api/events').onmessage = () => window.primerEvents++
  })
  await until(() => page.evaluate(() => window.primerEvents > 0))
  const pushedAt = Date.now()
  await call('add_note', { board: 'Mobile app', text: 'Pushed straight to the canvas' })
  check(await until(() => page.evaluate(() => window.primerEvents > 1), 1000), 'the server pushes a new version as soon as an agent writes')
  check(await until(() => page.locator('.idea', { hasText: 'Pushed straight to the canvas' }).count().then((c) => c === 1), 3000), 'and the canvas shows it')
  console.log(`   (agent write → canvas in ${Date.now() - pushedAt} ms)`)

  // Agents rename boards. A ~/Pelota board's folder waits while something runs in it, then follows.
  {
    await call('create_board', { title: 'Rename me' })
    const renameBoxNode = () => disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title.startsWith('Rename me'))
    await call('add_note', { board: 'Rename me', text: 'Keeps its post-its' })
    const before = renameBoxNode().data.folder
    const busy = spawn('/bin/sleep', ['60'], { cwd: before, stdio: 'ignore' })
    await new Promise((r) => setTimeout(r, 300))
    const renamed = await call('rename_board', { board: 'Rename me', title: 'Rename me later' })
    check(!renamed.error && renamed.text.startsWith('Renamed "Rename me" to "Rename me later".') && renamed.text.includes('keeps its name while an agent works in it') && renameBoxNode().data.title === 'Rename me later' && renameBoxNode().data.folder === before && existsSync(before), `an agent can rename a board; its ~/Pelota folder keeps its name while something runs there (${renamed.text})`)
    busy.kill()
    check(await until(() => renameBoxNode().data.folder === join(WORKSPACES, 'Rename me later') && !existsSync(before), 30000), 'and follows the new name once nothing runs there')
    const again = await call('rename_board', { board: 'Rename me later', title: 'Rename me now' })
    check(again.text === 'Renamed "Rename me later" to "Rename me now".' && renameBoxNode().data.folder === join(WORKSPACES, 'Rename me now'), 'with nothing running there, the folder follows at once')
    check(!readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8').includes('rename_board'), 'Codex asks before renaming a board')
  }

  // 20. Drag a folder from Finder onto the canvas → a board for it, showing what's already there
  const LANDING = join(HOME, 'code', 'landing')
  const seed = join(HOME, 'landing-seed')
  mkdirSync(join(seed, 'pelota', 'notes'), { recursive: true })
  mkdirSync(join(seed, 'pelota', 'sketches'))
  writeFileSync(join(seed, 'README.md'), '# Landing\n')
  writeFileSync(join(seed, 'pelota/notes/hello.md'), 'Hello from the folder\n')
  writeFileSync(join(seed, 'pelota/sketches/page.svg'), '<svg data-pelota-sketch="1" width="96" height="80"><path d="M1 1 L40 40"/></svg>')
  writeFileSync(join(seed, 'pelota/.board.json'), JSON.stringify({ title: 'landing', cards: {
    'pelota/notes/hello.md': { id: 'landing-note', x: 300, y: 90 },
    'pelota/sketches/page.svg': { id: 'landing-sketch', x: 500, y: 90, w: 96, h: 80 },
  } }))
  // Materialize both layout files just as Pelota would on the first machine.
  const { assemble, persist, locsOf } = await import('../server/folders.ts')
  const index = { format: 2, version: 1, canvases: [{ id: 'seed', name: 'Seed', boxes: [{ id: 'original', folder: seed, x: 0, y: 0, w: 780, h: 420 }] }] }
  const cache = { boxes: {} }
  const { state } = assemble(index, cache)
  persist({ boards: state.boards, locs: locsOf(state) }, state, index, cache)
  const seedGit = (...args) => execFileSync('git', args, { cwd: seed })
  seedGit('init', '-q')
  seedGit('add', '-A')
  seedGit('-c', 'user.email=sarah@example.test', '-c', 'user.name=Sarah Lee', 'commit', '-qm', 'Share landing board')
  seedGit('clone', '-q', seed, LANDING)
  mkdirSync(join(LANDING, 'src'))
  execFileSync('git', ['config', 'user.email', 'me@example.test'], { cwd: LANDING })
  mkdirSync(join(HOME, 'elsewhere', 'landing'), { recursive: true }) // same name, other contents
  writeFileSync(join(HOME, 'elsewhere', 'landing', 'notes.txt'), 'not this one')
  const dropFolderAt = (name, entries, x, y) =>
    page.evaluate(
      ({ name, entries, x, y }) => {
        const entry = { isDirectory: true, name, createReader: () => { let done = false; return { readEntries: (ok) => { ok(done ? [] : entries.map((n) => ({ name: n }))); done = true } } } }
        const ev = new Event('drop', { bubbles: true, cancelable: true })
        Object.defineProperties(ev, {
          clientX: { value: x },
          clientY: { value: y },
          dataTransfer: { value: { items: [{ webkitGetAsEntry: () => entry }], files: [], types: ['Files'], getData: () => '' } },
        })
        document.elementFromPoint(x, y).dispatchEvent(ev)
      },
      { name, entries, x, y },
    )
  const spot = await page.evaluate(() => {
    for (let y = innerHeight - 160; y > 120; y -= 20)
      for (let x = 20; x < innerWidth - 20; x += 20) if (document.elementFromPoint(x, y)?.classList.contains('react-flow__pane')) return { x, y }
  })
  await dropFolderAt('landing', ['README.md', 'src', 'pelota', '.DS_Store'], spot.x, spot.y)
  check(await until(() => box('landing').count().then((c) => c === 1)), 'a folder dropped on the canvas becomes a board')
  const landing = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title === 'landing')
  check(landing?.data.folder === LANDING, 'the right folder is found by its name and contents (not the other "landing")')
  check(await until(() => page.locator('.idea', { hasText: 'Hello from the folder' }).count().then((c) => c === 1)), "and it shows the post-its already in the folder's pelota/")
  // A later save must not insert a second group under this clone's local board ID.
  await page.evaluate(async box => {
    const { api } = await import('/src/sync.ts')
    const { boardId, nodes } = window.primerStore.getState()
    const card = nodes.find(n => n.id === box)
    await api('/patch', { boardId, upserts: [{ ...card, position: { x: card.position.x + 1, y: card.position.y } }], removes: [] })
  }, landing.id)
  check(await until(() => page.locator('.react-flow__node[data-id="landing-note"] .idea-by').allTextContents().then(t => t[0] === 'Sarah Lee')) &&
    diskBox('landing-note')?.position.x === 300 && diskBox('landing-sketch')?.position.x === 500 &&
    !execFileSync('git', ['diff', '--name-only'], { cwd: LANDING }).length, 'dropping a clone preserves its note, sketch, layout and contributor without changing tracked files')
  await dropFolderAt('landing', ['README.md', 'src', 'pelota'], spot.x, spot.y)
  check(await until(() => page.locator('.toast', { hasText: 'already a board' }).count().then((c) => c === 1)), 'dropping it again says it is already a board')
  check(disk().boards.flatMap((b) => b.nodes).filter((n) => n.type === 'primer' && n.data.folder === LANDING).length === 1, 'and makes no second board')
  // Deleting a board takes every card with it, AGENTS.md too (which can't be deleted on its own)
  const landingCards = () => page.evaluate((id) => window.primerStore.getState().nodes.filter((n) => n.parentId === id).map((n) => n.type + (n.data.guide ? ':guide' : '')), landing.id)
  check((await landingCards()).includes('file:guide'), 'the dropped board has an AGENTS.md card')
  await box('landing').locator('.primer-title').click()
  await page.keyboard.press('Backspace')
  check(await until(() => landingCards().then((c) => c.length === 0)), 'deleting a board removes all its cards, AGENTS.md included')
  check(
    (await until(() => !disk().boards.flatMap((b) => b.nodes).some((n) => n.id === landing.id || n.parentId === landing.id) && !existsSync(join(LANDING, 'pelota')))) &&
      existsSync(join(LANDING, 'README.md')) && existsSync(join(TRASH, 'landing board', 'notes', 'hello.md')) &&
      (await page.locator('.toast', { hasText: 'its board files are in the Trash' }).count()) === 1,
    "and its pelota/ folder goes to the Trash, while the project's own files stay",
  )
  await page.keyboard.press('Meta+z')
  check(
    await until(() => existsSync(join(LANDING, 'pelota', 'notes', 'hello.md')) && disk().boards.flatMap((b) => b.nodes).some((n) => n.id === landing.id && n.data.folder === LANDING) && page.locator('.idea', { hasText: 'Hello from the folder' }).count().then((c) => c === 1)),
    '⌘Z brings the board back, with its files out of the Trash, in the same folder',
  )
  await box('landing').locator('.primer-title').click()
  await page.keyboard.press('Backspace')
  await until(() => !existsSync(join(LANDING, 'pelota')))

  // 21. Choosing a folder that already has a board shows that board's cards (the old folder keeps its own)
  const SHARED = join(HOME, 'code', 'shared')
  mkdirSync(join(SHARED, 'pelota', 'notes'), { recursive: true })
  writeFileSync(join(SHARED, 'pelota', 'notes', 'one.md'), 'Note from the shared folder\n')
  await call('create_board', { title: 'Scratch' })
  await call('add_note', { board: 'Scratch', text: 'Scratch note' })
  const scratch = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title === 'Scratch')
  const scratchFolder = scratch.data.folder
  const linked = await call('link_folder', { board: 'Scratch', folder: SHARED })
  check(linked.text.includes('shows the board already in'), 'picking a folder that has a board says it shows that board')
  const after = disk().boards.flatMap((b) => b.nodes)
  check(after.some((n) => n.parentId === scratch.id && n.type === 'idea' && n.data.text.includes('Note from the shared folder')) && !after.some((n) => n.parentId === scratch.id && n.data.text?.includes('Scratch note')), 'the board now shows the folder’s cards')
  check(readdirSync(join(scratchFolder, 'pelota', 'notes')).length === 1 && readdirSync(join(SHARED, 'pelota', 'notes')).length === 1, 'and neither folder lost or gained a file')

  // 22. A new board asks where its project lives; choosing a folder moves it there
  const emptySpot = () =>
    page.evaluate(() => {
      for (let y = 160; y < innerHeight - 200; y += 20)
        for (let x = 20; x < innerWidth - 480; x += 20) {
          const ok = [0, 440].every((dx) => [0, 280].every((dy) => document.elementFromPoint(x + dx, y + dy)?.classList.contains('react-flow__pane')))
          if (ok) return { x, y }
        }
    })
  await page.keyboard.press('Escape')
  const canvasBefore = await page.evaluate(() => window.primerStore.getState().boardId)
  await page.locator('.board-switch').click()
  await page.locator('.board-menu .board-new').click()
  await until(() => page.evaluate((b) => window.primerStore.getState().boardId !== b, canvasBefore))
  let at = await emptySpot()
  await page.mouse.dblclick(at.x + 30, at.y + 20)
  await page.keyboard.type('Fresh')
  await page.keyboard.press('Enter')
  check(await until(() => box('Fresh').locator('.board-where').isVisible()), 'a new board asks for its project folder')
  await until(() => !!disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title === 'Fresh'))
  const FRESH = join(HOME, 'code', 'fresh')
  mkdirSync(FRESH, { recursive: true })
  writeFileSync(join(HOME, 'pick.txt'), FRESH)
  await box('Fresh').locator('.board-where button', { hasText: 'Choose folder' }).click()
  check(await until(() => box('Fresh').locator('.folder-badge').getAttribute('aria-description').then((t) => t?.endsWith('/fresh'))), 'choosing the project folder puts the board there')
  const fresh = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title === 'Fresh')
  check(fresh?.data.folder === FRESH && !fresh.data.workspace && existsSync(join(FRESH, 'pelota')) && !existsSync(join(WORKSPACES, 'Fresh')), 'its files move into the project, and the empty ~/Pelota folder goes away')
  check((await box('Fresh').locator('.board-where').count()) === 0, 'and it stops asking')
  rmSync(join(HOME, 'pick.txt'))
  // An SVG dropped into the folder: a card its own shape, no frame, nothing cropped
  writeFileSync(join(FRESH, 'pelota', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200"><rect width="800" height="200" rx="40" fill="#5468ff"/></svg>')
  const logo = page.locator('.file-card.kind-image', { has: page.locator('img[alt="logo.svg"]') })
  check(await until(() => logo.count().then((c) => c === 1)), 'an SVG dropped into the folder shows as an image')
  const logoNode = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'file' && n.data.name === 'logo.svg')
  check(logoNode?.width === 320 && logoNode?.height === 80, `the card takes the SVG's own shape (${logoNode?.width}×${logoNode?.height})`)
  const look = await logo.evaluate((el) => { const cs = getComputedStyle(el); return { bg: cs.backgroundColor, shadow: cs.boxShadow, fit: getComputedStyle(el.querySelector('img')).objectFit } })
  check(look.bg === 'rgba(0, 0, 0, 0)' && look.shadow === 'none' && look.fit === 'contain', `images have no frame or background and aren't cropped (${JSON.stringify(look)})`)
  // Mark up a screenshot without running an agent or changing the source file.
  {
    const original = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 1200
      canvas.height = 600
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 1200, 600)
      return canvas.toDataURL().split(',')[1]
    })
    const images = join(FRESH, 'pelota', 'images')
    writeFileSync(join(images, 'checkout.png'), Buffer.from(original, 'base64'))
    await page.locator('.file-card.kind-image[data-tip="checkout.png"]').dispatchEvent('dblclick')
    const overlay = page.locator('.annotation svg')
    await overlay.waitFor()
    check(await page.locator('.annotation-tools button').count() === 2 && await overlay.getAttribute('data-tool') === 'pencil', 'opening an image goes straight to pencil and text tools')
    await page.keyboard.press('h')
    check(await overlay.getAttribute('data-tool') === 'text', 'H switches to text inside an image')
    await page.keyboard.press('p')
    const r = await overlay.boundingBox()
    const mark = async () => {
      await page.mouse.move(r.x + r.width / 4, r.y + r.height / 2)
      await page.mouse.down()
      await page.mouse.move(r.x + 3 * r.width / 4, r.y + r.height / 2, { steps: 8 })
      await page.mouse.up()
    }
    await page.keyboard.down('Shift')
    await mark()
    await page.keyboard.up('Shift')
    check(!(await overlay.locator('path').first().getAttribute('d')).includes('Q'), 'Shift draws one straight segment on an image')
    await page.keyboard.press('Meta+z')
    check(await overlay.locator('path').count() === 0 && await page.locator('.annotation-bar .primary').isDisabled(), 'undo removes the stroke without undoing board edits')
    await page.keyboard.press('Meta+Shift+z')
    check(await overlay.locator('g[data-mark]').count() === 1, 'redo restores an undone annotation')
    await page.keyboard.press('Meta+z')
    await mark()
    await page.keyboard.press('Meta+Shift+z')
    check(await overlay.locator('g[data-mark]').count() === 1, 'a new stroke clears annotation redo')
    const pencilMark = overlay.locator('g[data-mark]')
    const originalY = (await pencilMark.boundingBox()).y
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2)
    await page.mouse.down()
    await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2 + 35, { steps: 5 })
    await page.mouse.up()
    check(Math.abs((await pencilMark.boundingBox()).y - originalY - 35) < 2, 'a pencil stroke can be dragged')
    await page.keyboard.press('Backspace')
    check(await pencilMark.count() === 0, 'Backspace deletes the selected stroke')
    await page.keyboard.press('Meta+z')
    await page.keyboard.press('Meta+z')
    check(Math.abs((await pencilMark.boundingBox()).y - originalY) < 2, 'undo restores the stroke and its position')
    await page.getByRole('button', { name: 'Text', exact: true }).click()
    await overlay.click({ position: { x: r.width / 4, y: r.height / 4 } })
    const label = page.getByLabel('Annotation text')
    await label.fill('Align here')
    await label.press('Meta+Enter')
    check(await overlay.locator('text').textContent() === 'Align here', 'the text tool adds a label alongside the pencil mark')
    await page.keyboard.press('Meta+z')
    check(await overlay.locator('text').count() === 0 && await overlay.locator('g[data-mark]').count() === 1, 'undo removes just the last label')
    await overlay.click({ position: { x: r.width / 4, y: r.height / 4 } })
    await label.fill('Align')
    await label.press('Enter')
    await label.pressSequentially('here')
    check(await label.inputValue() === 'Align\nhere' && await label.evaluate((el) => getComputedStyle(el).outlineStyle === 'none'), 'Enter adds a line with no bounding box')
    await label.press('Meta+Enter')
    const firstLine = overlay.locator('tspan').first()
    const moveText = async () => {
      const bounds = await firstLine.boundingBox()
      await page.mouse.move(bounds.x + 6, bounds.y + 6)
      await page.mouse.down()
      await page.mouse.move(bounds.x + 6 + r.width / 4, bounds.y + 6, { steps: 6 })
      await page.mouse.up()
    }
    const oldX = (await firstLine.boundingBox()).x
    await moveText()
    check(Math.abs((await firstLine.boundingBox()).x - oldX - r.width / 4) < 2 && await overlay.locator('tspan').count() === 2, 'dragging a label moves both lines')
    await page.keyboard.press('Meta+z')
    check(Math.abs((await firstLine.boundingBox()).x - oldX) < 2, 'undo restores the previous label position')
    await moveText()
    await page.keyboard.press('Delete')
    check(await overlay.locator('text').count() === 0 && await pencilMark.count() === 1, 'Delete removes the selected text alone')
    await page.keyboard.press('Meta+z')
    await overlay.click({ position: { x: r.width / 4, y: r.height / 4 } })
    await label.fill('Another')
    await page.locator('.annotation-bar .primary').click()
    const copy = page.locator('.react-flow__node.selected img[alt="checkout annotated.png"]')
    await copy.waitFor()
    check(readFileSync(join(images, 'checkout.png')).toString('base64') === original &&
      existsSync(join(images, 'checkout annotated.png')), 'saving selects a separate annotated PNG and leaves the original unchanged')
    check(await copy.evaluate(async (img) => {
      await img.decode()
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(img, -600, -300)
      const [red, green, blue] = ctx.getImageData(0, 0, 1, 1).data
      return img.naturalWidth === 1200 && img.naturalHeight === 600 && red > 200 && green < 50 && blue > 100
    }), 'markup on a scaled preview lands at the same point on the full-size copy')
    check(await copy.evaluate(async (img) => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(img, -280, -100)
      return ctx.getImageData(0, 0, 300, 100).data.some((v, i) => i % 4 === 1 && v < 120)
    }), 'Save includes the text still being typed')
    check(await copy.evaluate((img) => {
      const ctx = document.createElement('canvas').getContext('2d')
      ctx.drawImage(img, -590, -120)
      const magenta = (y) => {
        const data = ctx.getImageData(0, y, 140, 28).data
        return data.some((v, i) => i % 4 === 0 && v > 200 && data[i + 1] < 50 && data[i + 2] > 100)
      }
      return magenta(10) && magenta(48)
    }), 'both lines export in magenta at their moved position')
    await copy.locator('..').dispatchEvent('dblclick')
    await page.locator('.annotation-bar .button', { hasText: 'Cancel' }).click()
    check(await page.locator('.modal.doc').count() === 0, 'Cancel closes annotation and the underlying viewer')

  }
  at = await emptySpot()
  await page.mouse.dblclick(at.x + 30, at.y + 20)
  await page.keyboard.type('Sandbox')
  await page.keyboard.press('Enter')
  await box('Sandbox').locator('.board-where button', { hasText: 'Keep in' }).click()
  check((await box('Sandbox').locator('.board-where').count()) === 0 && (await until(() => box('Sandbox').locator('.folder-badge').getAttribute('aria-description').then((t) => t?.endsWith('/Sandbox')))), 'Keep in ~/Pelota stops asking (the menu button describes the folder)')
  await page.reload()
  await page.waitForSelector('.react-flow__node')
  check((await box('Sandbox').locator('.board-where').count()) === 0, 'and stays quiet after a reload')
  const beforeName = await page.evaluate((b) => window.primerStore.getState().boards.find((x) => x.id === b).name, canvasBefore)
  await page.locator('.board-switch').click()
  await page.locator('.board-menu button', { hasText: beforeName }).first().click()
  await until(() => page.evaluate((b) => window.primerStore.getState().boardId === b, canvasBefore))
  // The canvas menu: the open canvas has a background (no check), and a quiet trash icon deletes another
  await page.locator('.board-switch').click()
  const current = page.locator('.board-row.is-current button[role="menuitemradio"]')
  check((await current.textContent()) === beforeName && (await current.evaluate((b) => getComputedStyle(b).backgroundColor !== 'rgba(0, 0, 0, 0)')) && (await page.locator('.board-menu svg.octicon-check').count()) === 0, 'the open canvas is marked with a background, not a check')
  check((await page.locator('.board-menu .board-new').evaluate((b) => b.textContent.trim() === 'New canvas' && b.getBoundingClientRect().width > b.parentElement.getBoundingClientRect().width * 0.8)) && (await page.locator('.board-menu', { hasText: 'Delete this canvas' }).count()) === 0, 'New canvas is a full-width row, and delete is no longer a menu item')
  const otherRow = page.locator('.board-row:not(.is-current)').last()
  const otherName = await otherRow.locator('button[role="menuitemradio"]').textContent()
  check((await otherRow.locator('.board-delete').evaluate((b) => getComputedStyle(b).opacity)) === '0', 'Delete is hidden until you point at the row')
  await otherRow.hover()
  check(await until(() => otherRow.locator('.board-delete').evaluate((b) => getComputedStyle(b).opacity === '1')), 'and shows when you do')
  page.once('dialog', (d) => d.accept())
  await otherRow.locator('.board-archive').click()
  check(await until(() => disk().boards.some(b => b.name === otherName && b.archived)) && existsSync(join(FRESH, 'pelota')), 'archive keeps the project on disk')
  await page.locator('.board-switch').click()
  await page.locator('.canvas-archived').click()
  await page.locator('.canvas-restore').filter({ hasText: otherName }).click()
  await page.waitForFunction(id => window.primerStore.getState().boardId !== id, canvasBefore)
  check(disk().boards.some(b => b.name === otherName && !b.archived), 'restore reopens the archived canvas')
  await page.locator('.board-switch').click()
  await page.locator('.board-row button[role="menuitemradio"]').filter({ hasText: beforeName }).first().click()
  await page.waitForFunction(id => window.primerStore.getState().boardId === id, canvasBefore)
  await page.locator('.board-switch').click()
  await otherRow.hover()
  await otherRow.locator('.board-delete').click()
  check(await until(() => !disk().boards.some((b) => b.name === otherName)) && (await page.evaluate((b) => window.primerStore.getState().boardId === b, canvasBefore)) && !existsSync(join(FRESH, 'pelota')) && existsSync(FRESH), "deleting another canvas keeps you where you are, and its boards' files go to the Trash (the projects stay)")

  // Start at login, on by default: the first run of `pelota` turns it on (a launch agent that runs
  // this Pelota through run.sh, so it finds Node, with no browser); --no-login turns it off for good.
  const LOGIN_HOME = mkdtempSync(join(tmpdir(), 'primer-login-'))
  const LOGIN_AGENTS = join(LOGIN_HOME, 'LaunchAgents')
  const PLIST = join(LOGIN_AGENTS, 'dev.pelota.server.plist')
  const loginEnv = { ...process.env, HOME: FAKE_HOME, PATH: `${BIN}:${process.env.PATH}`, PELOTA_HOME: LOGIN_HOME, PELOTA_WORKSPACES: join(LOGIN_HOME, 'ws'), PELOTA_LAUNCH_AGENTS: LOGIN_AGENTS, PELOTA_LAUNCH_LOG: join(LOGIN_HOME, 'launches.txt'), PELOTA_NO_OPEN: '1', PELOTA_PORT: '4598' }
  const serve = async () => {
    const p = spawn('node', ['bin/pelota.mjs'], { env: loginEnv, stdio: 'ignore' })
    await until(() => fetch('http://127.0.0.1:4598/api/version').then((r) => r.ok, () => false))
    return p
  }
  const loginItem = () => fetch('http://127.0.0.1:4598/api/login-item').then((r) => r.json())
  // Pelota was called Primer: its login item, which runs a copy that's gone, is replaced.
  mkdirSync(LOGIN_AGENTS, { recursive: true })
  writeFileSync(join(LOGIN_AGENTS, 'dev.primer.server.plist'), '<plist/>')
  let primer = await serve()
  const manifestResponse = await fetch('http://127.0.0.1:4598/manifest.webmanifest')
  const manifest = await manifestResponse.json()
  check(manifestResponse.headers.get('content-type') === 'application/manifest+json' && manifest.display === 'standalone' && manifest.start_url === '/', 'The installed app opens the local canvas in its own window')
  for (const size of [192, 512]) {
    const icon = manifest.icons.find((entry) => entry.sizes === `${size}x${size}`)
    const response = await fetch(new globalThis.URL(icon.src, manifestResponse.url))
    const png = Buffer.from(await response.arrayBuffer())
    check(response.headers.get('content-type') === 'image/png' && png.readUInt32BE(16) === size && png.readUInt32BE(20) === size, `The app serves its ${size}px icon`)
  }
  check(!existsSync(join(LOGIN_AGENTS, 'dev.primer.server.plist')) && readFileSync(join(LOGIN_HOME, 'launches.txt'), 'utf8').includes('/dev.primer.server'), "Primer's old login item is stopped and removed")
  check(
    existsSync(PLIST) && readFileSync(join(LOGIN_HOME, 'launches.txt'), 'utf8').includes('launchctl bootstrap gui/') &&
      ['plugin/server/run.sh', 'bin/pelota.mjs', '<key>PELOTA_NO_OPEN</key>', '<key>SuccessfulExit</key>', `<string>${LOGIN_HOME}</string>`].every((t) => readFileSync(PLIST, 'utf8').includes(t)),
    'the first run turns on starting at login: a launch agent that runs this Pelota (no browser, restarted if it crashes)',
  )
  const first = await loginItem()
  const second = await loginItem()
  check(first.on && first.auto && second.on && !second.auto, 'the canvas is told once that Pelota turned it on')
  primer.kill()
  const cli = (flag) => spawnSync('node', ['bin/pelota.mjs', flag], { env: loginEnv, encoding: 'utf8' })
  const off = cli('--no-login')
  check(off.status === 0 && !existsSync(PLIST) && off.stdout.includes('no longer starts'), 'npx pelota --no-login turns it off')
  primer = await serve()
  check(!existsSync(PLIST) && !(await loginItem()).on, "and it stays off: Pelota doesn't turn it back on by itself")
  primer.kill()
  const on = cli('--login')
  check(on.status === 0 && existsSync(PLIST) && on.stdout.includes('Pelota now starts when you log in'), 'npx pelota --login turns it back on')
  cli('--no-login')
  check(cli('--install').status === 0 && existsSync(PLIST), 'and --install, its old name, still does')
  // Run with npx, Pelota lives in npm's cache (which npm may clear): it copies itself to
  // ~/.pelota/app and the login item runs that copy. A newer npx run updates it; an older one doesn't.
  rmSync(PLIST, { force: true })
  writeFileSync(join(LOGIN_HOME, 'settings.json'), '{}')
  const npxRoot = (version) => {
    const root = join(LOGIN_HOME, '_npx', version, 'node_modules', 'pelota')
    for (const part of ['bin', 'dist', 'plugin', '.claude-plugin']) cpSync(part, join(root, part), { recursive: true })
    writeFileSync(join(root, 'package.json'), JSON.stringify({ name: 'pelota', version }))
    return root
  }
  const APP = join(LOGIN_HOME, 'app')
  const fromNpx = (version, port) => {
    const p = spawn('node', [join(npxRoot(version), 'bin', 'pelota.mjs')], { env: { ...loginEnv, PELOTA_PORT: String(port) }, stdio: 'ignore' })
    return until(() => fetch(`http://127.0.0.1:${port}/api/version`).then((r) => r.ok, () => false)).then(() => p)
  }
  let npx = await fromNpx('0.1.0', 4597)
  const appVersion = () => JSON.parse(readFileSync(join(APP, 'package.json'), 'utf8')).version
  check(existsSync(join(APP, 'bin', 'pelota.mjs')) && existsSync(join(APP, 'dist', 'index.html')) && appVersion() === '0.1.0' && readFileSync(PLIST, 'utf8').includes(join(APP, 'bin', 'pelota.mjs')) && !readFileSync(PLIST, 'utf8').includes('_npx'), "run with npx, Pelota copies itself to ~/.pelota/app and starts that at login, not npm's cache")
  npx.kill()
  const appRun = spawn('node', [join(APP, 'bin', 'pelota.mjs')], { env: { ...loginEnv, PELOTA_PORT: '4596' }, stdio: 'ignore' })
  check(await until(() => fetch('http://127.0.0.1:4596/').then((r) => r.ok && r.headers.get('content-type')?.includes('html'), () => false)), 'and that copy runs on its own (canvas and API)')
  appRun.kill()
  writeFileSync(join(LOGIN_HOME, 'launches.txt'), '')
  npx = await fromNpx('0.2.0', 4597)
  check(appVersion() === '0.2.0' && readFileSync(join(LOGIN_HOME, 'launches.txt'), 'utf8').includes('kickstart -k'), 'a newer npx pelota updates the copy and restarts the login item')
  npx.kill()
  npx = await fromNpx('0.1.5', 4597)
  check(appVersion() === '0.2.0', "an older one doesn't replace it")
  npx.kill()
  rmSync(LOGIN_HOME, { recursive: true, force: true })
  // The canvas says it once, as a toast, after Pelota turned it on by itself.
  writeFileSync(join(HOME, 'settings.json'), JSON.stringify({ startAtLogin: true, autoOn: true, announced: false }))
  await page.reload()
  await page.waitForSelector('.react-flow__node')
  check(await until(() => page.locator('.toast', { hasText: 'Pelota now starts when you log in, so it’s always running. To turn that off: npx pelota --no-login' }).count().then((c) => c === 1)), 'the canvas says Pelota now starts at login, and how to turn it off')
  check((await page.locator('.board-menu .board-login').count()) === 0, 'with no button for it in the canvas menu')
  // Run in a Terminal, the first run asks instead (Enter means yes), and remembers a no.
  const asked = async (answer) => {
    const H = mkdtempSync(join(tmpdir(), 'pelota-ask-'))
    const agents = join(H, 'LaunchAgents')
    const env = { ...loginEnv, PELOTA_HOME: H, PELOTA_WORKSPACES: join(H, 'ws'), PELOTA_LAUNCH_AGENTS: agents, PELOTA_LAUNCH_LOG: join(H, 'launches.txt'), PELOTA_PORT: '4595' }
    // `script` gives Pelota a terminal, as Terminal.app would; the shell types the answer (script needs a real pipe)
    const p = spawn('/bin/sh', ['-c', `(printf '%s\\n' '${answer}'; sleep 60) | script -q /dev/null node bin/pelota.mjs`], { env, stdio: ['ignore', 'pipe', 'ignore'], detached: true })
    let out = ''
    p.stdout.on('data', (d) => (out += d))
    await until(() => fetch('http://127.0.0.1:4595/api/version').then((r) => r.ok, () => false), 15000)
    const settings = JSON.parse(readFileSync(join(H, 'settings.json'), 'utf8'))
    const plist = existsSync(join(agents, 'dev.pelota.server.plist'))
    const auto = (await fetch('http://127.0.0.1:4595/api/login-item').then((r) => r.json())).auto
    process.kill(-p.pid)
    await until(() => fetch('http://127.0.0.1:4595/api/version').then(() => false, () => true))
    rmSync(H, { recursive: true, force: true })
    return { out, settings, plist, auto }
  }
  const no = await asked('n')
  check(no.out.includes('Start Pelota when you log in') && !no.plist && no.settings.startAtLogin === false, 'run in a Terminal, the first run asks whether to start at login, and a "no" is remembered')
  const yes = await asked('')
  check(yes.out.includes('pelota.dev/docs#dock') && !no.out.includes('pelota.dev/docs#dock'), 'only accepting start at login suggests adding Pelota to the Dock')
  check(yes.plist && yes.settings.startAtLogin === true && !yes.auto, 'Enter means yes, and the canvas doesn\'t announce what the person chose')

  // Pelota was called Primer: its data, and what it set up in the agents, move over once.
  const MIG = realpathSync(mkdtempSync(join(tmpdir(), 'pelota-migrate-')))
  const migEnv = { PATH: `${BIN}:${process.env.PATH}`, HOME: MIG }
  mkdirSync(join(MIG, '.primer'), { recursive: true })
  mkdirSync(join(MIG, 'Primer', 'Old', 'primer', 'notes'), { recursive: true })
  mkdirSync(join(MIG, 'code', 'app', 'primer', 'notes'), { recursive: true })
  writeFileSync(join(MIG, 'Primer', 'Old', 'primer', '.board.json'), JSON.stringify({ title: 'Old board', cards: {} }))
  writeFileSync(join(MIG, 'Primer', 'Old', 'primer', 'notes', 'hi.md'), 'Hello from Primer\n')
  writeFileSync(join(MIG, 'code', 'app', 'primer', '.board.json'), JSON.stringify({ title: 'App', cards: {} }))
  writeFileSync(join(MIG, 'code', 'app', 'primer', 'notes', 'repo.md'), 'A note in the repo\n')
  writeFileSync(join(MIG, '.primer', 'primer.json'), JSON.stringify({ format: 2, version: 3, canvases: [{ id: 'board-1', name: 'Mine', boxes: [
    { id: 'old', folder: join(MIG, 'Primer', 'Old'), x: 0, y: 0, w: 420, h: 260 },
    { id: 'repo', folder: join(MIG, 'code', 'app'), x: 500, y: 0, w: 420, h: 260 },
  ] }] }))
  // An empty ~/.pelota, made before the move (as a first run of Pelota would), doesn't block it.
  mkdirSync(join(MIG, '.pelota'))
  writeFileSync(join(MIG, '.pelota', 'pelota.json'), JSON.stringify({ format: 2, version: 1, canvases: [{ id: 'board-1', name: 'Canvas #1', boxes: [] }] }))
  const migrate = spawnSync('node', ['--input-type=module', '-e', `
    const { homeFromPrimer } = await import('${join(process.cwd(), 'server/migrate.ts')}')
    const moved = homeFromPrimer()
    const { readState } = await import('${join(process.cwd(), 'server/db.ts')}')
    const nodes = readState().boards.flatMap((b) => b.nodes)
    console.log(JSON.stringify({ moved, again: homeFromPrimer(), boxes: nodes.filter((n) => n.type === 'primer').map((n) => [n.data.title, n.data.folder, !!n.data.workspace]), notes: nodes.filter((n) => n.type === 'idea').map((n) => n.data.text) }))
  `], { env: migEnv, encoding: 'utf8' })
  const mig = JSON.parse(migrate.stdout.trim().split('\n').at(-1) || '{}')
  check(mig.moved && !mig.again && existsSync(join(MIG, '.pelota', 'pelota.json')) && !existsSync(join(MIG, '.primer')), `Primer's data moves to ~/.pelota, once (${migrate.stderr.trim().split('\n').at(-1) ?? ''})`)
  check(JSON.stringify(mig.boxes) === JSON.stringify([['Old board', join(MIG, 'Pelota', 'Old board'), true], ['App', join(MIG, 'code', 'app'), false]]) && !existsSync(join(MIG, 'Primer')), 'boards in ~/Primer move to ~/Pelota (named after the board, as always), and repos stay where they are')
  check(mig.notes?.includes('Hello from Primer') && mig.notes?.includes('A note in the repo') && existsSync(join(MIG, 'code', 'app', 'pelota', 'notes', 'repo.md')) && !existsSync(join(MIG, 'code', 'app', 'primer')), "each board's primer/ folder becomes pelota/, with its post-its")
  mkdirSync(join(MIG, '.codex', 'skills', 'primer-tidy'), { recursive: true })
  writeFileSync(join(MIG, '.codex', 'config.toml'), 'model = "gpt-5"\n\n[mcp_servers.primer]\ncommand = "sh"\nargs = ["old/run.sh", "old/primer-mcp.mjs"]\n')
  writeFileSync(join(MIG, '.codex', 'AGENTS.md'), '# Mine\n\n<!-- primer:begin -->\nold Primer guide\n<!-- primer:end -->\n')
  spawnSync('node', ['--input-type=module', '-e', `await (await import('${join(process.cwd(), 'server/connect.ts')}')).agentsFromPrimer()`], { env: migEnv, encoding: 'utf8' })
  const migToml = readFileSync(join(MIG, '.codex', 'config.toml'), 'utf8')
  const migGuide = readFileSync(join(MIG, '.codex', 'AGENTS.md'), 'utf8')
  check(migToml.includes('[mcp_servers.pelota]') && !migToml.includes('[mcp_servers.primer]') && !migToml.includes('old/') && migToml.includes('model = "gpt-5"'), "Codex's Primer server becomes Pelota's, keeping its other settings")
  check(migGuide.includes('<!-- pelota:begin -->') && !migGuide.includes('primer') && migGuide.includes('# Mine') && existsSync(join(MIG, '.codex', 'skills', 'pelota-tidy')) && !existsSync(join(MIG, '.codex', 'skills', 'primer-tidy')), "and so do its instructions and skills, keeping the person's own")
  rmSync(MIG, { recursive: true, force: true })

  // 14. Reload keeps everything
  await page.reload()
  await page.waitForSelector('.react-flow__node')
  check((await page.locator('.idea', { hasText: 'Offline mode' }).count()) === 1, 'a reload shows the same board')

  // 15. The bundled plugin server works on its own
  const bundled = new Client({ name: 'claude-code', version: 'test' })
  // Through the launcher, with a bare PATH (as when Claude Code starts without nvm)
  const bare = { HOME: process.env.HOME, PATH: '/usr/bin:/bin', PELOTA_HOME: HOME, PELOTA_WORKSPACES: WORKSPACES }
  await bundled.connect(new StdioClientTransport({ command: 'sh', args: ['plugin/server/run.sh', 'plugin/server/pelota-mcp.mjs'], env: bare }))
  const listed = await bundled.callTool({ name: 'list_boards', arguments: {} })
  check(listed.content[0].text.includes('Brand refresh'), 'the bundled plugin server starts without node on PATH and reads the same data')
  await bundled.close()

  // 16. In a git repo, the Stop hook sees what each turn changed through git, whatever made the change
  const GIT = join(HOME, 'code', 'git-app')
  mkdirSync(GIT, { recursive: true })
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', GIT, ...args], { encoding: 'utf8' })
  writeFileSync(join(GIT, 'a.txt'), 'one\n')
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'start')
  const launchOnNewProject = async (made, agent) => {
    const box = made.text.match(/id ([\w-]+)/)[1]
    const before = readFileSync(LAUNCH_LOG, 'utf8').length
    const ok = await page.evaluate(async (body) => (await fetch('/api/launch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })).ok, { agent, box })
    check(ok, 'launch ' + agent + ' on a project board')
    return readFileSync(LAUNCH_LOG, 'utf8').slice(before)
  }
  const gitBoard = await call('create_board', { title: 'Git app', folder: GIT })
  check((await launchOnNewProject(gitBoard, 'codex')).includes('Wait for my answer.'), 'Codex asks before filling a new project board')
  check(!(await launchOnNewProject(gitBoard, 'claude-code')).includes('Wait for my answer.'), 'switching agents does not repeat the invitation')
  spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g1', transcript_path: join(HOME, 'stop-g1.jsonl') }), encoding: 'utf8' })
  check(existsSync(join(HOME, 'sessions', 'g1.json')), "the SessionStart hook records the session's starting point in its own file")
  const inGit = { cwd: GIT }
  const turns = [{ name: 'Bash', input: { command: 'node scripts/generate.mjs' } }]
  // A few lines in a file that was clean (a typo fix) isn't worth a reminder
  writeFileSync(join(GIT, 'a.txt'), 'won\n')
  check(stopRun('g1', turns, inGit) === null, "a turn that changed only a line or two isn't sent back")
  turns.push({ name: 'Bash', input: { command: 'node scripts/generate.mjs' } })
  writeFileSync(join(GIT, 'a.txt'), 'two\n')
  check(stopRun('g1', turns, inGit)?.reason.includes('changed a.txt'), 'a change made by any command is caught through git, not by recognising the command')
  turns.push({ name: 'Bash', input: { command: 'npm test > out.log' } })
  check(stopRun('g1', turns, inGit) === null, 'a later turn that changed nothing passes, though the file is still uncommitted')
  turns.push({ name: 'Bash', input: { command: 'node notes.mjs' } })
  mkdirSync(join(GIT, 'pelota', 'notes'), { recursive: true })
  writeFileSync(join(GIT, 'pelota', 'notes', 'by-hand.md'), 'A note\n')
  check(stopRun('g1', turns, inGit) === null, "changes to the board's own files don't count")
  turns.push({ name: 'Bash', input: { command: 'git commit -am "two"' } })
  git('commit', '-qam', 'two')
  check(stopRun('g1', turns, inGit)?.reason.includes('made commits'), 'commits count')
  check(!existsSync(join(HOME, 'stop-asked.json')), 'no shared file: each session keeps its own')
  // Build outputs aren't work to note: lockfiles by name, and what the project marks linguist-generated
  writeFileSync(join(GIT, '.gitattributes'), 'out.mjs linguist-generated\n')
  git('add', '.')
  git('commit', '-qm', 'attributes')
  turns.push({ name: 'Bash', input: { command: 'git commit -m attributes' } })
  stopRun('g1', turns, inGit)
  turns.push({ name: 'Bash', input: { command: 'npm run build' } })
  writeFileSync(join(GIT, 'out.mjs'), 'built\n')
  writeFileSync(join(GIT, 'package-lock.json'), '{}\n')
  check(stopRun('g1', turns, inGit) === null, "a turn that only rebuilt (a lockfile, a file marked linguist-generated) isn't sent back")
  // A document on the board is an update too, not only a post-it
  turns.push({ name: 'Bash', input: { command: 'node write.mjs' } })
  writeFileSync(join(GIT, 'a.txt'), 'two and a bit\n')
  mkdirSync(join(GIT, 'pelota', 'documents'), { recursive: true })
  writeFileSync(join(GIT, 'pelota', 'documents', 'Handoff.md'), 'a.txt changed\n')
  check(stopRun('g1', turns, inGit) === null, 'a turn that wrote a document on the board has updated it')
  // While Claude Code waits for a background command it isn't done: asked when that finishes
  const bgRun = (lines) => {
    const file = join(HOME, 'stop-g2.jsonl')
    writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'))
    const out = spawnSync('node', ['server/stop.ts'], { env, input: JSON.stringify({ transcript_path: file, cwd: GIT, session_id: 'g2' }), encoding: 'utf8' }).stdout
    return out ? JSON.parse(out) : null
  }
  const bg = [{ type: 'assistant', timestamp: new Date().toISOString(), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'bg-1', name: 'Bash', input: { command: 'npm test', run_in_background: true } }] } }]
  bgRun([{ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'bg-0', name: 'Bash', input: { command: 'ls' } }] } }])
  writeFileSync(join(GIT, 'a.txt'), 'three-ish\n')
  check(bgRun(bg) === null, "a turn that ends while its background command runs isn't sent back yet")
  bg.push({ type: 'user', message: { role: 'user', content: '<task-notification>\n<tool-use-id>bg-1</tool-use-id>\n<status>completed</status>\n</task-notification>' } })
  check(bgRun(bg)?.reason.includes('changed a.txt'), 'and is once the command has finished')
  // Codex runs the same hooks, with a rollout file as its transcript (its tools run through code)
  mkdirSync(join(HOME, 'codex-sessions'), { recursive: true })
  const rollout = join(HOME, 'codex-sessions', 'rollout-2026-12-10T10-00-00-c1.jsonl')
  writeFileSync(rollout, '{}\n')
  const codexIn = { cwd: GIT, session_id: 'c1', transcript_path: rollout, model: 'gpt' }
  const started = spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ ...codexIn, hook_event_name: 'SessionStart', source: 'startup' }), encoding: 'utf8' }).stdout
  check(JSON.parse(started).hookSpecificOutput.additionalContext.includes('Pelota board "Git app"'), "Codex's SessionStart hook loads the board")
  const codexStop = (extra = {}) => {
    const out = spawnSync('node', ['server/stop.ts'], { env, input: JSON.stringify({ ...codexIn, hook_event_name: 'Stop', turn_id: 't', stop_hook_active: false, ...extra }), encoding: 'utf8' }).stdout
    return out ? JSON.parse(out) : null
  }
  // Codex's rollout records each tool it runs; a turn that ran none changed nothing, whoever did
  const ranTool = (file) => appendFileSync(file, JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec' } }) + '\n')
  writeFileSync(join(GIT, 'a.txt'), 'three\n')
  check(codexStop() === null, 'a Codex turn that ran no tools is let stop, though files changed (another agent in the folder)')
  writeFileSync(join(GIT, 'a.txt'), 'three and a half\n')
  ranTool(rollout)
  const nudge = codexStop()?.reason
  check(nudge?.includes('changed a.txt'), 'a Codex turn that changed files without updating the board is sent back')
  check(nudge.length < 300 && !nudge.includes('[id '), 'in a short message that repeats no post-its')
  writeFileSync(join(GIT, 'a.txt'), 'four\n')
  ranTool(rollout)
  check(codexStop({ stop_hook_active: true }) === null, 'once: not again when Codex was already sent back')
  writeFileSync(join(GIT, 'a.txt'), 'five\n')
  writeFileSync(join(GIT, 'pelota', 'notes', 'from-codex.md'), 'a.txt now says five\n')
  ranTool(rollout)
  check(codexStop() === null, 'and a turn that changed files and the post-its may stop')
  // Two agents in one folder: each session's changes are its own, and the other is told about them
  spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g3', transcript_path: join(HOME, 'stop-g3.jsonl') }), encoding: 'utf8' })
  writeFileSync(join(GIT, 'b.txt'), 'by Codex\n')
  ranTool(rollout)
  check(codexStop()?.reason.includes('changed b.txt'), 'with two agents in a folder, the one that changed a file is asked about it')
  check(stopRun('g3', [{ name: 'Bash', input: { command: 'ls' } }], inGit) === null, "and the other isn't sent back for a file it didn't change")
  const alsoHere = JSON.parse(spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g4', transcript_path: join(HOME, 'stop-g4.jsonl'), hook_event_name: 'SessionStart' }), encoding: 'utf8' }).stdout).hookSpecificOutput.additionalContext
  check(/## Also working here[\s\S]*- Codex, active [^\n]*changed[^\n]*b\.txt/.test(alsoHere), "a session starts knowing who else is working in the folder and which files they've changed")
  check(/## Also working here[\s\S]*- Codex/.test((await call('get_board', { folder: GIT })).text), 'and get_board says so too')
  // A session that ended isn't working there any more: the next one isn't told to leave its files alone
  const startIn = (id) => JSON.parse(spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: id, transcript_path: join(HOME, `stop-${id}.jsonl`), hook_event_name: 'SessionStart' }), encoding: 'utf8' }).stdout).hookSpecificOutput.additionalContext
  const beforeEnd = startIn('g5')
  spawnSync('node', ['server/session-end.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g3' }) })
  spawnSync('node', ['server/session-end.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g4' }) })
  const afterEnd = startIn('g5')
  const workingCount = (text) => (text.match(/^- Claude Code, active/gm) ?? []).length
  if (workingCount(afterEnd) !== workingCount(beforeEnd) - 2) console.log('DEBUG ended', workingCount(beforeEnd), workingCount(afterEnd), afterEnd.match(/## Also working here[\s\S]{0,500}/)?.[0])
  check(workingCount(afterEnd) === workingCount(beforeEnd) - 2 && /- Codex, active/.test(afterEnd), 'a session that ended is no longer listed as working in the folder')
  spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g3', transcript_path: join(HOME, 'stop-g3.jsonl') }), encoding: 'utf8' })
  check(workingCount(startIn('g5')) === workingCount(afterEnd) + 1, 'and counts again when it is resumed')
  // An agent that's gone without saying so (Codex has no hook for ending; a crash): its process tells
  const g3File = join(HOME, 'sessions', 'g3.json')
  writeFileSync(g3File, JSON.stringify({ ...JSON.parse(readFileSync(g3File, 'utf8')), pid: 2147483646 }))
  check(workingCount(startIn('g5')) === workingCount(afterEnd), "a session whose agent process is gone isn't listed either")
  // The files a session left are still its own after it ends: the one still working isn't asked about them
  spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g6', transcript_path: join(HOME, 'stop-g6.jsonl') }), encoding: 'utf8' })
  writeFileSync(join(GIT, 'c.txt'), 'by the session that ends\n')
  const g6Asked = stopRun('g6', [{ name: 'Bash', input: { command: 'node make.mjs' } }], inGit)?.reason.includes('changed c.txt')
  spawnSync('node', ['server/session-end.ts'], { env, input: JSON.stringify({ cwd: GIT, session_id: 'g6' }) })
  check(g6Asked && stopRun('g3', [{ name: 'Bash', input: { command: 'ls' } }, { name: 'Bash', input: { command: 'ls -la' } }], inGit) === null, "a file left by a session that has ended isn't another session's to note")
  // Outside git (a ~/Pelota workspace, say), a snapshot of the folder's files says what changed
  const PLAIN = join(HOME, 'code', 'plain-notes')
  mkdirSync(PLAIN, { recursive: true })
  writeFileSync(join(PLAIN, 'ideas.md'), 'one\n')
  const plainBoard = await call('create_board', { title: 'Plain notes', folder: PLAIN })
  check((await launchOnNewProject(plainBoard, 'claude-code')).includes('Wait for my answer.'), 'Claude Code offers a project overview on the first launch')
  check((await call('get_board', { board: 'Plain notes' })).text.includes('Skip unsupported points'), 'an empty project offers guidance without adding guesses')
  const firstConversation = join(PLAIN, 'pelota', 'conversations', 'Codex invitation.md')
  mkdirSync(join(PLAIN, 'pelota', 'conversations'), { recursive: true })
  writeFileSync(firstConversation, '# Codex\n\n**Codex:** Would you like an overview?\n')
  const invited = (await call('get_board', { board: 'Plain notes' })).text
  check(invited.includes('Codex invitation.md') && invited.includes('Only after the person accepts') && invited.includes('visible interaction') && invited.includes('preview or test'), 'saving the invitation keeps the opt-in workflow guidance available')
  const plainIn = { ...codexIn, cwd: PLAIN, session_id: 'c2' }
  spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ ...plainIn, hook_event_name: 'SessionStart', source: 'startup' }), encoding: 'utf8' })
  const plainStop = () => {
    const out = spawnSync('node', ['server/stop.ts'], { env, input: JSON.stringify({ ...plainIn, hook_event_name: 'Stop', turn_id: 't', stop_hook_active: false }), encoding: 'utf8' }).stdout
    return out ? JSON.parse(out) : null
  }
  writeFileSync(join(PLAIN, 'hello.txt'), 'hello\n')
  ranTool(rollout)
  check(plainStop()?.reason.includes('changed hello.txt'), 'outside git, a Codex turn that added a file is sent back too')
  check(plainStop() === null, 'and a turn after it that changed nothing may stop')
  // An agent's next session starts with what others changed on the board since its last one
  const startCtx = (input) => JSON.parse(spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ ...input, hook_event_name: 'SessionStart', source: 'startup' }), encoding: 'utf8' }).stdout).hookSpecificOutput.additionalContext
  const claudeIn = { cwd: PLAIN, session_id: 'p1', transcript_path: join(HOME, 'plain-p1.jsonl') }
  check(!startCtx(claudeIn).includes('Since your last session'), "an agent's first session on a board has no changes to report")
  const contexts = [claudeIn, plainIn].map(startCtx)
  check(contexts.every((context) => {
    return context.includes('one real workflow') && context.includes('only when explicitly planned') && context.includes('leave project files alone')
  }), 'both agent hooks ground the overview in code and explicit plans')
  const openCodeSession = async () => {
    const client = new Client({ name: 'opencode', version: 'test' })
    await client.connect(new StdioClientTransport({ command: 'node', args: ['plugin/server/pelota-mcp.mjs'], env }))
    const read = async () => (await client.callTool({ name: 'get_board', arguments: { folder: PLAIN } })).content[0].text
    return { read, close: () => client.close() }
  }
  const firstOpenCode = await openCodeSession()
  check(!(await firstOpenCode.read()).includes('Since your last session'), 'OpenCode starts with a clean snapshot')
  const colors = await call('add_note', { board: 'Plain notes', text: 'Colors live in tokens.css', agent: 'Codex' })
  const retry = await call('add_note', { board: 'Plain notes', text: ' Colors live in tokens.css ', agent: 'Claude Code' })
  check(retry.text.includes('already exists') && retry.text.includes(colors.text.match(/id ([\w-]+)/)[1]), 'an identical note keeps its id across agents')
  const afterRetry = (await call('get_board', { board: 'Plain notes' })).text
  check(!afterRetry.includes('Skip unsupported points') && afterRetry.split('Colors live in tokens.css').length === 2, 'one post-it remains and the setup guidance is gone')
  await call('add_note', { board: 'Plain notes', text: 'Claude wrote this one', agent: 'Claude Code' })
  check(!(await firstOpenCode.read()).includes('Since your last session'), 're-reading the board during a launch leaves the OpenCode baseline alone')
  await firstOpenCode.close()
  const nextOpenCode = await openCodeSession()
  const handoff = await nextOpenCode.read()
  check(handoff.includes('New, by Codex: Colors live in tokens.css') && handoff.includes('New, by Claude Code: Claude wrote this one'), 'OpenCode gets the changes from both other agents on its next launch')
  check(!(await nextOpenCode.read()).includes('Since your last session'), 'OpenCode receives the summary once per board per launch')
  await nextOpenCode.close()
  const sinceCtx = startCtx({ ...claudeIn, session_id: 'p2' })
  check(sinceCtx.includes('## Since your last session here') && sinceCtx.includes('New, by Codex: Colors live in tokens.css'), "the next session starts with what another agent added since")
  check(!sinceCtx.includes('New, by Claude Code'), "and leaves out the agent's own post-its")
  check(!startCtx({ ...claudeIn, session_id: 'p3' }).includes('Since your last session'), 'a session after that, with nothing new, reports nothing')
  check(startCtx({ ...plainIn, session_id: 'c3' }).includes('New, by Claude Code: Claude wrote this one'), "Codex keeps its own view: it's told what Claude Code added")
  // Search reaches into saved conversations, with the line and who said it
  mkdirSync(join(PLAIN, 'pelota', 'conversations'), { recursive: true })
  writeFileSync(join(PLAIN, 'pelota', 'conversations', 'Codex 2026-12-10 09.00.md'), '# Codex — Dec 10\n\n**You:** which database?\n\n**Codex:** Postgres, because we need row locks for the queue.\n\n**You:** ok\n')
  for (let i = 0; i < 40 && !(await call('get_board', { board: 'Plain notes' })).text.includes('Codex 2026-12-10'); i++) await new Promise((r) => setTimeout(r, 100))
  const found = (await call('search', { query: 'row locks postgres' })).text
  check(/conversation "Codex 2026-12-10 09\.00\.md".*plain-notes\/pelota\/conversations\/Codex 2026-12-10 09\.00\.md:5, Codex: Postgres, because/.test(found), 'search finds the exchange in a saved conversation, with its line and speaker')

  // Two people changed the board and git left its layout in conflict: Pelota merges both sides itself
  {
    const MERGE = join(HOME, 'code', 'merge-me')
    mkdirSync(MERGE, { recursive: true })
    await call('create_board', { title: 'Merge me', folder: MERGE })
    await call('add_note', { board: 'Merge me', text: 'Shared decision' })
    await call('add_heading', { board: 'Merge me', text: 'Todo' })
    const metaFile = join(MERGE, 'pelota', '.board.json')
    const canvasFile = join(MERGE, 'pelota', 'board.canvas')
    const base = JSON.parse(readFileSync(metaFile, 'utf8'))
    const shared = Object.keys(base.cards).find((k) => k.includes('shared-decision'))
    const side = (name, x) => {
      mkdirSync(join(MERGE, 'pelota', 'notes'), { recursive: true })
      writeFileSync(join(MERGE, 'pelota', 'notes', `${name}.md`), `From ${name}\n`)
      return { ...base, cards: { ...base.cards, [shared]: { ...base.cards[shared], x }, [`pelota/notes/${name}.md`]: { id: `id-${name}`, x: 24, y: 900 } } }
    }
    const conflict = (ours, theirs) => `<<<<<<< HEAD\n${ours}=======\n${theirs}>>>>>>> 038ab32\n`
    const j = (o) => `${JSON.stringify(o, null, 1)}\n`
    const canvas = readFileSync(canvasFile, 'utf8')
    writeFileSync(metaFile, conflict(j(side('ours', 300)), j(side('theirs', 500))))
    writeFileSync(canvasFile, conflict(canvas, canvas))
    const merged = (await call('get_board', { board: 'Merge me' })).text
    const now = JSON.parse(readFileSync(metaFile, 'utf8'))
    check(now.title === 'Merge me' && /### Todo/.test(merged) && /From ours/.test(merged) && /From theirs/.test(merged), "a layout git left in conflict is merged: the title, headings and both sides' post-its are kept")
    check(now.cards['pelota/notes/ours.md']?.id === 'id-ours' && now.cards['pelota/notes/theirs.md']?.id === 'id-theirs' && !/<{7}|>{7}/.test(readFileSync(canvasFile, 'utf8')), 'both layout files are written without conflict markers')
    const broken = '{\n<<<<<<< HEAD\n "cards": {{{\n=======\n "cards": [[[\n>>>>>>> x\n}\n'
    writeFileSync(metaFile, broken)
    const stuck = (await call('get_board', { folder: MERGE })).text
    await call('add_note', { board: stuck.match(/id: ([0-9a-f-]+)/)?.[1] ?? '', text: 'Written during the conflict' })
    check(readFileSync(metaFile, 'utf8') === broken && /can't be read/.test(stuck), "a layout Pelota can't merge is never written over, and the agent is told")
    check(readdirSync(join(MERGE, 'pelota', 'notes')).some((f) => f.startsWith('written-during')), 'a post-it added meanwhile still gets its file')
    writeFileSync(metaFile, j(now))
    // What a newer Pelota wrote survives an older one's save (an agent session started before an update)
    await call('get_board', { board: 'Merge me' })
    const later = JSON.parse(readFileSync(metaFile, 'utf8'))
    const aCard = Object.keys(later.cards)[0]
    const aHeading = Object.keys(later.headings)[0]
    later.cards[aCard].tint = 'blue'
    later.headings[aHeading].colour = 'red'
    later.sections = { a: 1 }
    writeFileSync(metaFile, j(later))
    await call('add_note', { board: 'Merge me', text: 'Added by an older session' })
    const kept = JSON.parse(readFileSync(metaFile, 'utf8'))
    check(Object.keys(kept.cards).length > Object.keys(later.cards).length && kept.cards[aCard].tint === 'blue' && kept.headings[aHeading].colour === 'red' && kept.sections?.a === 1, "fields this Pelota doesn't know in a board's layout are kept when it saves")
    // A layout in a newer format is left alone, and the agent is told to update
    const future = j({ ...kept, format: 99 })
    writeFileSync(metaFile, future)
    const ahead = (await call('get_board', { board: 'Merge me' })).text
    await call('add_note', { board: 'Merge me', text: 'Written before updating' })
    check(readFileSync(metaFile, 'utf8') === future && /saved by a newer Pelota/.test(ahead) && readdirSync(join(MERGE, 'pelota', 'notes')).some((f) => f.startsWith('written-before')), "a layout saved in a newer format isn't written over: the agent is told to update, and its post-it still gets a file")
    check(await until(() => page.locator('.primer', { hasText: 'Merge me' }).locator('.folder-badge', { hasText: 'Needs a newer Pelota' }).count().then((c) => c === 1), 8000), 'and the board says it needs a newer Pelota')
    writeFileSync(metaFile, j(kept))
    // The archive: an archived post-it leaves the board and is kept in pelota/archive/, by an agent or a post-it's ⋯ menu on the canvas
    await call('add_note', { board: 'Merge me', text: 'Ship the importer', agent: 'Codex' })
    const shipId = (await call('get_board', { board: 'Merge me' })).text.match(/Ship the importer[^\n]*\[id ([\w-]+)/)?.[1]
    const said = (await call('archive_note', { id: shipId })).text
    const doneDir = join(MERGE, 'pelota', 'archive')
    const afterDone = (await call('get_board', { board: 'Merge me' })).text
    check(/Archived/.test(said) && readdirSync(doneDir).length === 1 && /^---\nby: Codex\n[\s\S]*archived: /.test(readFileSync(join(doneDir, readdirSync(doneDir)[0]), 'utf8')) && !readdirSync(join(MERGE, 'pelota', 'notes')).some((f) => f.startsWith('ship-the')), 'archive_note moves a post-it to pelota/archive/, signed and dated')
    check(!/Ship the importer/.test(afterDone) && /1 archived card is kept off the board/.test(afterDone) && /archived post-it, [^\n]*pelota\/archive\//.test((await call('search', { query: 'importer' })).text), "it's off the board, the agent is told how many are kept, and search still finds it")
    const mergeBox = page.locator('.primer', { hasText: 'Merge me' })
    const ship = page.locator('.idea', { hasText: 'Ship the importer' })
    check(await until(() => mergeBox.locator('.archived-count').textContent().then((t) => t === '1 archived', () => false), 8000) && (await ship.count()) === 0, "the board's header counts what's archived")
    await openCount(mergeBox, 'archived')
    const doneNote = page.locator('.archive-list .archived-note', { hasText: 'Ship the importer' })
    await doneNote.waitFor()
    check((await doneNote.locator('button').textContent()) === 'Restore' && (await doneNote.locator('button').evaluate((b) => getComputedStyle(b).fontSize)) === (await doneNote.locator('.archived-meta').evaluate((m) => getComputedStyle(m).fontSize)), 'each archived card has Restore, the same size as the line beside it')
    await doneNote.locator('button').evaluate((el) => el.click())
    check((await until(() => ship.count().then((c) => c === 1), 8000)) && (await until(() => mergeBox.locator('.archived-count').count().then((c) => c === 0))) && readdirSync(doneDir).length === 0, 'its list brings an archived post-it back onto the board')
    await page.keyboard.press('Escape')
    await ship.locator('.card-more').evaluate((el) => el.click())
    await page.locator('.card-menu button', { hasText: 'Archive' }).evaluate((el) => el.click())
    check((await until(() => ship.count().then((c) => c === 0), 8000)) && readdirSync(doneDir).length === 1 && (await page.locator('.toast', { hasText: 'Archived' }).count()) === 1 && !(await mergeBox.locator('.changes-count').allTextContents()).some((t) => /change/.test(t)), "Archive in a post-it's ⋯ menu archives it from the canvas, without counting as a change")
    await page.locator('.toast .link', { hasText: 'Undo' }).click()
    check((await until(() => ship.count().then((c) => c === 1), 8000)) && readdirSync(doneDir).length === 0, 'and Undo on the toast brings it back')
    // Pin: the person's mark on a post-it. It's kept in the file, agents are told, and they can't archive or remove it
    const menuItem = async (text) => {
      await ship.locator('.card-more').evaluate((el) => el.click())
      await page.locator('.card-menu button', { hasText: text }).evaluate((el) => el.click())
    }
    await menuItem('Pin')
    const shipFile = () => readdirSync(join(MERGE, 'pelota', 'notes')).filter((f) => f.startsWith('ship-the')).map((f) => readFileSync(join(MERGE, 'pelota', 'notes', f), 'utf8')).join('')
    check((await until(() => /^pinned: true$/m.test(shipFile()), 8000)) && (await ship.locator('.card-pin').count()) === 1, "Pin in a post-it's ⋯ menu pins it: a pin in its corner, and pinned in its file")
    {
      // The header counts the pinned cards; its list takes you to one
      const pins = mergeBox.locator('.pinned-count')
      check((await until(() => pins.textContent().then((t) => t === '1 pinned', () => false))), "the board's header says how many cards are pinned")
      await openCount(mergeBox, 'pinned')
      const row = page.locator('.card-list.is-pinned .archived-note', { hasText: 'Ship the importer' })
      await row.waitFor()
      const hasUnpin = (await row.locator('button').textContent()) === 'Unpin'
      await row.evaluate((el) => el.click())
      check(hasUnpin && (await until(() => page.locator('.react-flow__node.selected', { hasText: 'Ship the importer' }).count().then((c) => c === 1))) && (await page.locator('.card-list').count()) === 0, 'its list shows the pinned cards, and pressing one selects it on the canvas')
      // Unpin, at the row's bottom right, unpins the card and leaves the list open; ⌘Z pins it again
      await openCount(mergeBox, 'pinned')
      await row.locator('button', { hasText: 'Unpin' }).evaluate((el) => el.click())
      check((await until(() => !/^pinned: true$/m.test(shipFile()), 8000)) && (await ship.locator('.card-pin').count()) === 0 && (await page.locator('.card-list.is-pinned').count()) === 1 && (await page.locator('.card-list.is-pinned .archived-meta', { hasText: 'Nothing pinned' }).count()) === 1 && (await mergeBox.locator('.head-icon[data-kind="pinned"].is-empty').count()) === 1, "Unpin in the list unpins the card: the list stays, says nothing's pinned, and the pin icon goes faint")
      await page.keyboard.press('Escape')
      await clickEmpty()
      await page.keyboard.press('Meta+z')
      check((await until(() => /^pinned: true$/m.test(shipFile()), 8000)) && (await until(() => pins.textContent().then((t) => t === '1 pinned', () => false))), '⌘Z pins it again')
    }
    const pinnedBoard = (await call('get_board', { board: 'Merge me' })).text
    const pinId = pinnedBoard.match(/Ship the importer[^\n]*\[id ([\w-]+), pinned/)?.[1]
    check(!!pinId && /The person pinned the post-its marked "pinned"/.test(pinnedBoard), 'agents see which post-its are pinned and what that means')
    check(/person pinned that post-it/.test((await call('archive_note', { id: pinId })).text) && /person pinned that post-it/.test((await call('remove_note', { id: pinId })).text) && (await ship.count()) === 1, "an agent can't archive or remove a pinned post-it")
    await call('update_note', { id: pinId, text: 'Ship the importer, then document it' })
    check(/^pinned: true$/m.test(shipFile()), "and its update keeps the pin")
    await menuItem('Unpin')
    check(await until(() => shipFile() !== '' && !/pinned/.test(shipFile()), 8000), 'Unpin takes it off')
    await menuItem('Delete')
    check((await until(() => ship.count().then((c) => c === 0), 8000)) && (await until(() => shipFile() === '', 8000)), "Delete in the menu deletes the post-it")
    // Other cards have the same menu: a document is pinned in the board's layout, and archived with its layout entry
    await call('write_file', { board: 'Merge me', name: 'Spec.md', content: '# Spec\n\nThe importer reads walnuts.\n' })
    const spec = page.locator('.file-card', { hasText: 'Spec.md' })
    await spec.waitFor({ state: 'attached' })
    const specMenu = async (text) => {
      await spec.locator('.card-more').evaluate((el) => el.click())
      await page.locator('.card-menu button', { hasText: text }).evaluate((el) => el.click())
    }
    const layoutNow = () => JSON.parse(readFileSync(metaFile, 'utf8'))
    // A board's AGENTS.md has the menu too: Edit and Pin, and its pin is saved
    {
      const guide = page.locator('.file-card.is-agents-md').first()
      await guide.locator('.card-more').evaluate((el) => el.click())
      await page.locator('.card-menu').waitFor()
      const items = (await page.locator('.card-menu button').allTextContents()).map((t) => t.trim())
      check(items.join() === 'Edit,Pin', "AGENTS.md's ⋯ menu has Edit and Pin only")
      await page.locator('.card-menu button', { hasText: 'Pin' }).evaluate((el) => el.click())
      const saved = await until(async () => {
        const st = await (await fetch(`${URL}/api/state`)).json()
        return st.boards.some((b) => b.nodes.some((n) => n.type === 'file' && n.data.guide && n.data.pinned))
      }, 5000)
      check(saved && (await guide.locator('.card-pin').count()) === 1, 'pinning AGENTS.md shows its pin and is saved')
      await guide.locator('.card-more').evaluate((el) => el.click())
      await page.locator('.card-menu button', { hasText: 'Unpin' }).evaluate((el) => el.click())
      await until(() => guide.locator('.card-pin').count().then((c) => c === 0), 3000)
    }
    await specMenu('Edit')
    check(await until(() => page.locator('.doc-editor, .file-viewer, .modal').count().then((c) => c > 0), 5000), "Edit in a document's menu opens it")
    await page.keyboard.press('Escape')
    await specMenu('Pin')
    check((await until(() => layoutNow().cards['pelota/documents/Spec.md']?.pin === true, 8000)) && (await spec.locator('.card-pin').count()) === 1, "a file card is pinned from the same menu, in the board's layout")
    const specId = layoutNow().cards['pelota/documents/Spec.md'].id
    await specMenu('Archive')
    check((await until(() => existsSync(join(doneDir, 'documents', 'Spec.md')) && !existsSync(join(MERGE, 'pelota', 'documents', 'Spec.md')), 8000)) && layoutNow().archived?.['documents/Spec.md']?.id === specId && (await until(() => spec.count().then((c) => c === 0), 8000)), "and archived: its file moves to pelota/archive/documents/, its layout entry kept")
    check(/archived file "Spec\.md"[^\n]*pelota\/archive\/documents\/Spec\.md:3/.test((await call('search', { query: 'walnuts' })).text), "search finds the text of an archived document, with its path")
    await page.keyboard.press('Escape')
    // The archived list is fixed to the screen: it closes when the canvas moves under it
    await openCount(mergeBox, 'archived')
    await page.locator('.archive-list').waitFor()
    await page.mouse.move(700, 500)
    await page.mouse.wheel(0, 120)
    const listClosed = await until(() => page.locator('.archive-list').count().then((c) => c === 0), 3000)
    await page.mouse.wheel(0, -120)
    await page.waitForTimeout(300)
    check(listClosed, 'the archived list closes when the canvas is scrolled, so it never follows the view')
    await openCount(mergeBox, 'archived')
    const specRow = page.locator('.archive-list .archived-note', { hasText: 'Spec.md' })
    await specRow.waitFor()
    await specRow.locator('button').evaluate((el) => el.click())
    check((await until(() => spec.count().then((c) => c === 1), 8000)) && layoutNow().cards['pelota/documents/Spec.md']?.id === specId && layoutNow().cards['pelota/documents/Spec.md']?.pin === true && !layoutNow().archived, 'Restore returns the same card: its id, its pin, its file where it was')
    await page.keyboard.press('Escape')
  }

  // 17. A Mermaid diagram in a board file is drawn on its card; a broken one shows as text
  const shown = (await page.locator('.primer-title').first().textContent()).trim()
  await call('write_file', { board: shown, name: 'Login flow.md', content: '# Login flow\n\n```mermaid\nflowchart LR\n  Open --> SignIn[Sign in with Apple] --> Home\n```\n' })
  const flow = page.locator('.file-card', { hasText: 'Login flow.md' })
  check(await until(() => flow.locator('.diagram svg').count().then((c) => c === 1), 15000) && (await flow.locator('.diagram').textContent()).includes('Sign in with Apple'), "an agent's Mermaid diagram is drawn on its card")
  await call('write_file', { board: shown, name: 'Elk.mmd', content: '---\nconfig:\n  layout: elk\n---\nflowchart LR\n  Cart --> Pay' })
  const elk = page.locator('.file-card', { hasText: 'Elk.mmd' })
  check(await until(() => elk.locator('.diagram svg').count().then((c) => c === 1), 15000) && (await elk.locator('.diagram').textContent()).includes('Pay'), 'a diagram asking for the ELK layout (not bundled) is still drawn')
  await call('write_file', { board: shown, name: 'Broken.mmd', content: 'flowchart LR\n  A -->' })
  const broken = page.locator('.file-card', { hasText: 'Broken.mmd' })
  check(await until(() => broken.locator('.file-preview').textContent().then((t) => t.includes('flowchart')), 15000) && (await broken.locator('.diagram svg').count()) === 0 && (await page.locator('body > [id^="dpelota-diagram"]').count()) === 0, 'a diagram that does not parse shows its text, leaving nothing behind')

  {
    const names = ['Positioning.md', 'Headline ideas.md']
    const pr = 'https://github.com/team/checkout/pull/142/files'
    const issue = 'https://github.com/team/checkout/issues/38#issuecomment-7'
    const body = `See Positioning.md and Headline ideas.md. Review ${pr} (${issue}).`
    for (const name of [...names, 'ideas.md']) await call('write_file', { board: shown, name, content: '# Test' })
    const res = await call('add_note', { board: shown, text: body })
    const note = res.text.match(/id ([\w-]+)/)[1]
    const card = page.locator(`.react-flow__node[data-id="${note}"] .idea`)
    const links = card.locator('button.note-ref')
    const github = card.locator('a.github-ref')
    check(await until(async () => (await github.allTextContents()).join('|') === 'PR #142|Issue #38'), 'GitHub links on post-its show compact PR and issue numbers')
    check(await github.evaluateAll((els, urls) => els.every((a, i) => a.href === urls[i] && a.target === '_blank' && !a.querySelector('svg')), [pr, issue]), 'GitHub links keep the file view and comment anchor and open in a new tab')
    check(await card.locator('p').textContent() === 'See Positioning.md and Headline ideas.md. Review PR #142 (Issue #38).', 'compact links preserve punctuation alongside board links')
    await card.evaluate(el => el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })))
    check(await card.locator('textarea').inputValue() === body, 'editing shows the original GitHub URLs')
    await card.locator('textarea').press('Escape')
    check(await until(async () => (await links.allTextContents()).join('|') === names.join('|')), 'whole board filenames take priority over shorter code links')
    for (const [i, name] of names.entries()) {
      await links.nth(i).evaluate(el => el.click())
      const target = diskNodes().find(n => n.type === 'file' && n.data.name === name)
      check(await until(async () => await page.locator(`.react-flow__node.selected[data-id="${target.id}"]`).count() === 1), 'a post-it jumps to ' + name)
    }
    const fileTabs = page.locator('.doc-tabs [role=tab]')
    check(await page.locator('.doc-panel').count() === 0, 'card links leave the panel closed')
    const openDocument = async name => {
      const file = diskNodes().find(n => n.type === 'file' && n.data.name === name)
      await page.locator(`.react-flow__node[data-id="${file.id}"] .file-card`).dispatchEvent('dblclick')
    }
    await openDocument(names[1])
    await links.first().evaluate(el => el.click())
    check(await fileTabs.count() === 1 && await fileTabs.first().textContent() === names[1], 'card links leave the current tab alone')
    await openDocument(names[0])
    check(await fileTabs.count() === 2, 'double-clicking a second card opens a second tab')
    const firstTab = await page.locator('.doc-tab').first().boundingBox()
    const secondTab = await page.locator('.doc-tab').last().boundingBox()
    await page.mouse.move(firstTab.x + 12, firstTab.y + 12)
    await page.mouse.down()
    await page.mouse.move(firstTab.x + 12 + secondTab.width * 0.8, firstTab.y + 110, { steps: 8 })
    const sliding = await page.locator('.doc-tab.is-sliding').boundingBox()
    check(sliding.y === firstTab.y && sliding.x > firstTab.x && await fileTabs.first().getAttribute('aria-selected') === 'true', 'the whole selected tab slides horizontally even outside the row')
    if (process.env.PELOTA_TAB_SHOTS) {
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        await page.locator('.doc-tab-bar').screenshot({ path: process.env.PELOTA_TAB_SHOTS + '-' + colorScheme + '.png' })
      }
      await page.emulateMedia({ colorScheme: null })
    }
    await page.mouse.up()
    check(await fileTabs.last().textContent() === names[1] && await fileTabs.last().getAttribute('aria-selected') === 'true', 'the dragged tab stays selected in its new position')
    await fileTabs.first().click()
    await fileTabs.first().press('Shift+ArrowRight')
    check(await fileTabs.last().textContent() === names[0] && await fileTabs.last().getAttribute('aria-selected') === 'true', 'Shift+Right moves the active tab')
    check(await page.locator('.doc-tab.is-current').evaluate(el => getComputedStyle(el).backgroundColor === 'rgba(0, 0, 0, 0)'), 'the active tab has no background at rest')
    const activePanel = page.locator('.doc-content:not([hidden])')
    await activePanel.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.keyboard.press('Meta+f')
    const word = activePanel.getByLabel('Find', { exact: true })
    await word.fill('Test')
    const sourceText = activePanel.locator('textarea.doc-editor')
    check(await sourceText.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)) === 'Test', 'Command F finds text from Markdown preview')
    await activePanel.getByLabel('Replacement').fill('Example')
    if (process.env.PELOTA_TAB_SHOTS) {
      for (const colorScheme of ['dark', 'light']) {
        await page.emulateMedia({ colorScheme })
        const panel = await page.locator('.doc-panel').boundingBox()
        await page.screenshot({ clip: { ...panel, height: 230 }, path: process.env.PELOTA_TAB_SHOTS + '-find-' + colorScheme + '.png' })
      }
      await page.emulateMedia({ colorScheme: null })
    }
    await activePanel.getByRole('button', { name: 'Find options' }).click()
    await activePanel.getByRole('button', { name: 'Replace All' }).click()
    check(await sourceText.inputValue() === '# Example', 'Replace edits the active Markdown source')
    await activePanel.getByLabel('Replacement').press('Meta+s')
    await activePanel.locator('.save-status', { hasText: 'Saved' }).waitFor()
    check(!(await fileTabs.last().textContent()).includes('•'), 'a saved board document clears the edit dot')
    await word.press('Escape')
    const savedFile = diskNodes().find(n => n.type === 'file' && n.data.name === names[0])
    check(readFileSync(join(diskBox(savedFile.parentId).data.folder, 'pelota', 'documents', names[0]), 'utf8') === '# Example', 'the saved document has the replacement on disk')
    const savedCard = page.locator(`.react-flow__node[data-id="${savedFile.id}"] .file-preview`)
    check(await until(async () => await savedCard.textContent() === 'Example'), 'the card reflects the saved replacement')
    await activePanel.getByRole('button', { name: 'Preview', exact: true }).click()
    await activePanel.locator('.doc-preview h1', { hasText: 'Example' }).waitFor()
    await activePanel.getByRole('button', { name: 'Source', exact: true }).click()
    await page.keyboard.press('Meta+w')
    await page.locator('.doc-tabs [role=tab]').nth(1).waitFor({ state: 'detached' })
    await openDocument(names[0])
    check(await until(async () => await sourceText.inputValue() === '# Example'), 'reopening the document reads the saved replacement')
    await sourceText.fill('# Test')
    await sourceText.press('Meta+f')
    await word.waitFor()
    await word.press('Escape')
    await page.keyboard.press('Meta+w')
    check(await until(() => fileTabs.count().then(n => n === 1)) && await fileTabs.first().textContent() === names[1], 'close tab returns to the kept document')
    await page.evaluate(() => window.dispatchEvent(new Event('pelota-close-tab', { cancelable: true })))
    await fileTabs.first().waitFor({ state: 'detached' })
    await card.dispatchEvent('dblclick')
    const edit = card.locator('textarea')
    await edit.fill('Open the plan')
    await edit.evaluate(el => el.setSelectionRange(9, 13))
    await edit.press('Meta+k')
    const input = page.getByLabel('Link destination')
    await input.fill('Headline ideas')
    await page.locator('.link-picker button', { hasText: 'Headline ideas.md' }).waitFor()
    await input.press('Enter')
    await edit.press('Escape')
    check(await until(async () => (await links.allTextContents()).join('|') === 'plan'), 'the card picker inserts a labeled link')
    await links.first().evaluate(el => el.click())
    const plan = diskNodes().find(n => n.type === 'file' && n.data.name === 'Headline ideas.md')
    check(await until(() => page.locator(`.react-flow__node.selected[data-id="${plan.id}"]`).count().then(c => c === 1)), 'the labeled link jumps to its card')
    const longText = 'Review the details before shipping.\n'.repeat(160) + 'Positioning.md'
    await card.dispatchEvent('dblclick')
    check(await edit.isVisible(), 'short post-its still open directly in edit mode')
    await edit.fill(longText)
    await edit.press('Escape')
    const compact = await card.boundingBox()
    const reader = page.locator('.expanded-note')
    const openReader = async () => {
      await card.dispatchEvent('dblclick')
      await reader.locator('p').waitFor()
    }
    await openReader()
    const expanded = await reader.boundingBox()
    check(Math.abs(expanded.width - compact.width) < 1 && expanded.height > compact.height, 'the reader extends the note vertically at its original width')
    check(await reader.locator('p').evaluate(el => el.scrollHeight > el.clientHeight && document.activeElement === el)
      && await reader.locator('footer').count() === 1, 'an overflowing post-it opens for reading with scrollable text and attribution')
    await reader.getByRole('button', { name: 'Positioning.md' }).click()
    const destination = diskNodes().find(n => n.type === 'file' && n.data.name === 'Positioning.md')
    check(await until(async () => !(await reader.count()) && await page.locator(`.react-flow__node.selected[data-id="${destination.id}"]`).count() === 1), 'a link below the cutoff goes to its card and closes the reader')
    await page.waitForTimeout(350)
    await openReader()
    await page.keyboard.press('Escape')
    check(await until(() => card.isVisible()), 'Escape closes the reader')
    await openReader()
    await page.keyboard.press('Enter')
    check(await reader.locator('textarea').inputValue() === longText, 'Enter edits the full text at the expanded size')
    await page.keyboard.press('Escape')
    await openReader()
    await reader.locator('p').click({ position: { x: 5, y: 6 } })
    check(await reader.locator('textarea').isVisible(), 'clicking expanded text edits it')
    await page.mouse.click(8, 110)
    check(await until(() => card.isVisible()) && await card.locator('p').textContent() === longText, 'clicking outside collapses the post-it without losing text')
    await page.waitForTimeout(350)
  }

  // 18. When saving fails, the message sits centered under the top bar and the agents are grayed out
  await page.route('**/api/patch', (r) => r.abort('connectionrefused'))
  // Following a post-it link may have moved the board's corner offscreen.
  const ob = await box(shown).boundingBox()
  await page.evaluate(({ x, y, width }) => {
    const view = window.primerView.getViewport()
    return window.primerView.setViewport({ ...view, x: view.x + 600 - x - width, y: view.y + 150 - y })
  }, ob)
  const visibleBox = await box(shown).boundingBox()
  await page.mouse.move(visibleBox.x + visibleBox.width - 120, visibleBox.y + 70)
  await page.keyboard.press('n')
  await page.waitForSelector('.idea textarea:focus')
  await page.keyboard.type('Saved later')
  await page.keyboard.press('Enter')
  await clickEmpty()
  const offMsg = page.locator('.offline')
  check(await until(() => offMsg.isVisible(), 8000), "when saving fails, the canvas says Pelota isn't running")
  const [ofr, tbr] = await Promise.all([offMsg.boundingBox(), page.locator('.topbar').boundingBox()])
  check(ofr && Math.abs(ofr.x + ofr.width / 2 - (tbr.x + tbr.width / 2)) < 2 && ofr.y > tbr.y + tbr.height && ofr.y < tbr.y + tbr.height + 24 && (await page.locator('.board-bar .offline').count()) === 0, 'centered right below the top bar, not inside it')
  // Only saving is cut off here, so the live stream reconnecting can clear the message for a moment: read both together, and wait
  await page.locator('.primer .folder-badge').first().click()
  check(await until(() => page.evaluate(() => !!document.querySelector('.offline') && !!document.querySelector('.board-agents:disabled')), 8000), 'agents cannot launch offline')
  await page.keyboard.press('Escape')
  await page.unroute('**/api/patch')
  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`)

  // Try a sample board: a tiny project with one task left on its board, ready for an agent.
  {
    await page.locator('.board-switch').click()
    await page.locator('.board-menu .board-new').click()
    await page.waitForSelector('input.board-name:focus')
    await page.keyboard.type('Try it')
    await page.keyboard.press('Enter')
    await page.reload() // a canvas name is saved as its field is left, so a reload right after keeps it
    check(await until(() => disk().boards.some((bd) => bd.name === 'Try it'), 3000), "a canvas's new name is saved at once, even with a reload right after")
    await page.locator('.board-empty .sample-link').click()
    const sampleBox = page.locator('.primer', { hasText: 'Tip calculator' })
    check(await until(() => sampleBox.count().then((c) => c === 1)), 'pressing it makes the sample board on the empty canvas')
    check(await until(async () => (await offCentre('Tip calculator')) < 4), 'centred in view')
    // ⌘-drag from inside a board draws a selection box (a plain drag there moves the board)
    {
      const at = await sampleBox.boundingBox()
      await page.keyboard.down('Meta')
      await page.mouse.move(at.x + 8, at.y + 56)
      await page.mouse.down()
      await page.mouse.move(at.x + 200, at.y + 150, { steps: 6 })
      await page.mouse.move(at.x + 24 + 160 + 16 + 160 + 12, at.y + 64 + 160 + 8, { steps: 6 })
      await page.mouse.up()
      await page.keyboard.up('Meta')
      const after = await sampleBox.boundingBox()
      check((await page.locator('.idea.is-selected').count()) === 2 && Math.abs(after.x - at.x) < 2 && Math.abs(after.y - at.y) < 2, '⌘-drag inside a board selects the cards in the box, and the board stays put')
      await page.keyboard.press('Escape')
      await page.mouse.click(at.x - 40, at.y + 100)
    }
    const SAMPLE = join(WORKSPACES, 'Tip calculator')
    check(spawnSync('git', ['check-ignore', '-q', 'pelota/.board.json'], { cwd: SAMPLE }).status === 0, 'the sample board starts with Share through Git off')
    check(await until(() => page.locator('.idea .idea-by', { hasText: 'Claude' }).count().then((c) => c >= 1)) && (await page.locator('.idea', { hasText: 'Keep it dependency-free' }).count()) === 1 && (await page.locator('.file-card', { hasText: 'Claude Code' }).count()) >= 1 && (await page.locator('.idea', { hasText: 'Next: add a default tip of 15%' }).count()) === 1 && (await page.locator('.idea').count()) === 2 && !existsSync(join(SAMPLE, 'pelota', 'images')), "with the person's post-it, Claude Code's next step (a number to change) and the conversation that left it")
    check(readFileSync(join(SAMPLE, 'pelota', '.gitignore'), 'utf8').split('\n').includes('conversations/'), 'the sample keeps conversations ignored when shared')
    // What to try is a banner above the sample board: closed with its ×, or once an agent is opened on the board
    const tip = page.locator('.sample-tip')
    check((await tip.count()) === 1 && (await tip.textContent()).includes('Double-click Claude’s post-it and change 15%') && !readdirSync(join(SAMPLE, 'pelota', 'notes')).some((f) => f.startsWith('try-')), 'the sample board says what to try in a banner, not a post-it')
    check((await tip.textContent()).includes('a tiny tip calculator in ~/Pelota/Tip calculator'), 'it names the project and its folder')
    const nextTip = page.locator('.idea', { hasText: 'default tip of 15%' })
    await nextTip.dblclick()
    const tipField = page.locator('.idea textarea')
    await tipField.fill((await tipField.inputValue()).replace('15%', '20%'))
    await tipField.press('Enter')
    check(await until(async () => !(await tip.innerText()).includes('15%')), 'the sample advances after editing the suggested percentage')
    // A signed card is history, not proof that the CLI exists on this machine.
    const tools = [{ id: 'claude-code', name: 'Claude Code', installed: false }, { id: 'codex', name: 'Codex', installed: false }, { id: 'opencode', name: 'OpenCode', installed: false }]
    await page.route('**/api/dock*', (r) => r.fulfill({ json: { agents: tools } }))
    const refocus = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    await refocus()
    check(await until(async () => (await tip.innerText()).includes('add your own post-it')), 'without installed agents the sample suggests a solo step')
    await showAgents('Tip calculator')
    check(await agentsMenu.locator('small').count() === 3 && !await agentsMenu.locator('[role=menuitemradio]').count(), 'all three install links remain discoverable without launch preferences')
    await page.keyboard.press('Escape')
    tools[1].installed = true
    await refocus()
    check(await until(async () => (await tip.innerText()).includes('Build the next step')), 'the edited sample offers a specific Terminal request')
    await showAgents('Tip calculator')
    check((await agentsMenu.locator(':scope > button').allTextContents()).join() === 'Claude CodeInstall ↗,CodexOpen,OpenCodeInstall ↗', 'on returning from Terminal the installed CLI is ready to open')
    await page.keyboard.press('Escape')
    await page.unroute('**/api/dock*')
    await refocus()
    await tip.locator('.sample-tip-close').click()
    await page.reload()
    await sampleBox.waitFor()
    check((await tip.count()) === 0, 'its × closes it for good')
    await page.evaluate(() => localStorage.removeItem('pelota.sampleTipClosed'))
    await page.reload()
    await sampleBox.waitFor()
    await tip.waitFor()
    await launchAgent('Claude Code', 'Tip calculator')
    check(await until(() => tip.count().then((c) => c === 0), 8000), 'and it goes once an agent is opened on the board')
    const tests = spawnSync('node', ['--test'], { cwd: SAMPLE, encoding: 'utf8' })
    const log = spawnSync('git', ['log', '--oneline'], { cwd: SAMPLE, encoding: 'utf8' })
    check(['AGENTS.md', 'tip.js', 'tip.test.js', 'package.json'].every((f) => existsSync(join(SAMPLE, f))) && tests.status === 0 && /pass 4/.test(tests.stdout) && log.stdout.trim().split('\n').length === 1, `its folder in ~/Pelota is a real project: its 4 tests pass and git has one commit${tests.status ? ` (${tests.stdout.slice(-300)})` : ''}`)
    const again = await page.evaluate(async () => (await fetch('/api/sample', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ canvas: window.primerStore.getState().boardId, x: 0, y: 0 }) })).json())
    check(again.existed && (await sampleBox.count()) === 1, 'asking again shows the same sample board instead of making another')
    // Agents: add_heading makes lanes, move_note puts a post-it at the bottom of one
    const sampleMeta = join(SAMPLE, 'pelota', '.board.json')
    const heads = () => JSON.parse(readFileSync(sampleMeta, 'utf8')).headings ?? {}
    const todo = await call('add_heading', { board: 'Tip calculator', text: 'Todo' })
    const done = await call('add_heading', { board: 'Tip calculator', text: 'Done' })
    const same = await call('add_heading', { board: 'Tip calculator', text: 'done' })
    const [ht, hd] = ['Todo', 'Done'].map((t) => Object.values(heads()).find((h) => h.text === t))
    check(!todo.error && !done.error && same.text.includes('already has') && ht && hd && hd.y === ht.y && hd.x > ht.x, 'an agent adds headings side by side, as lanes, and reuses one with the same text')
    const noteId = /Rounding is in[^\n]*\[id ([^,\]]+)/.exec((await call('get_board', { board: 'Tip calculator' })).text)?.[1]
    const moved2 = await call('move_note', { id: noteId, heading: 'done' })
    const sampleCanvas = disk().boards.find((bd) => bd.nodes.some((n) => n.id === noteId))
    const movedNote = sampleCanvas?.nodes.find((n) => n.id === noteId)
    check(!moved2.error && movedNote?.position.x === hd.x && movedNote.position.y > hd.y, 'move_note puts a post-it at the top of an empty section')
    const doneSection = (await call('get_board', { board: 'Tip calculator' })).text.split('### Done')[1]?.split('\n### ')[0] ?? ''
    check(doneSection.includes(noteId), 'and get_board lists it under that heading')
    check(await until(() => page.locator('.heading h3', { hasText: 'Done' }).count().then((c) => c === 1)), 'headings an agent adds show on the canvas')
    const wrong = await call('move_note', { id: noteId, heading: 'Shipped' })
    check(wrong.error && wrong.text.includes('"Todo"') && wrong.text.includes('"Done"'), "a heading that isn't there says which ones are")
    // add_note takes the heading, so a new post-it lands in its section in one step
    const laned = await call('add_note', { board: 'Tip calculator', text: 'Lane test: straight under Todo', heading: 'todo' })
    const lanedId = /\(id ([\w-]+)\)/.exec(laned.text)?.[1]
    const lanedNote = disk().boards.flatMap((bd) => bd.nodes).find((n) => n.id === lanedId)
    check(!laned.error && laned.text.includes('under "Todo"') && lanedNote?.position.x === ht.x && lanedNote.position.y > ht.y, 'add_note with a heading puts the post-it under it, in one step')
    const todoSection = (await call('get_board', { board: 'Tip calculator' })).text.split('### Todo')[1]?.split('\n### ')[0] ?? ''
    const lanedWrong = await call('add_note', { board: 'Tip calculator', text: 'Lane test: nowhere', heading: 'Shipped' })
    check(todoSection.includes(lanedId) && lanedWrong.error && !(await call('get_board', { board: 'Tip calculator' })).text.includes('Lane test: nowhere'), "and get_board lists it there; a heading that isn't there adds nothing")
    await call('remove_note', { id: lanedId })
    // Where agent-added cards go (server/place.ts): beside their own kind, filling the board's height before it grows
    {
      const { place } = await import('../server/place.ts')
      const pb = { id: 'pb', type: 'primer', position: { x: 0, y: 0 }, width: 760, height: 620, data: {} }
      const pboard = { id: 'pc', name: 'c', nodes: [pb] }
      const put = (n, h) => {
        const placed = place(pboard, 'pb', { id: `p${pboard.nodes.length}`, position: { x: 0, y: 0 }, ...n }, h)
        pboard.nodes.push(placed)
        return placed.position
      }
      const pnote = () => put({ type: 'idea', data: { text: 't' } })
      const pconv = () => put({ type: 'file', width: 200, height: 132, data: { kind: 'conversation', name: 'c.md' } })
      put({ type: 'file', width: 200, height: 132, data: { kind: 'text', guide: true, name: 'AGENTS.md' } })
      const ns = [1, 2, 3, 4].map(pnote)
      check(
        ns[1].x === ns[0].x && ns[1].y === ns[0].y + 176 && ns[2].x === ns[0].x && ns[2].y === ns[1].y + 176 && ns[3].y === ns[0].y && ns[3].x === ns[0].x + 176 && pb.height === 620,
        "an agent's post-its go one under another, then start a new column beside them at the top, without growing the board",
      )
      const cs = [pconv(), pnote(), pconv()]
      check(Math.abs(cs[2].x - cs[0].x) <= 216 && Math.abs(cs[2].y - cs[0].y) <= 148 && cs[1].x === ns[3].x && cs[1].y === ns[3].y + 176, 'a new card goes beside its own kind: a conversation by the conversations, a post-it by the post-its')
      pboard.nodes.push({ id: 'ph', type: 'heading', parentId: 'pb', position: { x: 2000, y: 64 }, width: 160, height: 32, data: { text: 'Conversations' } })
      const homed = pconv()
      check(homed.x === 2000 && homed.y > 64, 'on a board with a Conversations heading, a new conversation goes under it')
    }
    {
      const { place } = await import('../server/place.ts')
      const { headingOf } = await import('../src/model.ts')
      const box = { id: 'b', type: 'primer', position: { x: 0, y: 0 }, width: 600, height: 600 }
      const head = { id: 'done', parentId: 'b', type: 'heading', position: { x: 24, y: 64 }, width: 98, height: 32, data: { text: 'Done' } }
      const held = { id: 'held', parentId: 'b', type: 'idea', position: { x: 24, y: 104 }, data: { pinned: true } }
      const board = { nodes: [box, head, held] }
      const note = { id: 'new', type: 'idea', position: { x: 0, y: 0 }, data: {} }
      const loose = place(board, 'b', note)
      check(!headingOf([head], loose, 160) && loose.position.x === 200 && box.width === 600, 'a loose post-it never joins Done just because its column has room')
      const assigned = place(board, 'b', note, head)
      check(assigned.position.x === 24 && assigned.position.y === 280, 'explicit placement still follows the pinned post-it in Done')
      const docs = { ...head, id: 'docs', data: { text: 'Documents' } }
      const pinned = { ...held, position: { x: 200, y: 104 } }
      board.nodes = [box, docs, pinned]
      const doc = place(board, 'b', { ...note, type: 'file', data: { kind: 'text' } })
      check(doc.position.x === 24 && doc.position.y === 280 && pinned.position.y === 104, 'a wide document clears a pinned card in the adjacent column')
      board.nodes = [box, { ...held, position: { x: 360, y: 360 } }]
      box.width = 544
      box.height = 544
      const gap = place(board, 'b', note)
      check(gap.position.x === 360 && gap.position.y === 184, 'the gap above a related card is available before starting a separate group')
    }
    {
      const { addNote, moveNote } = await import('../server/ops.ts')
      const { headingOf } = await import('../src/model.ts')
      const { place } = await import('../server/place.ts')
      const { writeSelection } = await import('../server/selection.ts')
      const box = { id: 'test-placement', type: 'primer', position: { x: 0, y: 0 }, width: 900, height: 720, data: { title: 'Placement' } }
      const card = (id, type, x, y, data) => ({ id, type, parentId: box.id, position: { x, y }, data })
      const todo = card('todo', 'heading', 24, 64, { text: 'Todo' })
      const done = card('done', 'heading', 24, 300, { text: 'Done' })
      const held = card('held', 'idea', 24, 104, { text: 'Stay', pinned: true })
      const loose = card('loose', 'idea', 710, 64, { text: 'Move' })
      const board = { nodes: [box, todo, done, held, loose] }
      const state = { boards: [board] }
      const initial = JSON.stringify(board)
      for (const [label, action] of [
        ['add', () => addNote(state, box.id, 'New', 'Codex', 'Todo')],
        ['move', () => moveNote(state, loose.id, 'Todo')],
      ]) {
        let message = ''
        try { action() } catch (e) { message = e.message }
        check(message.includes('No room under “Todo”') && JSON.stringify(board) === initial, 'a full Todo blocks ' + label + ' without spilling into Done or disturbing cards')
      }
      done.position.y = 476
      held.position.y = 280
      addNote(state, box.id, 'New', 'Codex', 'Todo')
      const added = board.nodes.at(-1)
      check(added.position.y === 104 && headingOf([todo, done], added, 160) === todo && held.position.y === 280, 'a blocked section uses an earlier gap above a pin')
      todo.data.text = 'Documents'
      const doc = place(board, box.id, card('doc', 'file', 0, 0, { kind: 'text' }))
      check(!headingOf([todo, done], doc, 200), 'a full automatic section leaves an incoming document loose')
      const image = { ...card('shot', 'file', 240, 104, { kind: 'image' }), width: 200, height: 132 }
      board.nodes = [box, todo, image, loose]
      const selectionPath = join(HOME, 'selection.json')
      const previous = existsSync(selectionPath) ? readFileSync(selectionPath) : null
      try {
        writeSelection(box.id, [image.id])
        const add = (text, heading) => {
          addNote(state, box.id, text, 'Codex', heading, image.id)
          return board.nodes.at(-1)
        }
        const related = add('Image decision')
        check(related.position.x === 456 && related.position.y === 104, 'a related note sits beside the selected screenshot')
        const assigned = add('Explicit', 'Documents')
        check(assigned.position.x === 24, 'a requested heading wins over the selected screenshot')
        const sketch = { ...image, type: 'drawing', data: { paths: [] } }
        board.nodes = [box, sketch, related, loose]
        const second = add('Sketch decision')
        check(second.position.x === 240 && second.position.y === 252 && box.width === 900 && box.height === 720, 'a sketch with no room on the right uses the gap below without resizing')
        board.nodes = [box, image, loose]
        writeSelection('another-board', [image.id])
        check(add('Unrelated').position.x === loose.position.x, 'a stale reference on another board falls back to normal placement')
      } finally {
        if (previous) writeFileSync(selectionPath, previous)
        else writeSelection(null, [])
      }
    }
    // Replay the mix from the 20-session project, starting at the default board size.
    {
      const { place, estimateSize } = await import('../server/place.ts')
      const makeBox = (id, x) => ({ id, type: 'primer', position: { x, y: 0 }, width: 420, height: 260, data: {} })
      const board = { nodes: [makeBox('project', 0)] }
      const add = (kind) => {
        const card = kind === 'note' ? { type: 'idea', data: { text: 't' } }
          : { type: 'file', data: { kind: kind === 'guide' ? 'text' : kind, guide: kind === 'guide' } }
        const placed = place(board, 'project', { ...card, id: String(board.nodes.length), position: { x: 0, y: 0 } })
        board.nodes.push(placed)
        return placed
      }
      const box = board.nodes[0]
      add('guide')
      const pinned = add('note')
      pinned.data.pinned = true
      const original = { ...pinned.position }
      add('note')
      add('note')
      for (let i = 0; i < 10; i++) {
        add('conversation')
        if (i < 3) add('note')
      }
      const cards = board.nodes.slice(1).map((n) => ({ ...n.position, ...estimateSize(n) }))
      check(box.width > 420 && box.width < 1200 && box.height < 1000, 'six notes and ten conversations grow across the board without a long vertical strip')
      check(cards.every((r, i) => r.x + r.w <= box.width && r.y + r.h <= box.height && cards.slice(i + 1).every((s) =>
        r.x + r.w <= s.x || s.x + s.w <= r.x || r.y + r.h <= s.y || s.y + s.h <= r.y)), 'every incoming card fits without overlap')
      check(pinned.position.x === original.x && pinned.position.y === original.y, 'incoming cards leave the pinned note in place')
      board.nodes = [makeBox('project', 0), makeBox('neighbour', 500)]
      for (let i = 0; i < 8; i++) add('conversation')
      check(board.nodes[0].width <= 500, 'growth turns downward before crossing a board on the right')
    }
    // ⌘Z undoes the person's last step and keeps what an agent did since
    const todoAt = () => Object.values(heads()).find((h) => h.text === 'Todo')
    const t0 = { ...todoAt() }
    const tb = await page.locator('.heading', { hasText: 'Todo' }).boundingBox()
    await page.mouse.move(tb.x + 10, tb.y + 16)
    await page.mouse.down()
    await page.mouse.move(tb.x + 10, tb.y + 76, { steps: 8 })
    await page.mouse.up()
    await until(() => todoAt().y > t0.y)
    const added = await call('add_note', { board: 'Tip calculator', text: 'Added by an agent meanwhile' })
    await until(() => page.locator('.idea', { hasText: 'Added by an agent meanwhile' }).count().then((c) => c === 1))
    await page.keyboard.press('Meta+z')
    check(
      !added.error && (await until(() => todoAt().y === t0.y)) && (await page.waitForTimeout(800), (await page.locator('.idea', { hasText: 'Added by an agent meanwhile' }).count()) === 1),
      "⌘Z undoes the person's last step and keeps an agent's post-it added since",
    )
    await page.keyboard.press('Meta+Shift+z')
    check(await until(() => todoAt().y > t0.y && page.locator('.idea', { hasText: 'Added by an agent meanwhile' }).count().then((c) => c === 1)), 'redo replays the move and preserves the agent addition')
    await page.locator('.board-switch').click()
    await page.locator('.board-menu .board-new').click()
    await page.waitForSelector('input.board-name:focus')
    await page.keyboard.type('Another sample')
    await page.keyboard.press('Enter')
    await page.locator('.board-empty .sample-link').click()
    const second = join(WORKSPACES, 'Tip calculator 2')
    check(await until(() => page.locator('.primer-title', { hasText: 'Tip calculator 2' }).isVisible()) &&
      existsSync(join(second, 'tip.js')) && existsSync(join(SAMPLE, 'tip.js')) &&
      (await page.locator('.idea').count()) === 2, 'a new canvas gets its own fresh sample project')
    await page.locator('.board-switch').click()
    await page.locator('.board-menu button', { hasText: 'Try it' }).click()
    await page.locator('.idea', { hasText: 'Added by an agent meanwhile' }).waitFor()
    // A board in ~/Pelota goes to the Trash whole when it's deleted
    await sampleBox.locator('.primer-title').click()
    await page.keyboard.press('Backspace')
    check(
      (await until(() => !existsSync(SAMPLE) && existsSync(join(TRASH, 'Tip calculator', 'tip.js')))) && (await page.locator('.toast', { hasText: 'its folder is in the Trash' }).count()) === 1,
      'deleting a board Pelota made moves its whole folder in ~/Pelota to the Trash',
    )
    // The other way: a board's folder deleted in Finder (moved to the Trash) takes the board with it
    const madeIt = await call('create_board', { title: 'Deleted in Finder', canvas: 'Try it' })
    const noted = await call('add_note', { board: 'Deleted in Finder', text: 'Soon in the Trash' })
    const findGone = () => disk().boards.flatMap((bd) => bd.nodes).find((n) => n.type === 'primer' && n.data.title === 'Deleted in Finder')
    if (!(await until(() => !!findGone(), 8000))) console.log('DEBUG no "Deleted in Finder" board:', madeIt.text, '|', noted.text, '|', disk().boards.map((bd) => `${bd.name}: ${bd.nodes.filter((n) => n.type === 'primer').map((n) => n.data.title).join(', ')}`).join(' / '))
    const finderGone = findGone()
    await until(() => page.locator('.primer', { hasText: 'Deleted in Finder' }).count().then((c) => c === 1))
    await call('add_note', { board: 'Deleted in Finder', text: 'One more' }) // the board grows, so the canvas saves it
    renameSync(finderGone.data.folder, join(TRASH, 'Deleted in Finder'))
    check(await until(() => !disk().boards.flatMap((bd) => bd.nodes).some((n) => n.id === finderGone.id), 5000), "a board whose ~/Pelota folder is moved to the Trash in Finder goes too, at once")
    const leftCanvas = await until(() => page.locator('.primer', { hasText: 'Deleted in Finder' }).count().then((c) => c === 0))
    if (!leftCanvas) {
      const f = finderGone.data.folder
      console.log('DEBUG folder', existsSync(f) ? execFileSync('find', [f]).toString().slice(0, 800) : 'none')
      console.log('DEBUG cache', JSON.stringify(JSON.parse(readFileSync(join(HOME, 'cache.json'), 'utf8')).boards))
      console.log('DEBUG index', JSON.stringify(JSON.parse(readFileSync(FILE, 'utf8')).canvases.map((c) => c.boxes.map((e) => [e.id.slice(0, 8), e.folder.split('/').pop()]))))
      console.log('DEBUG canvas', await page.evaluate(() => JSON.stringify(window.primerStore.getState().nodes.filter((n) => n.type === 'primer').map((n) => [n.id.slice(0, 8), n.data.title]))), finderGone.id.slice(0, 8))
    }
    check(leftCanvas, 'and leaves the canvas')
    check(await until(() => page.locator('.toast', { hasText: 'is gone' }).count().then((c) => c === 1)), 'saying why')
    check(!existsSync(finderGone.data.folder), "and its folder isn't made again")
    // Git: the folder menu says where the board stands, and one switch keeps it out without touching the project's .gitignore
    {
      const INGIT = join(HOME, 'code', 'in-git')
      mkdirSync(INGIT, { recursive: true })
      spawnSync('git', ['init', '-q'], { cwd: INGIT })
      await call('create_board', { title: 'Git project', canvas: 'Try it' })
      const freshBoard = page.locator('.primer', { hasText: 'Git project' })
      await freshBoard.locator('button', { hasText: 'Keep in ~/Pelota' }).click()
      const freshBadge = freshBoard.locator('.folder-badge')
      await freshBadge.click()
      const disabledShare = page.locator('.folder-menu .git-switch:disabled[aria-checked="false"]')
      check(await until(() => disabledShare.filter({ hasText: 'Choose a Git project folder' }).count().then(c => c === 1)), 'a new board shows how to enable Git sharing')
      await freshBadge.click()
      await page.locator('.folder-menu').waitFor({ state: 'hidden' })
      const gitRequest = /\/api\/git\?/
      await page.route(gitRequest, route => route.fulfill({ json: { state: 'error' } }))
      await freshBadge.click()
      check(await until(() => disabledShare.filter({ hasText: 'Couldn’t check Git' }).count().then(c => c === 1)), 'a Git check failure has its own disabled hint')
      await page.unroute(gitRequest)
      await freshBadge.click()
      await page.mouse.move(1, 1)
      await call('link_folder', { board: 'Git project', folder: INGIT })
      await until(() => existsSync(join(INGIT, 'pelota', '.board.json')))
      const gitBox = page.locator('.primer', { hasText: 'Git project' })
      await until(() => gitBox.count().then((c) => c === 1))
      const menu = page.locator('.folder-menu')
      const status = () => spawnSync('git', ['status', '--short', '--untracked-files=all'], { cwd: INGIT, encoding: 'utf8' }).stdout
      await until(async () => await freshBadge.getAttribute('aria-description') === INGIT)
      await gitBox.locator('.folder-badge').hover()
      check(await until(() => page.locator('.tip.is-floating', { hasText: 'Board options' }).filter({ hasText: INGIT }).count().then((c) => c === 1)), "hovering a board's folder shows its path and that there are options behind it")
      // The menu opens whole: the switch is in it the moment it appears, not a moment later
      await page.evaluate(() => {
        window.__gitFirst = null
        new MutationObserver(() => {
          const m = document.querySelector('.folder-menu')
          if (m && window.__gitFirst === null) window.__gitFirst = !!m.querySelector('.git-switch')
        }).observe(document.body, { childList: true, subtree: true })
      })
      await gitBox.locator('.folder-badge').click()
      await until(() => menu.count().then((c) => c === 1))
      check((await gitBox.getByRole('button', { name: 'Board options' }).locator('svg circle').count()) === 3 &&
        (await menu.locator(':scope > [role="menuitem"], :scope > div > .board-agents').allTextContents()).map((t) => t.trim()).join('|') === 'Agents|Open in Editor|Show in Finder|Change folder…|Add MCP server…' &&
        await menu.getByRole('separator').count() === 0, 'board options uses the three dots and groups folder actions above Git sharing')
      check(await page.evaluate(() => window.__gitFirst === true), 'the folder menu opens with its git switch already there')
      check(
        (await until(() => menu.locator('.git-switch[aria-checked="false"]').count().then((c) => c === 1))) &&
          (await menu.locator('.git-note', { hasText: 'Git ignores this board on this Mac' }).count()) === 1 &&
          (await menu.locator('.git-switch-label').innerText()) === 'Share through Git' &&
          !status().includes('pelota/') &&
          readFileSync(join(INGIT, '.git', 'info', 'exclude'), 'utf8').split('\n').includes('/pelota/') &&
          !existsSync(join(INGIT, '.gitignore')),
        "a board new to a git project starts out of git: hidden on this Mac, the project's .gitignore left alone",
      )
      check(await menu.evaluate((e, path) => e.getBoundingClientRect().width === 264 && !e.textContent.includes(path), INGIT) &&
        await page.locator('.tip.is-floating', { hasText: INGIT }).count() === 0, 'the fixed-width menu leaves the path in the closed badge tooltip')
      await menu.locator('.git-switch[aria-checked="false"]').click()
      check((await until(() => menu.locator('.git-note', { hasText: 'Commit and push pelota/ to share' }).count().then((c) => c === 1))) && status().includes('pelota/'), 'turning on Share through Git makes the board available to stage')
      mkdirSync(join(INGIT, 'pelota/conversations'), { recursive: true })
      writeFileSync(join(INGIT, 'pelota/conversations/private.md'), 'Private session')
      check(!status().includes('private.md') && !execFileSync('git', ['ls-files', 'pelota'], { cwd: INGIT }).length, 'enabling sharing ignores conversations by default and stages nothing')
      await menu.locator('.git-switch[aria-checked="true"]').click()
      check((await until(() => menu.locator('.git-note', { hasText: 'Git ignores this board on this Mac' }).count().then((c) => c === 1))) && !status().includes('pelota/'), 'and switching it off hides it again')
      await menu.locator('.git-switch[aria-checked="false"]').click()
      await until(() => menu.locator('.git-switch[aria-checked="true"]').count().then((c) => c === 1))
      // A rule typed by hand into the same file (`pelota/`, no leading slash) is the same state, and Allow removes it too
      appendFileSync(join(INGIT, '.git', 'info', 'exclude'), 'pelota/\n')
      if (await menu.count()) await gitBox.locator('.folder-badge').click()
      await until(() => menu.count().then((c) => c === 0))
      await gitBox.locator('.folder-badge').click()
      await until(() => menu.locator('.git-switch[aria-checked="false"]').count().then((c) => c === 1))
      await menu.locator('.git-switch[aria-checked="false"]').click()
      check(
        (await until(() => menu.locator('.git-note', { hasText: 'Commit and push pelota/ to share' }).count().then((c) => c === 1))) && status().includes('pelota/') && !readFileSync(join(INGIT, '.git', 'info', 'exclude'), 'utf8').split('\n').includes('pelota/'),
        'switching it on also removes an exclude rule for the board that was typed by hand',
      )
      spawnSync('git', ['add', 'pelota'], { cwd: INGIT })
      // Close the menu and open it again: the state is asked for each time it opens
      if (await menu.count()) await gitBox.locator('.folder-badge').click()
      await until(() => menu.count().then((c) => c === 0))
      await gitBox.locator('.folder-badge').click()
      const inGit = await until(() => menu.locator('.git-note', { hasText: 'Board files are staged or tracked' }).count().then((c) => c === 1))
      if (!inGit) console.log('DEBUG git menu', await menu.count(), JSON.stringify(await menu.allInnerTexts()), spawnSync('git', ['ls-files'], { cwd: INGIT, encoding: 'utf8' }).stdout)
      check(
        inGit && (await menu.locator('.git-switch:disabled[aria-checked="true"]').count()) === 1,
        'a board that is committed or staged says so, and its switch is on and can\'t be moved',
      )
      if (await menu.count()) await gitBox.locator('.folder-badge').click()
      // Pelota never stages anything itself: only what the test added is in the index
      check(!spawnSync('git', ['log', '--oneline'], { cwd: INGIT, encoding: 'utf8' }).stdout.trim(), 'and Pelota never commits the board itself')
    }
    // A project folder moved elsewhere: the board follows it (found by name, with its board inside)
    const MOVING = join(HOME, 'code', 'moving')
    const MOVED = join(HOME, 'elsewhere', 'moving')
    mkdirSync(MOVING, { recursive: true })
    await call('create_board', { title: 'Moving project', canvas: 'Try it' })
    await call('link_folder', { board: 'Moving project', folder: MOVING })
    await until(() => existsSync(join(MOVING, 'pelota', '.board.json')))
    const mid = disk().boards.flatMap((bd) => bd.nodes).find((n) => n.type === 'primer' && n.data.folder === MOVING).id
    renameSync(MOVING, MOVED)
    const followed = await until(() => disk().boards.flatMap((bd) => bd.nodes).find((n) => n.id === mid)?.data.folder === MOVED, 8000)
    const traceTail = () => (existsSync(join(HOME, 'trace.log')) ? readFileSync(join(HOME, 'trace.log'), 'utf8').split('\n').slice(-14).join('\n') : 'no trace')
    if (!followed) console.log('DEBUG follow', new Date().toISOString(), JSON.stringify(disk().boards.flatMap((bd) => bd.nodes).find((n) => n.id === mid)?.data), '\n' + traceTail())
    check(followed, "a project folder moved elsewhere: its board follows it")
    // Moved to the Trash (deleted): found nowhere, so the board goes, at once
    renameSync(MOVED, join(TRASH, 'moving'))
    const midGone = await until(() => !disk().boards.flatMap((bd) => bd.nodes).some((n) => n.id === mid), 20000)
    if (!midGone) console.log('DEBUG trace', new Date().toISOString(), '\n' + traceTail())
    if (!midGone) console.log('DEBUG mid', JSON.stringify(disk().boards.flatMap((bd) => bd.nodes).find((n) => n.id === mid)?.data), JSON.stringify(JSON.parse(readFileSync(join(HOME, 'refs.json'), 'utf8'))[mid]))
    check(midGone, 'a project folder deleted in Finder takes its board along')
    check(await until(() => page.locator('.toast', { hasText: 'is gone' }).count().then((c) => c === 1)), 'saying so')
    // Renamed and moved at once (no name to search by): followed by the folder's identity
    {
      const R = join(HOME, 'code', 'rename-me')
      mkdirSync(R, { recursive: true })
      await call('create_board', { title: 'Rename and move', canvas: 'Try it' })
      await call('link_folder', { board: 'Rename and move', folder: R })
      await call('add_note', { board: 'Rename and move', text: 'Still here after the move' })
      const rid = disk().boards.flatMap((bd) => bd.nodes).find((n) => n.type === 'primer' && n.data.folder === R).id
      check(JSON.parse(readFileSync(join(HOME, 'refs.json'), 'utf8'))[rid]?.folder === R, 'linking records the project identity before Finder can move it')
      const R2 = join(HOME, 'elsewhere', 'renamed and moved')
      renameSync(R, R2)
      check(
        (await until(() => disk().boards.flatMap((bd) => bd.nodes).find((n) => n.id === rid)?.data.folder === R2, 8000)) && disk().boards.flatMap((bd) => bd.nodes).some((n) => n.parentId === rid && n.data.text?.includes('Still here')),
        'a project folder renamed and moved in Finder: its board follows, with its cards',
      )
      // A ~/Pelota folder renamed in Finder: the board follows and takes the new name (not renamed back)
      await call('create_board', { title: 'Old name', canvas: 'Try it' })
      const W = join(WORKSPACES, 'Old name')
      const wid = disk().boards.flatMap((bd) => bd.nodes).find((n) => n.type === 'primer' && n.data.folder === W).id
      const reference = () => JSON.parse(readFileSync(join(HOME, 'refs.json'), 'utf8'))[wid]
      const renamed = join(WORKSPACES, 'New name')
      const workspace = () => disk().boards.flatMap((bd) => bd.nodes).find((n) => n.id === wid)?.data
      const ready = await until(() => reference()?.folder === W, 8000)
      renameSync(W, renamed)
      const followed = await until(() => {
        const board = workspace()
        return board?.folder === renamed && board.title === 'New name'
      }, 8000)
      if (followed) await new Promise((r) => setTimeout(r, 1500))
      const stable = followed && existsSync(renamed) && !existsSync(W)
      if (!stable) console.log('Workspace rename', { ready, followed, oldExists: existsSync(W), newExists: existsSync(renamed), ref: reference(), board: workspace() }, traceTail())
      check(stable, 'a ~/Pelota folder renamed in Finder: its board follows and takes the new name')
    }
    // Only its pelota/ deleted (the project stays): the board goes, and pelota/ isn't made again;
    // unless git tracks pelota/ there (a branch without it may be checked out)
    for (const git of [false, true]) {
      const P = join(HOME, 'code', git ? 'tracked-board' : 'untracked-board')
      mkdirSync(P, { recursive: true })
      const remote = join(HOME, 'shared.git')
      if (git) {
        execFileSync('git', ['init', '-q', '--bare', remote])
        execFileSync('git', ['clone', '-q', remote, P], { stdio: 'pipe' })
      }
      writeFileSync(join(P, 'README.md'), '# Project\n')
      const title = git ? 'Tracked board' : 'Untracked board'
      await call('create_board', { title, canvas: 'Try it' })
      await call('link_folder', { board: title, folder: P })
      const id = disk().boards.flatMap((bd) => bd.nodes).find((n) => n.type === 'primer' && n.data.folder === P).id
      await call('add_note', { board: id, text: 'A note to lose' })
      if (git) {
        const run = (...args) => execFileSync('git', args, { cwd: P })
        run('config', 'user.email', 'me@example.test')
        run('config', 'user.name', 'Me')
        const shared = join(P, 'pelota/notes/shared.md')
        writeFileSync(shared, 'Shared navigation')
        mkdirSync(join(P, 'pelota/documents'), { recursive: true })
        writeFileSync(join(P, 'pelota/documents/Layout.md'), 'Shared layout')
        mkdirSync(join(P, 'pelota/sketches'), { recursive: true })
        writeFileSync(join(P, 'pelota/sketches/navigation.svg'), '<svg data-pelota-sketch="1" width="96" height="80"><path d="M1 1 L40 40"/></svg>')
        await page.evaluate(async box => (await import('/src/sync.ts')).keepOutOfGit(box, false), id)
        run('add', 'pelota')
        run('commit', '-qm', 'shared', '--author=Sarah Lee <sarah@example.test>')
        const own = join(P, 'pelota/notes/mine.md')
        writeFileSync(own, 'My local contribution')
        run('add', own)
        run('commit', '-qm', 'mine')
        const footer = text => page.locator('.idea', { hasText: text }).locator('.idea-by')
        const credited = (text, label) => footer(text).allTextContents().then(labels => labels.length === 1 && labels[0] === label)
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        check(await until(() => credited('Shared navigation', 'Sarah Lee'), 8000), 'a shared post-it names the Git author')
        check(await page.locator('.idea', { hasText: 'Shared navigation' }).locator('.card-author .avatar').count() === 0, 'a teammate is credited by name alone')
        check(await until(() => credited('A note to lose', 'Sarah · Claude')), 'a Git contributor appears alongside the agent signature')
        check(await until(() => credited('My local contribution', 'You')), 'a local commit still says You')
        const signed = page.locator('.idea', { hasText: 'A note to lose' })
        const tip = page.locator('.tip.is-floating')
        const hover = locator => locator.evaluate(el => el.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })))
        const leave = locator => locator.evaluate(el => el.dispatchEvent(new PointerEvent('pointerout', { bubbles: true })))
        await hover(signed.locator('.idea-by'))
        check(await until(() => tip.filter({ hasText: 'Sarah Lee' }).count().then(c => c === 1)), 'hovering a post-it name shows the full Git author')
        await leave(signed.locator('.idea-by'))
        await hover(signed.locator('.idea-at'))
        check(await until(() => tip.allTextContents().then(t => t.length === 1 && /\d+:\d+/.test(t[0]))), 'the timestamp has its own date tooltip')
        await leave(signed.locator('.idea-at'))
        const documentCard = page.locator('.file-card', { hasText: 'Shared layout' })
        check(await until(() => documentCard.locator('.idea-by').allTextContents().then(t => t[0] === 'Sarah Lee')), 'a tracked document shows its Git author')
        await hover(documentCard.locator('.idea-by'))
        check(await until(() => tip.filter({ hasText: 'Sarah Lee' }).count().then(c => c === 1)), 'a file card has the same author tooltip')
        await leave(documentCard.locator('.idea-by'))
        await hover(documentCard.locator('.idea-at'))
        check(await until(() => tip.allTextContents().then(t => t.length === 1 && /\d+:\d+/.test(t[0]))), 'a file card has a separate date tooltip')
        await leave(documentCard.locator('.idea-at'))
        if (process.env.PELOTA_CREDIT_SHOTS) {
          for (const colorScheme of ['dark', 'light']) {
            await page.emulateMedia({ colorScheme })
            await page.waitForTimeout(300)
            await signed.screenshot({ path: process.env.PELOTA_CREDIT_SHOTS + '-' + colorScheme + '.png' })
          }
        }
        // A teammate pulls the sketch, revises a note and adds an agent-signed decision.
        const peer = join(HOME, 'peer')
        run('push', '-q', 'origin', 'HEAD')
        run('clone', '-q', remote, peer)
        const other = (...args) => execFileSync('git', args, { cwd: peer })
        other('config', 'user.email', 'james@example.test')
        other('config', 'user.name', 'James Park')
        const sketch = 'pelota/sketches/navigation.svg'
        check(readFileSync(join(peer, sketch), 'utf8').includes('M1 1'), 'the shared sketch reaches the second clone')
        const placed = () => disk().boards.flatMap(b => b.nodes).filter(n => n.parentId === id).map(n => [n.id, n.position])
        const beforePull = placed()
        await page.evaluate(boxId => window.primerStore.getState().markSeen(boxId), id)
        writeFileSync(join(peer, 'pelota/notes/shared.md'), 'Use a side rail')
        writeFileSync(join(peer, 'pelota/notes/decision.md'), '---\nby: Claude Code\n---\nKeep labels visible')
        writeFileSync(join(peer, 'pelota/documents/Layout.md'), 'Navigation layout')
        writeFileSync(join(peer, sketch), readFileSync(join(peer, sketch), 'utf8').replace('M1 1', 'M2 2'))
        other('add', 'pelota')
        other('commit', '-qm', 'Revise navigation')
        other('push', '-q', 'origin', 'HEAD')
        run('pull', '-q', '--ff-only')
        check(await until(() => credited('Use a side rail', 'James Park'), 8000), 'a fast-forward pull updates attribution without a reload')
        const afterPull = new Map(placed())
        check(beforePull.every(([key, pos]) => pos.x === afterPull.get(key)?.x && pos.y === afterPull.get(key)?.y), 'existing cards keep their positions through the pull')
        const book = page.locator(`.react-flow__node[data-id="${id}"] [data-kind="changes"]`)
        await book.evaluate(el => el.click())
        const changes = page.locator('.card-list.is-changes')
        const row = text => changes.locator('.archived-note', { hasText: text })
        const listed = (text, label) => row(text).locator('.archived-meta').allTextContents().then(t => t[0]?.includes(label))
        check(await until(() => listed('Use a side rail', 'James Park · changed')) &&
          (await row('Use a side rail').locator('.previous-note').allTextContents())[0] === 'Was “Shared navigation”', 'Changes keeps previous wording alongside the Git contributor')
        check(await until(() => listed('Keep labels visible', 'James · Claude · new')), 'a new decision names both the contributor and agent')
        check(await listed('Layout.md', 'James Park · changed') && await listed('Sketch', 'James Park · changed'), 'Changes identifies who updated a document and sketch')
        await changes.getByText('Clear all', { exact: true }).evaluate(el => el.click())
        writeFileSync(shared, 'Locally revised navigation')
        run('add', shared)
        check(await until(() => credited('Locally revised navigation', 'You')), 'a staged local edit drops the previous contributor')
      }
      renameSync(join(P, 'pelota'), join(TRASH, `${git ? "tracked" : "untracked"} pelota`))
      if (git) {
        await new Promise((r) => setTimeout(r, 3000))
        check(disk().boards.flatMap((bd) => bd.nodes).some((n) => n.id === id), "a board whose pelota/ git tracks stays when pelota/ disappears (a branch switch looks the same)")
      } else
        check(
          (await until(() => !disk().boards.flatMap((bd) => bd.nodes).some((n) => n.id === id), 8000)) && (await new Promise((r) => setTimeout(r, 1500)), !existsSync(join(P, 'pelota'))) && existsSync(join(P, 'README.md')),
          "deleting a project's pelota/ in Finder takes its board along, and pelota/ isn't made again (the project stays)",
        )
    }
    // On a disk that isn't connected: Folder missing, and a red Delete board
    await call('create_board', { title: 'Offline disk', canvas: 'Try it' })
    const offline = disk().boards.flatMap((bd) => bd.nodes).find((n) => n.type === 'primer' && n.data.title === 'Offline disk')
    const ix = JSON.parse(readFileSync(FILE, 'utf8'))
    for (const c of ix.canvases) for (const e of c.boxes) if (e.id === offline.id) e.folder = '/Volumes/pelota-smoke-no-disk/offline'
    ix.version += 1
    writeFileSync(FILE, JSON.stringify(ix))
    const offlineBox = page.locator('.primer').filter({ has: page.locator('.primer-title', { hasText: /^offline$/ }) })
    check(await until(() => offlineBox.locator('.folder-badge', { hasText: 'Folder missing' }).count().then((c) => c === 1), 8000), "a board on a disk that isn't connected shows Folder missing")
    await offlineBox.locator('.folder-badge').click()
    const del = page.locator('.folder-menu button.danger', { hasText: 'Delete board' })
    check(await until(() => del.evaluate((b) => getComputedStyle(b).color === 'rgb(229, 72, 77)')), 'its menu offers Delete board, in red')
    await del.click()
    check(await until(async () => (await offlineBox.count()) === 0 && !disk().boards.flatMap((bd) => bd.nodes).some((n) => n.id === offline.id)), 'which deletes the board')
  }

  // An existing project has a loose document and a namesake already in documents/.
  {
    const project = join(HOME, 'code', 'old-layout')
    const root = join(project, 'pelota')
    mkdirSync(join(root, 'documents'), { recursive: true })
    writeFileSync(join(project, 'AGENTS.md'), 'Keep this at the root')
    writeFileSync(join(root, 'Brief.md'), 'Original text')
    writeFileSync(join(root, 'documents', 'Brief.md'), 'Already here')
    writeFileSync(join(root, '.board.json'), JSON.stringify({ title: 'Old layout', cards: {
      'pelota/Brief.md': { id: 'old-brief', x: 51, y: 89, w: 244, h: 143 },
    } }))
    await call('create_board', { title: 'Old layout', folder: project, canvas: 'Try it' })
    const moved = join(root, 'documents', 'Brief 2.md')
    const card = diskBox('old-brief')
    check(existsSync(moved) && readFileSync(moved, 'utf8') === 'Original text' &&
      readFileSync(join(root, 'documents', 'Brief.md'), 'utf8') === 'Already here' &&
      !existsSync(join(root, 'Brief.md')) && readFileSync(join(project, 'AGENTS.md'), 'utf8') === 'Keep this at the root',
      'migration numbers conflicting names, keeps both files and leaves the project guide alone')
    check(card?.position.x === 51 && card.position.y === 89 && card.width === 244 && card.height === 143 &&
      JSON.parse(readFileSync(join(root, 'board.canvas'), 'utf8')).nodes.some((n) => n.id === card.id && n.file === 'documents/Brief 2.md'),
      'a migrated document keeps its id, position and size, with the new path in JSON Canvas')
    await call('write_file', { board: 'Old layout', name: 'Brief 2.md', content: 'Updated text' })
    check(existsSync(moved) && readFileSync(moved, 'utf8') === 'Updated text' && diskBox('old-brief')?.data.preview === 'Updated text',
      'an agent edits the migrated file in place')
    renameSync(moved, join(root, 'documents', 'Changed.pdf'))
    check(await until(() => existsSync(join(root, 'files', 'Changed.pdf')) && diskBox('old-brief')?.data.name === 'Changed.pdf'),
      'a Finder extension change moves the document to files and keeps its card')
  }

  // A paste can reach the server in the very same patch as its new board.
  {
    await call('create_board', { title: 'Copy originals', canvas: 'Try it' })
    const from = join(WORKSPACES, 'Copy originals', 'pelota')
    const into = join(WORKSPACES, 'Copy destination', 'pelota')
    const originals = {
      'notes/test.md': 'A test note\n',
      'links/example.webloc': '<plist><dict><key>URL</key><string>https://example.org</string></dict></plist>',
      'mcp/example.json': JSON.stringify({ name: 'Example', url: 'https://example.org/mcp' }),
      'sketches/test.svg': '<svg data-pelota-sketch="1" width="50" height="50"><path d="M 0 0 L 25 25"/></svg>',
      'conversations/Chat.md': '# Chat\n',
      'Photo.jpg': readFileSync('scripts/fixtures/photo.jpg'),
      'Brief.md': 'Complete content '.repeat(200),
      'Other.bin': Buffer.from([0, 127, 255]),
    }
    for (const [rel, data] of Object.entries(originals)) {
      const path = join(from, rel)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, data)
    }
    await call('add_heading', { board: 'Copy originals', text: 'Copy section' })
    await page.reload()
    await page.waitForSelector('.heading h3')
    const ids = await page.evaluate(async () => {
      const { duplicate, snapshotCards } = await import('/src/duplicate.ts')
      const st = window.primerStore.getState()
      const source = st.nodes.find((n) => n.data.title === 'Copy originals')
      const cards = snapshotCards(st.nodes.map((n) => ({ ...n, selected: n.parentId === source.id })))
      const dest = st.addPrimer({ x: 0, y: 0 })
      st.updatePrimer(dest, { title: 'Copy destination' })
      st.setEditing(null)
      duplicate(cards, dest, { x: 25, y: 70 })
      return window.primerStore.getState().nodes.filter((n) => n.parentId === dest).map((n) => n.id)
    })
    check(await until(() => {
      const meta = JSON.parse(readFileSync(join(into, '.board.json'), 'utf8'))
      const layout = JSON.parse(readFileSync(join(into, 'board.canvas'), 'utf8'))
      const saved = [...Object.values(meta.cards).map((c) => c.id), ...Object.keys(meta.headings)]
      return ids.length === 9 && ids.every((id) => saved.includes(id) && layout.nodes.some((n) => n.id === id)) &&
        Object.entries(meta.cards).filter(([, c]) => ids.includes(c.id)).every(([rel]) => existsSync(join(into, '..', rel)))
    }), 'a mixed paste creates every card on disk with its new board, including the heading in both layouts')
    check(['images/Photo.jpg', 'documents/Brief.md', 'files/Other.bin', 'conversations/Chat.md'].every((rel) => existsSync(join(into, rel)) && readFileSync(join(into, rel)).equals(readFileSync(join(from, rel)))), 'file copies preserve complete bytes in the destination')
    await page.reload()
    check(await until(() => page.evaluate((ids) => ids.every((id) => window.primerStore.getState().nodes.some((n) => n.id === id)), ids)), 'all nine copies retain their identities after reload')
  }

  // `pelota --uninstall` removes everything Pelota installed, in one go, and leaves the boards.
  {
    const H = realpathSync(mkdtempSync(join(tmpdir(), 'pelota-uninstall-')))
    const env = { ...process.env, HOME: H, PATH: `${BIN}:${process.env.PATH}`, PELOTA_HOME: join(H, '.pelota'), PELOTA_WORKSPACES: join(H, 'Pelota'), PELOTA_LAUNCH_AGENTS: join(H, 'LaunchAgents'), PELOTA_LAUNCH_LOG: join(H, 'launches.txt'), PELOTA_NO_OPEN: '1', PELOTA_PORT: '4594' }
    // Installed: Codex connected, a login item, Pelota's own folder, and a board in a project
    execFileSync('node', ['--input-type=module', '-e', `const m = await import(${JSON.stringify(join(process.cwd(), 'server', 'connect.ts'))}); await m.connectAgent('codex')`], { env })
    mkdirSync(join(H, 'LaunchAgents'), { recursive: true })
    writeFileSync(join(H, 'LaunchAgents', 'dev.pelota.server.plist'), '<plist/>')
    mkdirSync(join(H, '.pelota', 'app'), { recursive: true })
    writeFileSync(join(H, '.pelota', 'pelota.json'), '{}')
    mkdirSync(join(H, 'code', 'shop', 'pelota', 'notes'), { recursive: true })
    writeFileSync(join(H, 'code', 'shop', 'pelota', 'notes', 'keep.md'), 'Still here\n')
    const toml = () => readFileSync(join(H, '.codex', 'config.toml'), 'utf8')
    const installed = toml().includes('[mcp_servers.pelota]') && existsSync(join(H, '.codex', 'skills', 'pelota-tidy'))
    const logAt = readFileSync(CLAUDE_LOG, 'utf8').length
    const r = spawnSync('node', ['bin/pelota.mjs', '--uninstall'], { env, encoding: 'utf8' })
    const calls = readFileSync(CLAUDE_LOG, 'utf8').slice(logAt)
    check(
      installed && r.status === 0 && r.stdout.includes('Pelota is uninstalled') &&
        !existsSync(join(H, '.pelota')) && !existsSync(join(H, 'LaunchAgents', 'dev.pelota.server.plist')) &&
        !toml().includes('mcp_servers.pelota') && !existsSync(join(H, '.codex', 'skills', 'pelota-tidy')) &&
        calls.includes('plugin uninstall pelota@pelota') && calls.includes('plugin marketplace remove pelota'),
      `npx pelota --uninstall removes everything Pelota installed: login item, Claude Code's plugin, Codex's setup, ~/.pelota${r.status ? ` (${r.stderr.trim()})` : ''}`,
    )
    check(readFileSync(join(H, 'code', 'shop', 'pelota', 'notes', 'keep.md'), 'utf8') === 'Still here\n' && r.stdout.includes('Your boards are still in their folders'), 'and leaves the boards in their folders, and says so')
    rmSync(H, { recursive: true, force: true })
  }
} finally {
  await b.close()
  await agent.close()
  // Wait for the server to go before deleting its folder: it may still be writing there
  const gone = new Promise((done) => vite.once('exit', done))
  vite.kill()
  await Promise.race([gone, new Promise((done) => setTimeout(done, 5000))])
  rmSync(HOME, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
}
console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
