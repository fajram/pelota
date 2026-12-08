// Drag Claude Code or Codex onto a box → it opens in Terminal in the box's folder, with the box
// loaded. A box with no folder gets its own workspace (~/Primer/<title>), linked to it.
//
// Tests: PRIMER_LAUNCH_LOG=<file> records what would run instead of running it, and
// PRIMER_PICK_FOLDER=<path> answers the folder picker.
import { execFile } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allBoxes, boxSources, type PrimerState, type Source } from '../src/model.ts'
import { mutate, readState } from './db.ts'
import { findBox, linkFolder, PrimerError, unlinkFolder } from './ops.ts'

export type DockAgent = { id: AgentId; name: string; installed: boolean }
type AgentId = 'claude-code' | 'codex'

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const RUN = join(ROOT, 'plugin/server/run.sh')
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

export async function pickFolder(title: string): Promise<string | null> {
  if (process.env.PRIMER_LAUNCH_LOG) return process.env.PRIMER_PICK_FOLDER ?? null
  const prompt = `Choose the folder for “${title || 'Untitled'}”`.replace(/"/g, '\\"')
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
 * A box's own workspace, for boxes with no folder: ~/Primer/<title>. Reuses the folder if no
 * other box uses it; otherwise adds a number.
 */
function workspaceFor(state: PrimerState, boxId: string, title: string): string {
  const base = join(homedir(), 'Primer')
  const name = title.replace(/[/:\\]/g, '-').replace(/^\.+/, '').trim().slice(0, 80) || 'Untitled'
  const taken = (dir: string) => allBoxes(state).some((b) => b.box.id !== boxId && b.box.data.folders.includes(dir))
  let dir = join(base, name)
  for (let i = 2; taken(dir); i++) dir = join(base, `${name} ${i}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

/** Replace a box's folder with one the person picks. Returns it, or null if they cancelled. */
export async function chooseFolder(boxId: string): Promise<string | null> {
  const ref = findBox(readState(), boxId)
  const picked = await pickFolder(ref.box.data.title)
  if (!picked) return null
  mutate((s) => {
    for (const f of findBox(s, boxId).box.data.folders) unlinkFolder(s, boxId, f)
    linkFolder(s, boxId, picked)
  })
  return picked
}

/** Show a folder in Finder. */
export async function revealFolder(folder: string) {
  if (process.env.PRIMER_LAUNCH_LOG) return appendFileSync(process.env.PRIMER_LAUNCH_LOG, `reveal ${folder}\n`)
  if (!(await run('open', [folder])).ok) throw new PrimerError(`Couldn't open ${folder}.`)
}

/** Open a local agent on a box. A box with no folder gets its own workspace folder first. */
export async function launch(agent: AgentId, boxId: string): Promise<{ folder: string; linked: boolean }> {
  if (process.platform !== 'darwin' && !process.env.PRIMER_LAUNCH_LOG) {
    throw new PrimerError('Opening agents from the canvas works on macOS for now.')
  }
  const ref = findBox(readState(), boxId)
  let folder = ref.box.data.folders[0]
  let linked = false
  if (folder && !existsSync(folder)) {
    // A workspace Primer made (~/Primer/…) is simply made again; a repo that moved needs the person.
    if (folder.startsWith(join(homedir(), 'Primer') + '/')) mkdirSync(folder, { recursive: true })
    else throw new PrimerError(`${folder} doesn't exist anymore. Click the folder on the board to choose another.`)
  }
  if (!folder) {
    const dir = workspaceFor(readState(), boxId, ref.box.data.title)
    mutate((s) => linkFolder(s, boxId, dir))
    folder = dir
    linked = true
  }
  const title = ref.box.data.title || 'Untitled'
  // The box's MCP servers come along (GitHub, …), so the agent can use them right away.
  const servers = boxSources(ref.board, boxId).filter((s): s is Mcp => s.kind === 'mcp')
  const { args, warn } = mcpArgs(agent, servers)
  const pre = warn ? `${warn}\n` : ''
  if (agent === 'claude-code') {
    // The plugin's session hook loads the box (PRIMER_BOX wins over the folder link).
    await inTerminal(folder, `${pre}PRIMER_BOX=${quote(boxId)} claude${args}`)
  } else {
    // Codex has no session hook, so it starts with a prompt that loads the box.
    const prompt = `Load my Primer board "${title}" (call the primer get_board tool with board "${boxId}") and follow its AGENTS.md. Then tell me in a few lines where things stand and what's next.`
    // After Codex exits, save the conversation into the box (Codex has no session hooks).
    const importer = `sh ${quote(RUN)} ${quote(IMPORTER)} ${quote(boxId)} "$started"`
    await inTerminal(folder, `${pre}started=$(($(date +%s) * 1000))\nPRIMER_BOX=${quote(boxId)} codex${args} ${quote(prompt)}\n${importer}`)
  }
  return { folder, linked }
}
