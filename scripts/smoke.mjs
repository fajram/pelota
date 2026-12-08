#!/usr/bin/env node
// End-to-end smoke test: the canvas, the local API, the MCP server (as an agent sees it), and the
// Claude Code hook, all against a throwaway data folder. Starts its own dev server; your
// ~/.primer is never touched.  `npm run smoke`
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'

const HOME = realpathSync(mkdtempSync(join(tmpdir(), 'primer-smoke-')))
const FILE = join(HOME, 'primer.json')
const PORT = 5199
const URL = `http://localhost:${PORT}`
const REPO = join(HOME, 'code', 'primer-site')
const TRASH = join(HOME, 'Trash')
const WORKSPACES = join(HOME, 'home', 'Primer')
mkdirSync(REPO, { recursive: true })
mkdirSync(TRASH, { recursive: true })
// The smoke test reads boards the way the server does (they live in folders now).
Object.assign(process.env, { PRIMER_HOME: HOME, PRIMER_WORKSPACES: WORKSPACES, PRIMER_TRASH: TRASH })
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
mkdirSync(BIN)
writeFileSync(join(BIN, 'codex'), '#!/bin/sh\nexit 0\n')
chmodSync(join(BIN, 'codex'), 0o755)
writeFileSync(
  join(BIN, 'claude'),
  `#!/bin/sh\necho "$*" >> "${CLAUDE_LOG}"\nif [ "$1 $2" = "plugin list" ]; then\n  if grep -q "plugin install primer@primer" "${CLAUDE_LOG}"; then echo '[{"id":"primer@primer","enabled":true}]'; else echo '[]'; fi\nfi\n`,
)
chmodSync(join(BIN, 'claude'), 0o755)

