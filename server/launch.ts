// Drag Claude Code or Codex onto a box → it opens in Terminal in the box's folder, with the box
// loaded. Every box has a folder: a project the person picked, or its own ~/Primer/<title>.
//
// Tests: PRIMER_LAUNCH_LOG=<file> records what would run instead of running it, and
// PRIMER_PICK_FOLDER=<path> answers the folder picker.
import { execFile } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allBoxes, boxSources, type Source } from '../src/model.ts'
import { claudeConnected, codexConnected, connectAgent, refreshClaudePlugin } from './connect.ts'
import { mutate, readState, setFolder } from './db.ts'
import { existingTitle, workspaceRoot } from './folders.ts'
import { createBox, findBox, PrimerError } from './ops.ts'

export type DockAgent = { id: AgentId; name: string; installed: boolean }
type AgentId = 'claude-code' | 'codex'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const RUN = join(ROOT, 'plugin/server/run.sh')
const MCP = join(ROOT, 'plugin/server/primer-mcp.mjs')
const IMPORTER = join(ROOT, 'plugin/server/primer-codex-import.mjs')

const run = (cmd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile(cmd, args, { timeout: 10 * 60_000 }, (err, stdout) => resolve({ ok: !err, out: stdout.trim() })),
  )
const has = async (bin: string) => (await run('sh', ['-c', `command -v ${bin}`])).ok

/** The two agents, and whether each is installed. */
export async function dockAgents(): Promise<DockAgent[]> {
  const [claude, codex] = await Promise.all([has('claude'), has('codex')])
  return [
    { id: 'claude-code', name: 'Claude Code', installed: claude },
    { id: 'codex', name: 'Codex', installed: codex },
  ]
}

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

type Mcp = Extract<Source, { kind: 'mcp' }>
/** A server name both agents accept. */
const serverName = (m: Mcp, taken: Set<string>) => {
  let n = m.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'mcp'
  if (n === 'primer') n = 'primer-mcp'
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
  if (!servers.length) return { args: '', warn: '' }
  const taken = new Set<string>()
  const named = servers.map((m) => ({ m, name: serverName(m, taken), env: envName(m) }))
  const warn = named
    .filter((x) => x.env)
    .map((x) => `[ -z "\${${x.env}:-}" ] && echo "Primer: \\$${x.env} isn't set, so ${x.m.name.replace(/["$`\\]/g, '')} won't connect. Add export ${x.env}=… to ~/.zshrc."`)
    .join('\n')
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
  if (process.env.PRIMER_LAUNCH_LOG) {
    // Tests: PRIMER_PICK_FILE (if it exists) names the folder to answer with, else PRIMER_PICK_FOLDER.
    const file = process.env.PRIMER_PICK_FILE
    if (file && existsSync(file)) return readFileSync(file, 'utf8').trim() || null
    return process.env.PRIMER_PICK_FOLDER ?? null
  }
  const prompt = (ask ?? `Choose the folder for “${title || 'Untitled'}”`).replace(/"/g, '\\"')
  const r = await run('osascript', ['-e', `POSIX path of (choose folder with prompt "${prompt}")`])
  return r.ok && r.out ? r.out.replace(/\/$/, '') : null // not ok: the person cancelled
}

/** Run a shell command in a new Terminal window (via a self-deleting .command file). */
async function inTerminal(folder: string, command: string) {
  const script = `#!/bin/sh\nrm -f "$0"\ncd ${quote(folder)} || { echo "Primer: couldn't open ${folder.replace(/["$`\\]/g, '')}"; exit 1; }\nclear\n${command}\n`
  if (process.env.PRIMER_LAUNCH_LOG) return appendFileSync(process.env.PRIMER_LAUNCH_LOG, `terminal ${folder} :: ${command}\n`)
  const file = join(tmpdir(), `primer-${Date.now()}.command`)
  writeFileSync(file, script)
  chmodSync(file, 0o755)
  const r = await run('open', [file])
  if (!r.ok) throw new PrimerError("Couldn't open Terminal.")
}

