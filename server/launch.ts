// Choose Claude Code or Codex on a board → it opens in Terminal in the box's folder, with the box
// loaded. Every box has a folder: a project the person picked, or its own ~/Pelota/<title>.
//
// Tests: PELOTA_LAUNCH_LOG=<file> records what would run instead of running it, and
// PELOTA_PICK_FOLDER=<path> answers the folder picker.
import { parse, type ParseError } from 'jsonc-parser'
import { execFile } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { boxSources, childrenOf, type BoxRef, type Source } from '../src/model.ts'
import { agentProblem, claudeConnected, codexConnected, codexHookTrusted, connectAgent, refreshClaudePlugin } from './connect.ts'
import { sessionDevices, type Running } from './running.ts'
import { projectFile } from './links.ts'
import { editorAccess } from './editorAccess.ts'
import { readSettings, saveSettings, stableCopy } from './login.ts'
import { canvasIndex, mutate, readState, setFolder } from './db.ts'
import { existingTitle, workspaceRoot } from './folders.ts'
import { createBox, findBox, PrimerError } from './ops.ts'

/** An agent in the board menu; `problem` is what went wrong setting it up last time, in plain words. */
export type DockAgent = { id: AgentId; name: string; installed: boolean; configured?: boolean; problem?: string }
type AgentId = 'claude-code' | 'codex' | 'opencode'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const RUN = join(ROOT, 'plugin/server/run.sh')
const MCP = join(ROOT, 'plugin/server/pelota-mcp.mjs')
const IMPORTER = join(ROOT, 'plugin/server/pelota-codex-import.mjs')

const run = (cmd: string, args: string[], timeout = 10 * 60_000) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile(cmd, args, { timeout }, (err, stdout) => resolve({ ok: !err, out: stdout.trim() })),
  )
const has = async (bin: string) => (await run('sh', ['-c', `command -v ${bin}`])).ok

/** Supported agents, and whether each is installed. */
export async function dockAgents(): Promise<DockAgent[]> {
  const [claude, codex, opencode] = await Promise.all([has('claude'), has('codex'), has('opencode')])
  return [
    { id: 'claude-code', name: 'Claude Code', installed: claude, configured: claude && claudeConnected(), problem: claude ? agentProblem('claude-code') : undefined },
    { id: 'codex', name: 'Codex', installed: codex, configured: codex && codexConnected(), problem: codex ? agentProblem('codex') : undefined },
    { id: 'opencode', name: 'OpenCode', installed: opencode },
  ]
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

type Mcp = Extract<Source, { kind: 'mcp' }>
/** A server name both agents accept. */
const serverName = (m: Mcp, taken: Set<string>) => {
  let n = m.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'mcp'
  if (n === 'primer') n = 'pelota-mcp'
  for (let i = 2; taken.has(n); i++) n = `${n.replace(/-\d+$/, '')}-${i}`
  taken.add(n)
  return n
}
const envName = (m: Mcp) => (m.token && /^\$[A-Za-z_]\w*$/.test(m.token) ? m.token.slice(1) : null)

/**
 * The box's MCP servers, for an agent opened on it. Tokens stay in the environment: Claude Code
 * expands ${NAME} in --mcp-config itself, and Codex reads bearer_token_env_var.
 */
export function mcpArgs(agent: AgentId, servers: Mcp[]): { args: string; warn: string } {
  if (!servers.length && agent !== 'opencode') return { args: '', warn: '' }
  const taken = new Set<string>(['pelota'])
  const named = servers.map((m) => ({ m, name: serverName(m, taken), env: envName(m) }))
  const warn = named
    .filter((x) => x.env)
    .map((x) => `[ -z "\${${x.env}:-}" ] && echo "Pelota: \\$${x.env} isn't set, so ${x.m.name.replace(/["$`\\]/g, '')} won't connect. Add export ${x.env}=… to ~/.zshrc."`)
    .join('\n')
  if (agent === 'opencode') {
    const remote = Object.fromEntries(named.map(({ m, name, env }) => {
      // OpenCode expands file and environment references in config strings.
      if (m.url.includes('{')) throw new PrimerError('Encode braces in the MCP server URL before opening OpenCode.')
      const auth = env ? { headers: { Authorization: `Bearer {env:${env}}` }, oauth: false } : {}
      return [name, { type: 'remote', url: m.url, ...auth }]
    }))
    const config = {
      plugin: [pathToFileURL(join(ROOT, 'plugin/server/pelota-opencode.mjs')).href],
      mcp: { pelota: { type: 'local', command: ['sh', RUN, MCP] }, ...remote },
    }
    return { args: `OPENCODE_CONFIG_CONTENT=${quote(JSON.stringify(config))}`, warn }
  }
  if (agent === 'claude-code') {
    const mcpServers = Object.fromEntries(
      named.map(({ m, name, env }) => [name, { type: 'http', url: m.url, ...(env ? { headers: { Authorization: `Bearer \${${env}}` } } : {}) }]),
    )
    return { args: ` --mcp-config ${quote(JSON.stringify({ mcpServers }))}`, warn }
  }
  const args = named
    .flatMap(({ m, name, env }) => [`mcp_servers.${name}.url=${JSON.stringify(m.url)}`, ...(env ? [`mcp_servers.${name}.bearer_token_env_var=${JSON.stringify(env)}`] : [])])
    .map((c) => ` -c ${quote(c)}`)
    .join('')
  return { args, warn }
}