// ---------- Dev server and an agent (MCP client, named like Claude Code) ----------
const env = { ...process.env, PRIMER_HOME: HOME, PRIMER_WORKSPACES: WORKSPACES, PRIMER_TRASH: TRASH }
const LAUNCH_LOG = join(HOME, 'launches.txt')
const PICKED = join(HOME, 'code', 'mobile-app')
mkdirSync(PICKED, { recursive: true })
const viteEnv = { ...env, HOME: FAKE_HOME, PATH: `${BIN}:${process.env.PATH}`, PRIMER_LAUNCH_LOG: LAUNCH_LOG, PRIMER_PICK_FOLDER: PICKED, PRIMER_PICK_FILE: join(HOME, 'pick.txt'), PRIMER_FIND_ROOTS: `${join(HOME, 'code')}:${join(HOME, 'elsewhere')}` }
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
  check(readdirSync(join(WORKSPACES, 'Website relaunch', 'primer', 'notes')).includes('keep-the-old-urls-working.md'), 'and every post-it is a file in primer/notes')
  check(readdirSync(HOME).some((f) => f.startsWith('backup-')), 'the old data file is kept as a backup')
  check((await page.locator('.file-card.is-agents-md').count()) === 2, 'and it shows as a file card in the box')
  const sq = await page.locator('.idea', { hasText: 'Keep the old URLs' }).boundingBox()
  check(Math.round(sq.width) === Math.round(sq.height), 'post-its are square')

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
  check((await agentNote.locator('.idea-by').textContent()) === 'Claude Code', "and it's signed by the agent")
  check((await call('get_board', { board: 'site' })).text.includes(`id ${noteId}, by Claude Code`), 'get_board gives agents post-it ids and authors')
  await call('update_note', { id: noteId, text: 'Analytics done; next: status page' })
  check(await until(() => page.locator('.idea', { hasText: 'Analytics done' }).count().then((c) => c === 1)), 'an agent updates a post-it in place')
  await call('add_note', { board: 'site', text: 'Add a status page' })

  // 4. Both write at once: nothing is lost
  const before = diskNodes().length
  const ib = await box('Mobile app').boundingBox()
  await page.mouse.dblclick(ib.x + ib.width - 50, ib.y + ib.height - 30)
  await page.waitForSelector('.idea textarea:focus')
  await page.keyboard.type('Offline mode')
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

  // 6. Folders: an agent moves a board into a repo, the hook loads it there
  await call('link_folder', { board: 'site', folder: REPO })
  check(await until(() => box('Website relaunch').locator('.folder-badge').textContent().then((t) => t === 'primer-site')), 'a folder set by an agent shows on the box')
  check(existsSync(join(REPO, 'primer', 'notes', 'next-set-up-analytics.md')) && existsSync(join(REPO, 'AGENTS.md')) && !existsSync(join(WORKSPACES, 'Website relaunch', 'primer')), "the board's files move into the repo (primer/ and AGENTS.md)")
  const hook = spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: `${REPO}/src/pages` }), encoding: 'utf8' })
  const ctxText = JSON.parse(hook.stdout).hookSpecificOutput.additionalContext
  check(ctxText.includes('Website relaunch') && ctxText.includes('Ship the new site') && ctxText.includes('Analytics done') && ctxText.includes('add_note'), 'the Claude Code hook loads the linked box in a subfolder')
  const other = spawnSync('node', ['server/hook.ts'], { env, input: JSON.stringify({ cwd: '/somewhere/else' }), encoding: 'utf8' })
  check(JSON.parse(other.stdout).hookSpecificOutput.additionalContext.includes('/primer:link'), 'in an unlinked folder it suggests /primer:link')
  const direct = spawnSync('node', ['server/hook.ts'], { env: { ...env, PRIMER_BOX: 'app' }, input: JSON.stringify({ cwd: '/somewhere/else' }), encoding: 'utf8' })
  check(JSON.parse(direct.stdout).hookSpecificOutput.additionalContext.includes('"Mobile app"'), 'PRIMER_BOX loads a box in any folder, no link needed')
  const scoped = new Client({ name: 'codex-mcp-client', version: 'test' })
  await scoped.connect(new StdioClientTransport({ command: 'node', args: ['server/mcp.ts'], env: { ...env, PRIMER_BOX: 'app' } }))
  const own = await scoped.callTool({ name: 'get_board', arguments: {} })
  await scoped.close()
  check(own.content[0].text.includes('# Mobile app'), "get_board with no arguments returns the session's box")

  // 6b. The folder is the board: changes made outside Primer show on the canvas
  writeFileSync(join(REPO, 'primer', 'notes', 'from-finder.md'), 'Written in an editor\n')
  check(await until(() => page.locator('.idea', { hasText: 'Written in an editor' }).count().then((c) => c === 1)), 'a post-it file added in the folder appears on the canvas')
  const finderNote = () => diskNodes().find((n) => n.data.text === 'Written in an editor')
  const placed = finderNote().position
  renameSync(join(REPO, 'primer', 'notes', 'from-finder.md'), join(REPO, 'primer', 'notes', 'renamed-in-finder.md'))
  await new Promise((r) => setTimeout(r, 600))
  check(await until(() => finderNote()?.position.x === placed.x && finderNote()?.position.y === placed.y), 'renaming the file in Finder keeps its card in place')
  writeFileSync(join(REPO, 'primer', 'notes', 'renamed-in-finder.md'), 'Edited in an editor\n')
  check(await until(() => page.locator('.idea', { hasText: 'Edited in an editor' }).count().then((c) => c === 1)), 'editing the file updates the card')
  rmSync(join(REPO, 'primer', 'notes', 'renamed-in-finder.md'))
  check(await until(() => page.locator('.idea', { hasText: 'Edited in an editor' }).count().then((c) => c === 0)), 'deleting the file removes the card')

  // 7. The person edits AGENTS.md and an agent's post-it
  const card = (id) => page.locator(`.react-flow__node[data-id="${id}"]`)
  await card(agentsFile('site').id).dblclick()
  await page.waitForFunction(() => document.querySelector('.doc-editor')?.value.includes('Ship the new site'))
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
  await page.locator('.board-menu button[aria-label="New canvas"]').click()
  await page.waitForSelector('input.board-name:focus')
  check((await page.locator('input.board-name').inputValue()) === 'Canvas #2', 'a new canvas is numbered (Canvas #2), ready to rename')
  await page.keyboard.type('Client work')
  await page.keyboard.press('Enter')
  check(await until(() => disk().boards.some((x) => x.name === 'Client work' && x.nodes.length === 0)), 'a new board is created and named on disk')
  const created = await call('create_board', { title: 'Brand refresh', canvas: 'Client work' })
  check(!created.error && (await until(() => page.locator('.primer', { hasText: 'Brand refresh' }).count().then((c) => c === 1))), 'an agent can create a box on the open board')
  check(existsSync(join(WORKSPACES, 'Brand refresh', 'primer', '.board.json')) && readFileSync(join(WORKSPACES, 'Brand refresh', 'primer', '.gitignore'), 'utf8').includes('conversations/'), 'a board made without a folder gets ~/Primer/<title>, with conversations kept out of git')
  await call('add_note', { board: 'Brand refresh', text: 'Collected the logo files', agent: 'ChatGPT' })
  check(await until(() => page.locator('.idea .idea-by', { hasText: 'ChatGPT' }).count().then((c) => c === 1)), 'agents can sign as another tool')
  await call('remove_note', { id: (await call('search', { query: 'logo files' })).text.match(/post-it ([\w-]+)/)[1] })
  check(await until(() => page.locator('.idea', { hasText: 'Collected the logo' }).count().then((c) => c === 0)), 'an agent removes a post-it that is done')

  await page.locator('.board-switch').click()
  await page.locator('.board-menu button', { hasText: 'Side projects' }).click()
  await page.waitForSelector('.primer', { hasText: 'Website relaunch' })

  // 12. Connecting agents (the welcome screen and first drags use this): Claude Code and Codex
  check((await page.locator('.dock-connect').count()) === 0, 'the agents panel holds only the agents (no Connect button)')
  await page.locator('.board-switch').click()
  check((await page.locator('.board-menu', { hasText: 'Agents' }).count()) === 0, 'the canvas menu has no Agents item')
  await page.keyboard.press('Escape')
  await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 700 } })
  const agentsApi = (body) => page.evaluate(async (b) => (await (await fetch(b ? '/api/agents/connect' : '/api/agents', b ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) } : {})).json()).agents, body)
  const statusOf = (agents, id) => agents.find((a) => a.id === id)?.status
  check((await agentsApi()).length === 2, 'Primer offers exactly Claude Code and Codex')
  check(statusOf(await agentsApi({ id: 'claude-code' }), 'claude-code') === 'connected', 'connecting Claude Code works')
  const calls = readFileSync(CLAUDE_LOG, 'utf8')
  check(calls.includes('plugin marketplace add') && calls.includes('plugin install primer@primer'), 'by adding and installing the plugin')
  check(statusOf(await agentsApi({ id: 'codex' }), 'codex') === 'connected', 'connecting Codex works')
  const toml = readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8')
  const guide = readFileSync(join(FAKE_HOME, '.codex', 'AGENTS.md'), 'utf8')
  check(toml.includes('[mcp_servers.primer]') && toml.includes('run.sh') && toml.includes('[mcp_servers.other]') && toml.includes('model = "gpt-5"'), "Codex gets Primer's MCP server, keeping its other settings")
  check(guide.includes('Use British spelling.') && guide.includes('call `get_board`') && guide.includes('add_note'), "Codex's AGENTS.md tells it to load the box and keep it current, keeping the person's rules")
  check(statusOf(await agentsApi({ id: 'codex', off: true }), 'codex') === 'ready', 'Disconnect works')
  const toml2 = readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8')
  const guide2 = readFileSync(join(FAKE_HOME, '.codex', 'AGENTS.md'), 'utf8')
  check(!toml2.includes('primer') && toml2.includes('[mcp_servers.other]') && !guide2.includes('primer') && guide2.includes('British'), 'and removes only what Primer added')
  await agentsApi({ id: 'codex' })

  // 13. Drag an agent onto a box to open it there
  const dockNames = await page.locator('.dock-agent').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))
  check(dockNames.join(',') === 'Claude Code,Codex', 'the agents are Claude Code and Codex')
  check(await page.locator('.dock').evaluate((d) => { const t = document.querySelector('.toolbar').getBoundingClientRect(), r = d.getBoundingClientRect(); return r.left >= t.right && Math.abs(r.top - t.top) < 4 }), 'they sit to the right of the toolbar')
  check((await page.locator('.dock-name').count()) === 0, 'as icons only, without names')
  const dragTo = async (agent, title) => {
    const a = await page.locator('.dock-agent', { hasText: agent }).first().boundingBox()
    const t = await box(title).boundingBox()
    await page.mouse.move(a.x + a.width / 2, a.y + 20)
    await page.mouse.down()
    await page.mouse.move(t.x + t.width / 2, t.y + t.height / 2, { steps: 12 })
    const highlighted = await box(title).evaluate((el) => el.classList.contains('is-drop-target'))
    await page.mouse.up()
    return highlighted
  }
  // Claude Code without the plugin: dragging it onto a board installs it first.
  const installs = () => readFileSync(CLAUDE_LOG, 'utf8').split('plugin install primer@primer').length - 1
  const installedBefore = installs()
  await dragTo('Claude Code', 'Mobile app')
  check(await until(() => page.locator('.toast', { hasText: 'Connected Claude Code to Primer' }).count().then((c) => c === 1)) && installs() === installedBefore + 1, 'dragging Claude Code without the plugin installs it first, and says so')
  // Claude Code's own copy of the plugin is stale (Primer changed since it was installed).
  const STALE = join(FAKE_HOME, '.claude', 'plugins', 'cache', 'primer', 'primer', '0.1.0')
  mkdirSync(join(STALE, 'server'), { recursive: true })
  writeFileSync(join(STALE, 'server', 'primer-mcp.mjs'), '// an old build\n')
  writeFileSync(join(FAKE_HOME, '.claude', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'primer@primer': [{ scope: 'user', installPath: STALE, version: '0.1.0' }] } }))
  const uninstalls = () => readFileSync(CLAUDE_LOG, 'utf8').split('plugin uninstall primer@primer').length - 1
  const uninstalledBefore = uninstalls()
  check(await dragTo('Claude Code', 'Mobile app'), 'the box lights up while an agent is dragged over it')
  check(await until(() => uninstalls() === uninstalledBefore + 1 && readFileSync(CLAUDE_LOG, 'utf8').trimEnd().endsWith('plugin install primer@primer')), "opening Claude Code refreshes its stale copy of the plugin first")
  const WS = join(FAKE_HOME, 'Primer', 'Mobile app')
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`terminal ${WS} :: PRIMER_BOX='app' claude`)), "dropping Claude Code on a box opens Claude in the box's folder, with the box")
  check(await until(() => box('Mobile app').locator('.folder-badge').textContent().then((t) => t === '~/Primer/Mobile app')), 'a box in ~/Primer shows that folder')
  // Codex not connected (or its config reset): dragging it connects it, keeping its other settings.
  writeFileSync(join(FAKE_HOME, '.codex', 'config.toml'), '[tui]\nscreen_reader_detection_done = true\n')
  rmSync(join(FAKE_HOME, '.codex', 'AGENTS.md'))
  await dragTo('Codex', 'Mobile app')
  check(await until(() => page.locator('.toast', { hasText: 'Connected Codex to Primer' }).count().then((c) => c === 1)), 'dragging an unconnected Codex onto a board connects it, and says so')
  check(readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8').includes('[mcp_servers.primer]') && readFileSync(join(FAKE_HOME, '.codex', 'config.toml'), 'utf8').includes('[tui]') && readFileSync(join(FAKE_HOME, '.codex', 'AGENTS.md'), 'utf8').includes('get_board'), "so Codex sessions started outside Primer load boards too, keeping Codex's settings")
  check(await until(() => /PRIMER_BOX='app' codex -c 'mcp_servers\.primer\.command="sh"' -c 'mcp_servers\.primer\.args=\["[^"]+run\.sh","[^"]+primer-mcp\.mjs"\]' -c 'developer_instructions="This session was opened from Primer.*get_board.*wait for the person.*' 'Load the Primer board “Mobile app”\.'/.test(readFileSync(LAUNCH_LOG, 'utf8'))), 'dropping Codex opens it in the same folder with Primer connected, told to load the board and wait')
  await box('Mobile app').locator('.folder-badge').click()
  await page.locator('.folder-menu button', { hasText: 'Show in Finder' }).click()
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`reveal ${WS}`)), 'Show in Finder opens the folder')
  await box('Mobile app').locator('.folder-badge').click()
  await page.locator('.folder-menu button', { hasText: 'Change folder' }).click()
  check(await until(() => box('Mobile app').locator('.folder-badge').textContent().then((t) => t === 'mobile-app')), 'Change folder switches the box to your repo')
  check(diskBox('app').data.folder === PICKED && existsSync(join(PICKED, 'primer', 'notes')) && !existsSync(join(WS, 'primer')), 'and its files move there')
  await page.locator('.react-flow__pane').click({ position: { x: 1300, y: 700 } })
  await page.locator('.dock-agent', { hasText: 'Claude Code' }).click()
  check(await until(() => page.locator('.dock-agent[aria-label="Claude Code"] .tip').evaluate((t) => getComputedStyle(t).opacity === '1' && t.textContent.includes('Drag onto a board'))), 'clicking an agent with no box selected shows the same tooltip as hovering')
  check((await box('Website relaunch').locator('.box-agents .avatar').count()) >= 1, 'a box shows which agents have worked in it')

  // 16. Files, images and sketches: the box is a desktop
  const siteBox = await box('Website relaunch').boundingBox()
  const over = { x: siteBox.x + siteBox.width - 200, y: siteBox.y + siteBox.height - 80 }
  // Drop a text file on the box
  const dt = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add(new File(['# Copy deck\n\nHeadline: Faster checkout, fewer steps.'], 'Copy deck.md', { type: 'text/markdown' }))
    return d
  })
  await page.dispatchEvent('.board', 'drop', { dataTransfer: dt, clientX: over.x, clientY: over.y })
  check(await until(() => diskNodes().some((n) => n.type === 'file' && n.data.name === 'Copy deck.md' && n.parentId === 'site')), 'a dropped text file lands in the box')
  check(await until(() => page.locator('.file-card', { hasText: 'Copy deck.md' }).count().then((c) => c === 1)), 'and shows on the canvas')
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
  check(withFiles.includes('Headline: Faster checkout') && withFiles.includes('## Images') && withFiles.includes(`${REPO}/primer/Pasted image`), 'agents get the text file inline and the image path, in the folder')
  // Any kind of file
  const pdf = await page.evaluateHandle(() => {
    const d = new DataTransfer()
    d.items.add(new File(['%PDF-1.4 brief'], 'Brief.pdf', { type: 'application/pdf' }))
    return d
  })
  await page.dispatchEvent('.board', 'drop', { dataTransfer: pdf, clientX: over.x - 60, clientY: over.y })
  check(await until(() => existsSync(join(REPO, 'primer', 'Brief.pdf')) && page.locator('.file-card.kind-other', { hasText: 'Brief.pdf' }).count().then((c) => c === 1)), 'any file (a PDF) can go on a board, as a file in its folder')
  await page.locator('.file-card.kind-other', { hasText: 'Brief.pdf' }).dblclick()
  check(await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`open ${join(REPO, 'primer', 'Brief.pdf')}`)), 'double-clicking it opens it in its own app')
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
  await page.mouse.move(imgBox.x + imgBox.width / 2 + 140, imgBox.y + imgBox.height / 2 - 60, { steps: 6 })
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
  await clickVisible(box('Mobile app').locator('.primer-title'))
  check((await zBox('Mobile app')) > (await zBox('Website relaunch')), 'pressing a box lifts it')
  const sb2 = await box('Website relaunch').boundingBox()
  await page.mouse.move(sb2.x + sb2.width - 120, sb2.y + 70)
  await page.keyboard.press('n')
  await page.waitForSelector('.idea textarea:focus')
  await page.keyboard.type('Check the new pricing page')
  await page.keyboard.press('Enter')
  await clickEmpty()
  check((await zBox('Website relaunch')) > (await zBox('Mobile app')), 'adding a card to a box brings that box to the front')
  // MCP: add GitHub to a box; agents opened on it start with GitHub connected
  await clickVisible(box('Mobile app').locator('.primer-title'))
  await page.locator('.toolbar button[aria-label="MCP server"]').click()
  await page.waitForSelector('.source input:focus')
  await page.locator('.source input[placeholder="Name"]').fill('GitHub')
  await page.locator('.source input[placeholder="https://…/mcp"]').fill('https://api.githubcopilot.com/mcp/')
  await page.locator('.source input[placeholder^="$TOKEN_NAME"]').fill('$GITHUB_TOKEN')
  await page.locator('.source button[type="submit"]').click()
  check(
    await until(() => diskNodes().some((n) => n.type === 'source' && n.data.kind === 'mcp' && n.data.name === 'GitHub' && n.data.token === '$GITHUB_TOKEN' && n.parentId === 'app')),
    "the toolbar's MCP adds a server to the selected box, not loose on the canvas",
  )
  check((await call('get_board', { board: 'app' })).text.includes('## MCP servers for this project'), 'agents see the MCP servers in the box')
  await dragTo('Claude Code', 'Mobile app')
  check(
    await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`claude --mcp-config '{"mcpServers":{"github":{"type":"http","url":"https://api.githubcopilot.com/mcp/","headers":{"Authorization":"Bearer \${GITHUB_TOKEN}"}}}}'`)),
    "Claude Code opens with the box's GitHub connected, token read from the environment",
  )
  await dragTo('Codex', 'Mobile app')
  check(
    await until(() => readFileSync(LAUNCH_LOG, 'utf8').includes(`keep the board'\\''s post-its current."' -c 'mcp_servers.github.url="https://api.githubcopilot.com/mcp/"' -c 'mcp_servers.github.bearer_token_env_var="GITHUB_TOKEN"'`)),
    'and so does Codex',
  )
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
  await page.locator('.toolbar button[aria-label="Board"]').hover()
  check(await until(() => page.locator('.toolbar button[aria-label="Board"] .tip').evaluate((t) => getComputedStyle(t).opacity === '1' && t.textContent === 'BoardB')), 'toolbar buttons are icons only, with a tooltip naming them and their key on hover')
  await page.locator('.dock-agent[aria-label="Codex"]').hover()
  check(await until(() => page.locator('.dock-agent[aria-label="Codex"] .tip').evaluate((t) => getComputedStyle(t).opacity === '1' && t.getBoundingClientRect().top > t.parentElement.getBoundingClientRect().bottom)), 'the agents have the same tooltip, below them')
  check((await page.locator('.toolbar button').evaluateAll((bs) => bs.every((b) => b.getBoundingClientRect().width <= 44))), 'no labels in the toolbar: every button is a square icon')
  await page.locator('.toolbar button[aria-label="Text file"]').click()
  await page.waitForSelector('.file-title')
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
  await page.mouse.up()
  await page.keyboard.press('Escape')
  check(await until(() => diskNodes().some((n) => n.type === 'drawing' && n.parentId === 'site' && n.data.paths.length === 1)), 'a pencil sketch is saved into the box it was drawn on')
  const sketch = (await call('get_board', { board: 'site' })).text.match(/## Sketches[\s\S]*?- (\S+\.svg)/)?.[1]
  check(!!sketch && readFileSync(sketch, 'utf8').includes('<path d="M'), 'agents get the sketch as an SVG file')
  // AGENTS.md stays
  await card(agentsFile('site').id).click()
  await page.keyboard.press('Backspace')
  await new Promise((r) => setTimeout(r, 600))
  check(!!agentsFile('site'), "a box's AGENTS.md can't be deleted")
  // Deleting a card cleans up its file (to the trash, so Undo brings it back)
  const img = diskNodes().find((n) => n.type === 'file' && n.parentId === 'site' && n.data.kind === 'image')
  await clickVisible(card(img.id))
  await page.keyboard.press('Backspace')
  check(await until(() => !existsSync(join(REPO, 'primer', img.data.name)) && existsSync(join(TRASH, img.data.name))), 'deleting a card moves its file to the Trash')
  await page.locator('.toast button', { hasText: 'Undo' }).click()
  check(await until(() => existsSync(join(REPO, 'primer', img.data.name)) && !existsSync(join(TRASH, img.data.name))), 'Undo brings the file back')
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
  const ended = spawnSync('node', ['server/session-end.ts'], { env, input: JSON.stringify({ transcript_path: transcript, cwd: PICKED, session_id: 'sess-1' }) })
  check(ended.status === 0, 'the session-end hook runs')
  check(await until(() => page.locator('.file-card.kind-conversation', { hasText: 'Claude Code' }).count().then((c) => c === 1)), "a finished Claude Code conversation appears in its folder's box")
  const talk = diskNodes().find((n) => n.data.kind === 'conversation')
  const talkText = readFileSync(join(PICKED, 'primer', 'conversations', talk.data.name), 'utf8')
  check(talk.parentId === 'app' && talkText.includes('**You:** Add Sign in with Apple') && talkText.includes('Edit: app/login.tsx') && !talkText.includes('private'), 'as readable text: what was said and what was done, no hidden thinking')
  spawnSync('node', ['server/session-end.ts'], { env, input: JSON.stringify({ transcript_path: transcript, cwd: PICKED, session_id: 'sess-1' }) })
  check(diskNodes().filter((n) => n.data.kind === 'conversation').length === 1, 'a resumed session updates its file instead of adding another')
  check((await call('get_board', { board: 'app' })).text.includes('## Past conversations'), 'agents see past conversations listed in the box')
  // Codex, after Primer opened it
  check(readFileSync(LAUNCH_LOG, 'utf8').includes('primer-codex-import.mjs'), "Primer's Codex launch saves the conversation when Codex exits")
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

  // 18. Zoom to 100%
  await page.locator('.zoom button[aria-label="Zoom out"]').click()
  await page.locator('.zoom button[aria-label="Zoom out"]').click()
  check(await until(() => page.locator('.zoom-pct').textContent().then((t) => t !== '100%')), 'zoom out changes the percentage')
  await page.locator('.zoom-pct').click()
  check(await until(() => page.locator('.zoom-pct').textContent().then((t) => t === '100%')), 'clicking the percentage zooms to 100%')
  await page.locator('.zoom button[aria-label="Zoom in"]').click()
  await page.locator('.react-flow__pane').click({ position: { x: 1400, y: 700 } })
  await page.keyboard.press('Shift+Digit0')
  check(await until(() => page.locator('.zoom-pct').textContent().then((t) => t === '100%')), 'Shift+0 zooms to 100%')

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

  // 20. Drag a folder from Finder onto the canvas → a board for it, showing what's already there
  const LANDING = join(HOME, 'code', 'landing')
  mkdirSync(join(LANDING, 'src'), { recursive: true })
  mkdirSync(join(LANDING, 'primer', 'notes'), { recursive: true })
  writeFileSync(join(LANDING, 'README.md'), '# Landing\n')
  writeFileSync(join(LANDING, 'primer', 'notes', 'hello.md'), 'Hello from the folder\n')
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
  await dropFolderAt('landing', ['README.md', 'src', 'primer', '.DS_Store'], spot.x, spot.y)
  check(await until(() => box('landing').count().then((c) => c === 1)), 'a folder dropped on the canvas becomes a board')
  const landing = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title === 'landing')
  check(landing?.data.folder === LANDING, 'the right folder is found by its name and contents (not the other "landing")')
  check(await until(() => page.locator('.idea', { hasText: 'Hello from the folder' }).count().then((c) => c === 1)), "and it shows the post-its already in the folder's primer/")
  await dropFolderAt('landing', ['README.md', 'src', 'primer'], spot.x, spot.y)
  check(await until(() => page.locator('.toast', { hasText: 'already a board' }).count().then((c) => c === 1)), 'dropping it again says it is already a board')
  check(disk().boards.flatMap((b) => b.nodes).filter((n) => n.type === 'primer' && n.data.folder === LANDING).length === 1, 'and makes no second board')

  // 21. Choosing a folder that already has a board shows that board's cards (the old folder keeps its own)
  const SHARED = join(HOME, 'code', 'shared')
  mkdirSync(join(SHARED, 'primer', 'notes'), { recursive: true })
  writeFileSync(join(SHARED, 'primer', 'notes', 'one.md'), 'Note from the shared folder\n')
  await call('create_board', { title: 'Scratch' })
  await call('add_note', { board: 'Scratch', text: 'Scratch note' })
  const scratch = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title === 'Scratch')
  const scratchFolder = scratch.data.folder
  const linked = await call('link_folder', { board: 'Scratch', folder: SHARED })
  check(linked.text.includes('shows the board already in'), 'picking a folder that has a board says it shows that board')
  const after = disk().boards.flatMap((b) => b.nodes)
  check(after.some((n) => n.parentId === scratch.id && n.type === 'idea' && n.data.text.includes('Note from the shared folder')) && !after.some((n) => n.parentId === scratch.id && n.data.text?.includes('Scratch note')), 'the board now shows the folder’s cards')
  check(readdirSync(join(scratchFolder, 'primer', 'notes')).length === 1 && readdirSync(join(SHARED, 'primer', 'notes')).length === 1, 'and neither folder lost or gained a file')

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
  await page.locator('.board-menu button[aria-label="New canvas"]').click()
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
  check(await until(() => box('Fresh').locator('.folder-badge').textContent().then((t) => t === 'fresh')), 'choosing the project folder puts the board there')
  const fresh = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'primer' && n.data.title === 'Fresh')
  check(fresh?.data.folder === FRESH && !fresh.data.workspace && existsSync(join(FRESH, 'primer')) && !existsSync(join(WORKSPACES, 'Fresh')), 'its files move into the project, and the empty ~/Primer folder goes away')
  check((await box('Fresh').locator('.board-where').count()) === 0, 'and it stops asking')
  rmSync(join(HOME, 'pick.txt'))
  // An SVG dropped into the folder: a card its own shape, no frame, nothing cropped
  writeFileSync(join(FRESH, 'primer', 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 200"><rect width="800" height="200" rx="40" fill="#5468ff"/></svg>')
  const logo = page.locator('.file-card.kind-image', { has: page.locator('img[alt="logo.svg"]') })
  check(await until(() => logo.count().then((c) => c === 1)), 'an SVG dropped into the folder shows as an image')
  const logoNode = disk().boards.flatMap((b) => b.nodes).find((n) => n.type === 'file' && n.data.name === 'logo.svg')
  check(logoNode?.width === 320 && logoNode?.height === 80, `the card takes the SVG's own shape (${logoNode?.width}×${logoNode?.height})`)
  const look = await logo.evaluate((el) => { const cs = getComputedStyle(el); return { bg: cs.backgroundColor, shadow: cs.boxShadow, fit: getComputedStyle(el.querySelector('img')).objectFit } })
  check(look.bg === 'rgba(0, 0, 0, 0)' && look.shadow === 'none' && look.fit === 'contain', `images have no frame or background and aren't cropped (${JSON.stringify(look)})`)
  at = await emptySpot()
  await page.mouse.dblclick(at.x + 30, at.y + 20)
  await page.keyboard.type('Sandbox')
  await page.keyboard.press('Enter')
  await box('Sandbox').locator('.board-where button', { hasText: 'Keep in' }).click()
  check((await box('Sandbox').locator('.board-where').count()) === 0 && (await until(() => box('Sandbox').locator('.folder-badge').textContent().then((t) => t === '~/Primer/Sandbox'))), 'Keep in ~/Primer stops asking (the badge shows the folder)')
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
  check((await page.locator('.board-menu .board-new').textContent()) === '' && (await page.locator('.board-menu', { hasText: 'Delete this canvas' }).count()) === 0, 'New canvas is just a plus, and delete is no longer a menu item')
  const otherRow = page.locator('.board-row:not(.is-current)').last()
  const otherName = await otherRow.locator('button[role="menuitemradio"]').textContent()
  check((await otherRow.locator('.board-delete').evaluate((b) => getComputedStyle(b).opacity)) === '0', 'the trash icon is hidden until you point at the row')
  await otherRow.hover()
  check(await until(() => otherRow.locator('.board-delete').evaluate((b) => getComputedStyle(b).opacity === '1')), 'and shows when you do')
  page.once('dialog', (d) => d.accept())
  await otherRow.locator('.board-delete').click()
  check(await until(() => !disk().boards.some((b) => b.name === otherName)) && (await page.evaluate((b) => window.primerStore.getState().boardId === b, canvasBefore)) && existsSync(join(FRESH, 'primer', '.board.json')), "deleting another canvas keeps you where you are, and its boards' folders stay")

  // 14. Reload keeps everything
  await page.reload()
  await page.waitForSelector('.react-flow__node')
  check((await page.locator('.idea', { hasText: 'Offline mode' }).count()) === 1, 'a reload shows the same board')

  // 15. The bundled plugin server works on its own
  const bundled = new Client({ name: 'claude-code', version: 'test' })
  // Through the launcher, with a bare PATH (as when Claude Code starts without nvm)
  const bare = { HOME: process.env.HOME, PATH: '/usr/bin:/bin', PRIMER_HOME: HOME, PRIMER_WORKSPACES: WORKSPACES }
  await bundled.connect(new StdioClientTransport({ command: 'sh', args: ['plugin/server/run.sh', 'plugin/server/primer-mcp.mjs'], env: bare }))
  const listed = await bundled.callTool({ name: 'list_boards', arguments: {} })
  check(listed.content[0].text.includes('Brand refresh'), 'the bundled plugin server starts without node on PATH and reads the same data')
  await bundled.close()

  check(errors.length === 0, `no console errors${errors.length ? ': ' + errors.join(' | ') : ''}`)
} finally {
  await b.close()
  await agent.close()
  vite.kill()
  rmSync(HOME, { recursive: true, force: true })
}
console.log(failed ? `${failed} failed` : 'All passed')
process.exit(failed ? 1 : 0)