/**
 * Give a box a folder the person picks: one that already has a board is shown as it is, otherwise
 * the box's primer/ folder moves there. Null if they cancelled.
 */
export async function chooseFolder(boxId: string): Promise<{ folder: string; how: 'shown' | 'moved' } | null> {
  const ref = findBox(readState(), boxId)
  const picked = await pickFolder(ref.box.data.title)
  if (!picked) return null
  return { folder: picked, how: setFolder(boxId, picked) }
}

/** Open a file in its own app (a PDF in Preview, …). */
export async function openFile(path: string) {
  if (process.env.PRIMER_LAUNCH_LOG) return appendFileSync(process.env.PRIMER_LAUNCH_LOG, `open ${path}\n`)
  if (!(await run('open', [path])).ok) throw new PrimerError(`Couldn't open ${path}.`)
}

/** Show a folder in Finder. */
export async function revealFolder(folder: string) {
  if (process.env.PRIMER_LAUNCH_LOG) return appendFileSync(process.env.PRIMER_LAUNCH_LOG, `reveal ${folder}\n`)
  if (!(await run('open', [folder])).ok) throw new PrimerError(`Couldn't open ${folder}.`)
}

/** Open a local agent on a box. A box with no folder gets its own workspace folder first. */
export async function launch(agent: AgentId, boxId: string): Promise<{ folder: string; linked: boolean; connected?: boolean }> {
  if (process.platform !== 'darwin' && !process.env.PRIMER_LAUNCH_LOG) {
    throw new PrimerError('Opening agents from the canvas works on macOS for now.')
  }
  const ref = findBox(readState(), boxId)
  const folder = ref.box.data.folder
  if (!existsSync(folder)) {
    // A workspace Primer made (~/Primer/…) is simply made again; a repo that moved needs the person.
    if (folder.startsWith(workspaceRoot() + '/')) mkdirSync(folder, { recursive: true })
    else throw new PrimerError(`${folder} doesn't exist anymore. Click the folder on the board to choose another.`)
  }
  const linked = false
  const title = ref.box.data.title || 'Untitled'
  // The box's MCP servers come along (GitHub, …), so the agent can use them right away.
  const servers = boxSources(ref.board, boxId).filter((s): s is Mcp => s.kind === 'mcp')
  const { args, warn } = mcpArgs(agent, servers)
  const pre = warn ? `${warn}\n` : ''
  if (agent === 'claude-code') {
    // The plugin's session hook loads the box (PRIMER_BOX wins over the folder link). Not
    // installed yet: install it now. Installed: refresh its copy if Primer changed since.
    const connected = !claudeConnected()
    if (connected) await connectAgent('claude-code')
    else await refreshClaudePlugin()
    await inTerminal(folder, `${pre}PRIMER_BOX=${quote(boxId)} claude${args}`)
    return { folder, linked, connected }
  }
  // Codex not connected yet (never, or its config was reset): connect it now, so sessions started
  // outside Primer load boards too.
  const connected = !codexConnected()
  if (connected) await connectAgent('codex')
  // Codex has no session hook, so it starts with a short message that loads the box; how to do it
  // goes in developer_instructions, so the person's first line reads as theirs. Primer's MCP server
  // also comes on the command line, so this session has it even if the config can't be read.
  const instructions = [
    `This session was opened from Primer on the board "${title}" (id ${boxId}); you're in its folder.`,
    `Start by calling the primer get_board tool with board "${boxId}", follow its AGENTS.md, and read what's on it.`,
    `Then reply in one or two lines: that the board is loaded and what it holds (for example: "Loaded ${title}: 5 post-its, 2 sketches, 3 text files, GitHub."), plus the project's goal only if the board states one.`,
    `Don't summarise or interpret the post-its and don't suggest next steps. Ask what they'd like to work on, and wait for the person to say what they want; don't change any files or the board until then.`,
    `Once you're working on a request, keep the board's post-its current.`,
  ].join(' ')
  const config = [`mcp_servers.primer.command="sh"`, `mcp_servers.primer.args=${JSON.stringify([RUN, MCP])}`, `developer_instructions=${JSON.stringify(instructions)}`]
  const primer = config.map((c) => ` -c ${quote(c)}`).join('')
  const prompt = `Load the Primer board “${title}”.`
  // After Codex exits, save the conversation into the box (Codex has no session hooks).
  const importer = `sh ${quote(RUN)} ${quote(IMPORTER)} ${quote(boxId)} "$started"`
  await inTerminal(folder, `${pre}started=$(($(date +%s) * 1000))\nPRIMER_BOX=${quote(boxId)} codex${primer}${args} ${quote(prompt)}\n${importer}`)
  return { folder, linked, connected }
}