export async function pickFolder(title: string, ask?: string): Promise<string | null> {
  if (process.env.PELOTA_LAUNCH_LOG) {
    // Tests: PELOTA_PICK_FILE (if it exists) names the folder to answer with, else PELOTA_PICK_FOLDER.
    const file = process.env.PELOTA_PICK_FILE
    if (file && existsSync(file)) return readFileSync(file, 'utf8').trim() || null
    return process.env.PELOTA_PICK_FOLDER ?? null
  }
  const prompt = (ask ?? `Choose the folder for “${title || 'Untitled'}”`).replace(/"/g, '\\"')
  const r = await run('osascript', ['-e', `POSIX path of (choose folder with prompt "${prompt}")`])
  return r.ok && r.out ? r.out.replace(/\/$/, '') : null // not ok: the person cancelled
}

/** Run a shell command in a new Terminal window (via a self-deleting .command file). */
async function inTerminal(folder: string, command: string) {
  const script = `#!/bin/sh\nrm -f "$0"\ncd ${quote(folder)} || { echo "Pelota: couldn't open ${folder.replace(/["$`\\]/g, '')}"; exit 1; }\nclear\n${command}\n`
  if (process.env.PELOTA_LAUNCH_LOG) return appendFileSync(process.env.PELOTA_LAUNCH_LOG, `terminal ${folder} :: ${command}\n`)
  const file = join(tmpdir(), `pelota-${Date.now()}.command`)
  writeFileSync(file, script)
  chmodSync(file, 0o755)
  const r = await run('open', [file])
  if (!r.ok) throw new PrimerError("Couldn't open Terminal.")
}

/**
 * Give a box a folder the person picks: one that already has a board is shown as it is, otherwise
 * the box's pelota/ folder moves there. Null if they cancelled.
 */
export async function chooseFolder(boxId: string, scope?: string): Promise<{ folder: string; how: 'shown' | 'moved' } | null> {
  const ref = findBox(readState(scope), boxId)
  const picked = await pickFolder(ref.box.data.title)
  if (!picked) return null
  return { folder: picked, how: setFolder(boxId, picked) }
}

/** Open a file in its own app (a PDF in Preview, …). */
export async function openFile(path: string) {
  if (process.env.PELOTA_LAUNCH_LOG) return appendFileSync(process.env.PELOTA_LAUNCH_LOG, `open ${path}\n`)
  if (!(await run('open', [path])).ok) throw new PrimerError(`Couldn't open ${path}.`)
}

// Terminal lists its windows front to back. Match only tabs owned by this board's agent.
const focusSession = `on run devices
  if application "Terminal" is not running then return "missing"
  tell application "Terminal"
    repeat with w in windows
      repeat with t in tabs of w
        if (tty of t) is in devices then
          set selected of t to true
          set miniaturized of w to false
          set index of w to 1
          activate
          return "found"
        end if
      end repeat
    end repeat
  end tell
  return "missing"
end run`

export async function showTerminal(target?: Pick<Running, 'box' | 'agent'> & { session?: string }) {
  const log = process.env.PELOTA_LAUNCH_LOG
  if (target) {
    const devices = await sessionDevices(target.box, target.agent, target.session)
    if (!devices) throw new PrimerError('This session has ended. Reopen Agents to start a new one.')
    if (log) return appendFileSync(log, `show Terminal ${target.box} ${target.agent}\n`)
    if (devices.length) {
      const result = await run('/usr/bin/osascript', ['-e', focusSession, ...devices])
      if (!result.ok) throw new PrimerError('Couldn’t select the Terminal tab. Check Automation permissions in System Settings.')
      if (result.out === 'found') return
    }
    throw new PrimerError('No matching tab in Apple Terminal. Check where the agent was started or Option-click to open a new session.')
  }
  if (log) return appendFileSync(log, 'show Terminal\n')
  if (!(await run('open', ['-a', 'Terminal'])).ok) throw new PrimerError("Couldn't open Terminal.")
}