/**
 * The first board: for a project folder the person picks (named after it; its AGENTS.md or
 * CLAUDE.md is the board's), or a blank one in ~/Primer. Null if they cancelled.
 */
export async function startProject(pick: boolean, canvas?: string): Promise<{ box: string; title: string; imported: string | null } | null> {
  let folder: string | null = null
  if (pick) {
    folder = await pickFolder('', 'Choose your project folder (like a repo)')
    if (!folder) return null
  }
  const title = (folder && existingTitle(folder)) || (folder ? basename(folder) : 'My project')
  const guide = folder ? ['AGENTS.md', 'CLAUDE.md'].find((n) => existsSync(join(folder, n))) : undefined
  const { result } = mutate((s) => createBox(s, { title, board: canvas, folder: folder ?? undefined }).ref.box.id)
  return { box: result, title, imported: guide ?? null }
}

// ---------- A folder dropped on the canvas ----------
// Browsers give a dropped folder's name and what's in it, never its path. Primer looks for folders
// with that name (Spotlight, then the usual project places) and keeps the one whose contents match.

const PLACES = ['', 'Desktop', 'Documents', 'Downloads', 'Developer', 'code', 'Code', 'Projects', 'projects', 'src', 'dev', 'repos', 'Sites', 'GitHub', 'Documents/GitHub', 'Documents/Projects', 'Primer']

/** Candidate folders named `name`. PRIMER_FIND_ROOTS (colon-separated) replaces the search in tests. */
async function foldersNamed(name: string): Promise<string[]> {
  const found = new Set<string>()
  const look = (root: string, depth: number) => {
    const direct = join(root, name)
    if (isDir(direct)) found.add(direct)
    if (depth > 0) for (const sub of dirsIn(root)) look(join(root, sub), depth - 1)
  }
  if (process.env.PRIMER_FIND_ROOTS) {
    for (const root of process.env.PRIMER_FIND_ROOTS.split(':')) look(root, 2)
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
      have = readdirSync(path).filter((e) => e !== '.DS_Store')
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
export async function dropFolder(o: { name: string; entries: string[]; canvas?: string; x: number; y: number }): Promise<{ box: string; folder: string; existed: boolean } | null> {
  const folder = (await findDroppedFolder(o.name, o.entries)) ?? (await pickFolder(o.name, `Where is “${o.name}”? Choose it to make it a board`))
  if (!folder) return null
  const state = readState()
  const owner = allBoxes(state).find((b) => b.box.data.folder === resolve(folder))
  if (owner) return { box: owner.box.id, folder: owner.box.data.folder, existed: true }
  const title = existingTitle(folder) || basename(folder)
  const { result } = mutate((s) => {
    const ref = createBox(s, { title, board: o.canvas, folder }).ref
    ref.box.position = { x: Math.round(o.x), y: Math.round(o.y) }
    return ref.box.id
  })
  return { box: result, folder: resolve(folder), existed: false }
}