export async function revealFile(path: string) {
  if (process.env.PELOTA_LAUNCH_LOG) return appendFileSync(process.env.PELOTA_LAUNCH_LOG, `select ${path}\n`)
  if (!(await run('open', ['-R', path])).ok) throw new PrimerError(`Couldn't show ${path} in Finder.`)
}

const editors = { 'VS Code': ['Visual Studio Code', 'code'], Cursor: ['Cursor', 'cursor'] } as const
type Editor = keyof typeof editors

function preferredEditor(): Editor {
  const saved = readSettings()?.editor
  if (saved === 'VS Code' || saved === 'Cursor') return saved
  return /(?:^|\/)cursor(?:\s|$)/i.test(process.env.VISUAL || process.env.EDITOR || '') ? 'Cursor' : 'VS Code'
}

// Finder can launch a renamed or relocated VS Code even without 'code' on PATH.
// Check the publisher before using a CLI outside the usual Applications folders.
async function registeredVSCode() {
  if (process.env.PELOTA_LAUNCH_LOG) return process.env.PELOTA_TEST_VSCODE
  if (process.platform !== 'darwin') return
  const lookup = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `
    ObjC.import('AppKit')
    const app = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier('com.microsoft.VSCode')
    app.isNil() ? '' : app.path.js
  `], 2500)
  if (!lookup.ok || !lookup.out.startsWith('/') || !lookup.out.endsWith('.app')) return
  const requirement = 'anchor apple generic and identifier "com.microsoft.VSCode" and certificate leaf[subject.OU] = "UBF8T346G9"'
  if ((await run('/usr/bin/codesign', ['-v', '-R=' + requirement, lookup.out], 5000)).ok) return lookup.out
}

async function editorApp(editor: Editor) {
  const [app, bin] = editors[editor]
  const roots = [join(homedir(), 'Applications'), ...(process.env.PELOTA_LAUNCH_LOG ? [] : ['/Applications'])]
  // Some Cursor builds ship as Grok Build.app with the same CLI and URL protocol.
  const names = editor === 'Cursor' ? ['Grok Build', app] : [app]
  for (const name of names) {
    for (const dir of roots) {
      const path = join(dir, name + '.app')
      const cli = join(path, 'Contents/Resources/app/bin', bin)
      if (existsSync(cli)) return { path, cli, bin, label: name === 'Grok Build' ? name : editor }
    }
  }
  if (editor === 'VS Code') {
    const path = await registeredVSCode()
    if (!path) return
    const cli = join(path, 'Contents/Resources/app/bin', bin)
    if (existsSync(cli)) return { path, cli, bin, label: editor }
  }
}

// Read only the user-level registration. A configured server may be stopped.
function editorConfigured(editor: Editor) {
  const vscode = editor === 'VS Code'
  const path = join(homedir(), vscode ? 'Library/Application Support/Code/User/mcp.json' : '.cursor/mcp.json')
  try {
    const errors: ParseError[] = []
    const config = parse(readFileSync(path, 'utf8'), errors, { allowTrailingComma: true })
    const entry = config?.[vscode ? 'servers' : 'mcpServers']?.pelota
    return errors.length === 0 && typeof entry?.command === 'string' && Array.isArray(entry.args) &&
      entry.args.some((arg: unknown) => typeof arg === 'string' && basename(arg) === 'pelota-mcp.mjs' && existsSync(arg)) &&
      (!entry.command.startsWith('/') || existsSync(entry.command))
  } catch {
    return false
  }
}

export const editorStatuses = (box = '') => Promise.all((Object.keys(editors) as Editor[]).map(async name => {
  const app = await editorApp(name)
  const label = app?.label ?? (name === 'Cursor' ? 'Grok Build' : name)
  return { name, label, preferred: name === preferredEditor(), access: editorAccess(name, box), status: !app ? 'missing' : editorConfigured(name) ? 'configured' : 'available' }
}))

/** Hand the editor its own install prompt. Only Pelota supplies the executable and arguments. */
export async function connectEditor(editor: Editor) {
  const app = await editorApp(editor)
  if (!app) throw new PrimerError(`Install ${editor} in Applications and try again.`)
  const { root } = stableCopy()
  const server = join(root, 'plugin/server/pelota-mcp.mjs')
  if (!existsSync(server)) throw new PrimerError('Pelota’s MCP server is missing. Reinstall Pelota and try again.')
  // Finder-launched editors may have no Node on PATH. The Mac build carries its own.
  const config = { command: process.execPath, args: [server] }
  const url = editor === 'VS Code'
    ? 'vscode:mcp/install?' + encodeURIComponent(JSON.stringify({ name: 'pelota', ...config }))
    : 'cursor://anysphere.cursor-deeplink/mcp/install?name=pelota&config=' +
      encodeURIComponent(Buffer.from(JSON.stringify(config)).toString('base64'))
  const log = process.env.PELOTA_LAUNCH_LOG
  if (log) return appendFileSync(log, `editor-mcp ${url}\n`)
  if (!(await run('/usr/bin/open', ['-a', app.path, url])).ok) {
    throw new PrimerError(`Couldn't open MCP setup. Update ${app.label} and try again.`)
  }
}

/** Use the app's bundled CLI so no shell integration or extension is needed. */
export async function openEditor(folder: string, ref?: { file: string }, selected?: Editor) {
  const root = realpathSync(folder)
  let args = [root]
  if (ref) {
    const target = projectFile(root, ref.file)
    if (!target) throw new PrimerError("Can't open this file. Choose a file inside this project.")
    args = [target]
  }

  const preferCursor = preferredEditor() === 'Cursor'
  const log = process.env.PELOTA_LAUNCH_LOG
  const order: Editor[] = selected ? [selected] : preferCursor ? ['Cursor', 'VS Code'] : ['VS Code', 'Cursor']
  for (const editor of order) {
    const app = await editorApp(editor)
    if (!app) continue
    if (log) appendFileSync(log, `editor ${JSON.stringify([app.bin, ...args])}\n`)
    else if (!(await run(app.cli, args)).ok) throw new PrimerError(`Couldn't open ${app.label}. Try opening it from Applications.`)
    // Only a named choice in Agents sets the preference. A fallback is temporary.
    if (selected && !ref) saveSettings({ editor })
    return
  }
  throw new PrimerError('Install VS Code or Grok Build in Applications to open this in an editor.')
}

/** Show a folder in Finder. */
export async function revealFolder(folder: string) {
  if (process.env.PELOTA_LAUNCH_LOG) return appendFileSync(process.env.PELOTA_LAUNCH_LOG, `reveal ${folder}\n`)
  if (!(await run('open', [folder])).ok) throw new PrimerError(`Couldn't open ${folder}.`)
}

/** Open a local agent on a box. A box with no folder gets its own workspace folder first. */
/** Remember that an agent was opened on a board, so its header shows it right away (not only once it signs a card). */
function opened(boxId: string, name: string, scope?: string) {
  try {
    mutate((s) => {
      const { box } = findBox(s, boxId)
      if (!box.data.agents?.includes(name)) box.data.agents = [...(box.data.agents ?? []), name]
    }, scope)
  } catch {
    // only a header dot
  }
}

// Use the first agent launch as the invitation. A declined offer stays declined
// even if the person later opens the other agent or archives every note.
function offerSetup({ board, box }: BoxRef): boolean {
  const d = box.data
  if (d.workspace || d.sample || d.agents?.length || d.archived || d.conflict || d.newer) return false
  if (childrenOf(board, box.id).some((n) => n.type !== 'file' || !n.data.guide)) return false
  try {
    return readdirSync(d.folder).some((name) => name !== 'pelota' && !name.startsWith('.'))
  } catch {
    return false
  }
}

const invitation = 'Ask me if I want a few post-its on my Pelota board showing what this project does and where to start in the code. Wait for my answer.'

export async function launch(agent: AgentId, boxId: string, scope?: string): Promise<{ folder: string; linked: boolean; connected?: boolean }> {
  if (process.platform !== 'darwin' && !process.env.PELOTA_LAUNCH_LOG) {
    throw new PrimerError('Opening agents from the canvas works on macOS for now.')
  }
  const ref = findBox(readState(scope), boxId)
  const folder = ref.box.data.folder
  const title = ref.box.data.title || 'Untitled'
  if (!existsSync(folder)) {
    // A workspace Pelota made (~/Pelota/…) is simply made again; a repo that moved needs the person.
    if (folder.startsWith(workspaceRoot() + '/')) mkdirSync(folder, { recursive: true })
    else throw new PrimerError(`“${title}” can't find its folder, ${folder.replace(homedir(), '~')}. Click Folder missing on the board to choose where it went.`)
  }
  const first = offerSetup(ref)
  const linked = false
  // The box's MCP servers come along (GitHub, …), so the agent can use them right away.
  const servers = boxSources(ref.board, boxId).filter((s): s is Mcp => s.kind === 'mcp')
  const { args, warn } = mcpArgs(agent, servers)
  const pre = warn ? `${warn}\n` : ''
  if (agent === 'opencode') {
    // Scope the MCP connection to this process. Leave the user's OpenCode files alone.
    const prompt = 'Use pelota_get_board for the current folder. ' + (first ? invitation : 'If there are changes since your last session, say what changed and who changed it. Otherwise briefly summarize the board. Wait for me.')
    const command = `${pre}PELOTA_BOX=${quote(boxId)} ${args} opencode --prompt ${quote(prompt)}`
    await inTerminal(folder, command)
    opened(boxId, 'OpenCode', scope)
    return { folder, linked }
  }
  if (agent === 'claude-code') {
    // The plugin's session hook loads the box (PELOTA_BOX wins over the folder link). Not
    // installed yet: install it now. Installed: refresh its copy if Pelota changed since.
    let connected = !claudeConnected()
    if (connected) await connectAgent('claude-code')
    else await refreshClaudePlugin()
    // A refresh that failed leaves no plugin: install it again (this explains plainly if it can't).
    if (!connected && !claudeConnected()) {
      await connectAgent('claude-code')
      connected = true
    }
    await inTerminal(folder, `${pre}PELOTA_BOX=${quote(boxId)} claude${args}${first ? ' ' + quote(invitation) : ''}`)
    opened(boxId, 'Claude Code', scope)
    return { folder, linked, connected }
  }
  // Codex not connected yet (never, or its config was reset): connect it now, so sessions started
  // outside Pelota load boards too.
  const connected = !codexConnected()
  if (connected) await connectAgent('codex')
  // Codex starts with a short message that loads the box (its session hook loads it too, once
  // trusted); how goes in developer_instructions, so the person's first line reads as theirs.
  // Pelota's MCP server also comes on the command line, in case the config can't be read.
  // When Codex runs Pelota's session hook, the board is already in its context: Codex starts
  // quietly like Claude Code, except for the first project invitation.
  const quiet = codexHookTrusted()
  const instructions = quiet || first
    ? [
        `This session was opened from Pelota on the board "${title}" (id ${boxId}); you're in its folder.`,
        `The board is in your context from Pelota's session hook (if it isn't, call the pelota get_board tool with board "${boxId}" before answering). Follow its AGENTS.md.`,
        `Wait for the person to say what they want; don't change any files or the board until then. Once you're working on a request, keep the board's post-its current.`,
      ].join(' ')
    : [
    `This session was opened from Pelota on the board "${title}" (id ${boxId}); you're in its folder.`,
    `Start by reading the board: it's in your context if Pelota's session hook ran; if not, call the pelota get_board tool with board "${boxId}". Follow its AGENTS.md.`,
    `Then reply in one or two lines: that the board is loaded and what it holds (for example: "Loaded ${title}: 5 post-its, 2 sketches, 3 text files, GitHub."), plus the project's goal only if the board states one.`,
    `If the board's context lists what changed since your last session, add one line saying what changed and who changed it (for example: "Since last time: Claude Code added 2 post-its; you changed 1.").`,
    `Don't otherwise summarise or interpret the post-its, and don't suggest next steps. Ask what they'd like to work on, and wait for the person to say what they want; don't change any files or the board until then.`,
    `Once you're working on a request, keep the board's post-its current.`,
  ].join(' ')
  const config = [`mcp_servers.pelota.command="sh"`, `mcp_servers.pelota.args=${JSON.stringify([RUN, MCP])}`, `developer_instructions=${JSON.stringify(instructions)}`]
  const primer = config.map((c) => ` -c ${quote(c)}`).join('')
  const message = first ? invitation : quiet ? '' : `Load the Pelota board “${title}”.`
  const prompt = message ? ' ' + quote(message) : ''
  // After Codex exits, save the conversation into the box (Codex has no session hooks).
  const importer = `sh ${quote(RUN)} ${quote(IMPORTER)} ${quote(boxId)} "$started"`
  await inTerminal(folder, `${pre}started=$(($(date +%s) * 1000))\nPELOTA_BOX=${quote(boxId)} codex${primer}${args}${prompt}\n${importer}`)
  opened(boxId, 'Codex', scope)
  return { folder, linked, connected }
}

// ---------- A folder dropped on the canvas ----------
// Browsers give a dropped folder's name and what's in it, never its path. Pelota looks for folders
// with that name (Spotlight, then the usual project places) and keeps the one whose contents match.

const PLACES = ['', 'Desktop', 'Documents', 'Downloads', 'Developer', 'code', 'Code', 'Projects', 'projects', 'src', 'dev', 'repos', 'Sites', 'GitHub', 'Documents/GitHub', 'Documents/Projects', 'Pelota']

/** Candidate folders named `name`. PELOTA_FIND_ROOTS (colon-separated) replaces the search in tests. */
export async function foldersNamed(name: string): Promise<string[]> {
  const found = new Set<string>()
  const look = (root: string, depth: number) => {
    const direct = join(root, name)
    if (isDir(direct)) found.add(direct)
    if (depth > 0) for (const sub of dirsIn(root)) look(join(root, sub), depth - 1)
  }
  if (process.env.PELOTA_FIND_ROOTS) {
    for (const root of process.env.PELOTA_FIND_ROOTS.split(':')) look(root, 2)
    return [...found]
  }
  const home = homedir()
  if (process.platform === 'darwin') {
    const q = `kMDItemFSName == "${name.replace(/["\\*]/g, '\\$&')}"c && kMDItemContentType == "public.folder"`
    const r = await new Promise<string>((done) => execFile('mdfind', ['-onlyin', home, q], { timeout: 4000 }, (_e, out) => done(out ?? '')))
    for (const p of r.split('\n')) if (p && !p.includes('/.Trash/') && !p.includes('/Library/')) found.add(p)
  }
  for (const place of PLACES) look(join(home, place), place ? 1 : 0)
  return [...found]
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
const dirsIn = (dir: string) => {
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules').map((d) => d.name)
  } catch {
    return []
  }
}

/** The folder on this Mac that the browser dropped: same name, same contents. Null if unsure. */
export async function findDroppedFolder(name: string, entries: string[]): Promise<string | null> {
  const want = new Set(entries.filter((e) => e !== '.DS_Store'))
  let best: { path: string; score: number } | null = null
  let tie = false
  for (const path of await foldersNamed(name)) {
    let have: string[]
    try {
      // A browser may omit .git from the drop. On a small clone that alone can sink the match.
      have = readdirSync(path).filter((e) => e !== '.DS_Store' && (e !== '.git' || want.has('.git')))
    } catch {
      continue
    }
    const both = have.filter((e) => want.has(e)).length
    const all = new Set([...have, ...want]).size
    const score = all ? both / all : 1
    if (best && Math.abs(score - best.score) < 1e-9) tie = true
    else if (!best || score > best.score) {
      best = { path, score }
      tie = false
    }
  }
  // An empty folder (or one with few files) can't be told apart from another with the same name.
  if (!best || tie || best.score < 0.8) return null
  return best.path
}

/**
 * A folder dropped on the canvas becomes a board there (showing the board already in it, if any).
 * When the folder can't be found for sure, the folder picker asks. Null if the person cancelled.
 */
export async function dropFolder(o: { name: string; entries: string[]; canvas?: string; x: number; y: number }): Promise<{ box: string; folder: string; existed: boolean; canvas?: string; archived?: boolean } | null> {
  const folder = (await findDroppedFolder(o.name, o.entries)) ?? (await pickFolder(o.name, `Where is “${o.name}”? Choose it to make it a board`))
  if (!folder) return null
  const path = resolve(folder)
  for (const canvas of canvasIndex().canvases) {
    const owner = canvas.boxes.find(b => b.folder === path)
    if (owner) return { box: owner.id, folder: path, existed: true, canvas: canvas.id, archived: canvas.archived }
  }
  const title = existingTitle(folder) || basename(folder)
  const { result } = mutate((s) => {
    const ref = createBox(s, { title, board: o.canvas, folder }).ref
    ref.box.position = { x: Math.round(o.x), y: Math.round(o.y) }
    return ref.box.id
  })
  return { box: result, folder: resolve(folder), existed: false }
}
