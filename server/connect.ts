// One-click setup for the two agents Pelota supports: Claude Code and Codex.
//
// Claude Code: the Pelota plugin (MCP server + a session hook that loads the box + /pelota:*
// commands), installed through its CLI.
// Codex: Pelota's MCP server in ~/.codex/config.toml, plus a short block in Codex's global
// ~/.codex/AGENTS.md telling it to load the box at the start of a task and keep it current
// (Codex has no session hooks, so this is how it gets the same behavior).
import { selectionGuide } from './selection.ts'
import { codeReferenceGuide } from '../src/codeRefs.ts'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type AgentId = 'claude-code' | 'codex'
export type AgentStatus = { id: AgentId; name: string; status: 'connected' | 'ready' | 'missing'; note: string }

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const RUN = join(ROOT, 'plugin/server/run.sh')
const MCP = join(ROOT, 'plugin/server/pelota-mcp.mjs')

const run = (cmd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile(cmd, args, { timeout: 60_000 }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}` })),
  )
const has = async (bin: string) => (await run('sh', ['-c', `command -v ${bin}`])).ok

const codexDir = () => join(homedir(), '.codex')
const codexConfig = () => join(codexDir(), 'config.toml')
const codexAgentsMd = () => join(codexDir(), 'AGENTS.md')
const codexHooks = () => join(codexDir(), 'hooks.json')
/** Claude Code's /pelota:<command>s, which Codex gets as skills ($pelota-<command>). */
const COMMANDS = ['tidy', 'stack']
/** Skills an older Pelota wrote under another name, removed when Codex is connected again. */
const RETIRED = ['consolidate']
const codexSkillDir = (command: string) => join(codexDir(), 'skills', `pelota-${command}`)
const codexSkill = (command: string) => join(codexSkillDir(command), 'SKILL.md')
/** Skills Primer (Pelota's old name) wrote, removed when Codex is connected again. */
const primerSkills = () => ['tidy', 'consolidate'].map((c) => join(codexDir(), 'skills', `primer-${c}`))
const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '')

/**
 * What went wrong the last time Pelota set up each agent, in plain words. The dock shows it on the
 * agent's icon until a later attempt works.
 */
const problems = new Map<AgentId, string>()
export const agentProblem = (id: AgentId) => problems.get(id)

/** The last line a CLI printed, for an error message (its own wording, without the noise). */
const lastLine = (out: string) => out.trim().split('\n').at(-1)?.replace(/^(error|✘|x)\s*:?\s*/i, '').trim() ?? ''
const tilde = (path: string) => path.replace(homedir(), '~')
/** Write a file Codex reads, or explain plainly why it couldn't be written. */
function writeCodexFile(path: string, text: string) {
  try {
    writeFileSync(path, text)
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code
    const why = code === 'EACCES' || code === 'EPERM' ? "Pelota isn't allowed to change it" : code === 'EROFS' ? "it's on a read-only disk" : (e as Error).message
    const message = `Couldn't connect Codex: ${tilde(path)} can't be changed (${why}).`
    problems.set('codex', message)
    throw new Error(message)
  }
}

const BEGIN = '<!-- pelota:begin -->'
const END = '<!-- pelota:end -->'
/** What Codex reads before every task, so it loads the box and keeps it current. */
const CODEX_GUIDE = `${BEGIN}
## Pelota (project context shared with Claude Code)

When the \`pelota\` MCP tools are available:
- At the start of a task, unless the board is already in your context, call \`get_board\` with \`folder\` set to the current working directory (or the board named in the request) and follow the board's AGENTS.md. Its post-its are the project's current state.
- ${selectionGuide}
- ${codeReferenceGuide}
- Keep the board current as you work. Check existing post-its first. Skip unchanged points, use update_note for a revised decision and add_note only for a new decision or agreed next step. Respect pins, human corrections and headings. Move finished tasks to Done or Completed if present, otherwise use archive_note. Add a follow-up only if agreed. Do this before you finish a meaningful piece of work; leave the board alone after a question or a trivial change, and keep your own suggestions for next steps in your reply (with no next step agreed, write none: don't note that there isn't one).
- If no board is linked to this folder and the work belongs to a project, offer to link one (\`link_folder\`).
- When the person asks to tidy, save or organize the board, use the \`pelota-tidy\` skill; to stack it (or the cards selected on it), \`pelota-stack\`.
${END}`

/**
 * A plugin command as a Codex skill: the same steps, from the plugin's command file, so the two
 * agents do it the same way.
 */
function codexSkillText(command: string): string {
  const file = read(join(ROOT, 'plugin', 'commands', `${command}.md`))
  const description = /^description: (.+)$/m.exec(file)?.[1] ?? ''
  const body = file.replace(/^---[\s\S]*?---\s*/, '').replace(' ("$ARGUMENTS")', '').trim()
  return `---\nname: pelota-${command}\ndescription: ${JSON.stringify(description)}\n---\n\n${body}\n`
}

/**
 * Pelota's tools Codex runs without asking: reading boards and keeping their post-its and files
 * current, all inside pelota/. Ones that change other folders (link_folder, create_board,
 * update_agents_md) still ask.
 */
const APPROVED = ['list_boards', 'get_board', 'get_selection', 'search', 'read_file', 'tidy_board', 'add_note', 'update_note', 'remove_note', 'archive_note', 'add_heading', 'move_note', 'add_source', 'write_file', 'arrange_board', 'stack_board']
const tomlTools = `tools = { ${APPROVED.map((t) => `${t} = { approval_mode = "approve" }`).join(', ')} }`
const tomlSection = `[mcp_servers.pelota]\ncommand = "sh"\nargs = [${JSON.stringify(RUN)}, ${JSON.stringify(MCP)}]\n${tomlTools}\n`
// Both remove Primer's entries too (Pelota's old name), so connecting replaces them.
const withoutSection = (toml: string) => toml.replace(/^\[mcp_servers\.(?:pelota|primer)\][\s\S]*?(?=^\[|(?![\s\S]))/gm, '').trimEnd()
const withoutGuide = (md: string) => md.replace(/\n*<!-- (?:pelota|primer):begin -->[\s\S]*?<!-- (?:pelota|primer):end -->\n*/g, '\n').trim()

// Codex's hooks (hooks.json): load the board when a session starts, and send Codex back to update
// it before stopping. Codex runs a hook only once the person has trusted it, and asks at startup.
type HookGroup = { matcher?: string; hooks: { type: string; command: string; timeout?: number }[] }
type HooksFile = { hooks?: Record<string, HookGroup[]> }
const hookCommand = (script: string) => `sh ${JSON.stringify(RUN)} ${JSON.stringify(join(ROOT, 'plugin/server', script))}`
const CODEX_HOOKS: Record<string, HookGroup> = {
  SessionStart: { hooks: [{ type: 'command', command: hookCommand('pelota-hook.mjs'), timeout: 10 }] },
  Stop: { hooks: [{ type: 'command', command: hookCommand('pelota-stop.mjs'), timeout: 10 }] },
}
const isPelotaHook = (g: HookGroup) => g.hooks?.some((h) => /pelota-(hook|stop)\.mjs/.test(h.command ?? ''))

/** ~/.codex/hooks.json, or a plain error if it isn't valid JSON (it's the person's file: not overwritten). */
function readCodexHooks(): HooksFile {
  const text = read(codexHooks())
  try {
    return text.trim() ? (JSON.parse(text) as HooksFile) : {}
  } catch {
    const message = `Couldn't connect Codex: ${tilde(codexHooks())} isn't valid JSON. Fix or remove it, then open Codex from the board’s Agents menu.`
    problems.set('codex', message)
    throw new Error(message)
  }
}

/** The hooks file without Pelota's hooks; with them too when `add`. Everyone else's hooks are kept. */
function codexHooksText(add: boolean): string {
  const file = readCodexHooks()
  const hooks: Record<string, HookGroup[]> = {}
  for (const [event, groups] of Object.entries(file.hooks ?? {})) {
    const kept = (groups ?? []).filter((g) => !isPelotaHook(g))
    if (kept.length) hooks[event] = kept
  }
  if (add) for (const [event, group] of Object.entries(CODEX_HOOKS)) hooks[event] = [...(hooks[event] ?? []), group]
  return `${JSON.stringify({ ...file, hooks }, null, 2)}\n`
}

const hasCodexHooks = () => {
  try {
    const hooks = (JSON.parse(read(codexHooks()) || '{}') as HooksFile).hooks ?? {}
    return Object.entries(CODEX_HOOKS).every(([event, g]) => hooks[event]?.some((h) => JSON.stringify(h) === JSON.stringify(g)))
  } catch {
    return false
  }
}

/** Codex is connected when its MCP server entry (with the tools it may run), the guide, the hooks and the current skills are in place. */
export const codexConnected = () =>
  /^\[mcp_servers\.pelota\]/m.test(read(codexConfig())) &&
  read(codexConfig()).includes(tomlTools) &&
  read(codexAgentsMd()).includes(BEGIN) &&
  hasCodexHooks() &&
  COMMANDS.every((c) => read(codexSkill(c)) === codexSkillText(c))

/**
 * Codex runs Pelota's session hook (it was trusted, and the trusted hook is still the one in
 * hooks.json): then a session loads its board without being asked. Codex records trust per hook in
 * config.toml as `[hooks.state."<hooks.json>:session_start:<group>:<hook>"]`.
 */
export function codexHookTrusted(): boolean {
  const groups = readCodexHooksQuietly().hooks?.SessionStart ?? []
  const at = groups.findIndex(isPelotaHook)
  if (at < 0 || groups[at].hooks[0]?.command !== CODEX_HOOKS.SessionStart.hooks[0].command) return false
  const key = `[hooks.state.${JSON.stringify(`${codexHooks()}:session_start:${at}:0`)}]`
  const config = read(codexConfig())
  const from = config.indexOf(key)
  if (from < 0) return false
  const table = config.slice(from + key.length).split(/^\[/m)[0]
  return /^\s*trusted_hash\s*=/m.test(table)
}
const readCodexHooksQuietly = (): HooksFile => {
  try {
    return JSON.parse(read(codexHooks()) || '{}') as HooksFile
  } catch {
    return {}
  }
}

export async function agentStatuses(): Promise<AgentStatus[]> {
  // Claude Code: is the plugin installed and enabled? A refresh in progress uninstalls it for a moment:
  // wait for it, or the dock would say "ready" while the plugin is being put back.
  let claude: AgentStatus['status'] = 'missing'
  if (await has('claude')) {
    if (refreshing) await refreshing
    const plugin = await listedPlugin()
    claude = (plugin ? plugin.enabled : claudeConnected()) ? 'connected' : 'ready'
  }
  // Codex: both the MCP server and the guide must be in place.
  let codex: AgentStatus['status'] = (await has('codex')) || existsSync(codexDir()) ? 'ready' : 'missing'
  if (codex === 'ready' && codexConnected()) codex = 'connected'
  return [
    { id: 'claude-code', name: 'Claude Code', status: claude, note: 'Loads the board in every session, keeps it current' },
    { id: 'codex', name: 'Codex', status: codex, note: 'Loads the board at the start of a task, keeps it current' },
  ]
}

export async function connectAgent(id: AgentId): Promise<void> {
  if (id === 'claude-code') {
    // Primer's marketplace is this same folder under the old name: while it's there, adding the
    // folder again changes nothing and pelota@pelota isn't found.
    await retirePrimerPlugin()
    const add = await run('claude', ['plugin', 'marketplace', 'add', ROOT])
    let r = add.ok || /already/i.test(add.out) ? await run('claude', ['plugin', 'install', 'pelota@pelota']) : add
    // A marketplace Claude Code read before the plugin was renamed: read it again, and retry once.
    if (!r.ok && !/already/i.test(r.out) && /not found in marketplace|out of date/i.test(r.out)) {
      await run('claude', ['plugin', 'marketplace', 'update', 'pelota'])
      r = await run('claude', ['plugin', 'install', 'pelota@pelota'])
    }
    if (!r.ok && !/already/i.test(r.out)) {
      const detail = lastLine(r.out)
      const message = `Claude Code couldn't install Pelota's plugin${detail ? ` (${detail})` : ''}. Try again from the board’s Agents menu.`
      problems.set('claude-code', message)
      throw new Error(message)
    }
    problems.delete('claude-code')
    return
  }
  // Codex. Replace any earlier Pelota entries; keep everything else.
  try {
    mkdirSync(codexDir(), { recursive: true })
  } catch {
    // reported by the write below
  }
  const toml = withoutSection(read(codexConfig()))
  writeCodexFile(codexConfig(), `${toml ? toml + '\n\n' : ''}${tomlSection}`)
  const md = withoutGuide(read(codexAgentsMd()))
  writeCodexFile(codexAgentsMd(), `${md ? md + '\n\n' : ''}${CODEX_GUIDE}\n`)
  writeCodexFile(codexHooks(), codexHooksText(true))
  for (const c of COMMANDS) {
    try {
      mkdirSync(codexSkillDir(c), { recursive: true })
    } catch {
      // reported by the write below
    }
    writeCodexFile(codexSkill(c), codexSkillText(c))
  }
  for (const dir of [...primerSkills(), ...RETIRED.map(codexSkillDir)]) rmSync(dir, { recursive: true, force: true })
  problems.delete('codex')
}

/**
 * Pelota's plugin as `claude plugin list` gives it: null when the list can't be read, `enabled: false`
 * when it isn't installed. `readFromFolder`: newer Claude Code runs a plugin from a local marketplace's
 * own folder, not a copy.
 */
async function listedPlugin(): Promise<{ enabled: boolean; readFromFolder?: string } | null> {
  const list = await run('claude', ['plugin', 'list', '--json'])
  try {
    const plugins = JSON.parse(list.out.slice(list.out.indexOf('['))) as { id: string; enabled: boolean; readFromFolder?: string }[]
    return plugins.find((p) => p.id === 'pelota@pelota') ?? { enabled: false }
  } catch {
    return null
  }
}

/** Is Pelota's plugin installed in Claude Code? (Read from its files: quicker than `claude plugin list`.) */
export const claudeConnected = () => pluginCopy() !== null

/** Where Claude Code keeps its own copy of the plugin, if it's installed. */
function pluginCopy(): string | null {
  try {
    const installed = JSON.parse(read(join(homedir(), '.claude', 'plugins', 'installed_plugins.json')))
    const path = installed?.plugins?.['pelota@pelota']?.[0]?.installPath
    return typeof path === 'string' && existsSync(path) ? path : null
  } catch {
    return null
  }
}

/** Does every file of the plugin folder `src` have the same bytes in `copy`? */
function sameFiles(src: string, copy: string): boolean {
  for (const e of readdirSync(src, { withFileTypes: true })) {
    if (e.name === '.DS_Store') continue
    const a = join(src, e.name), b = join(copy, e.name)
    if (e.isDirectory()) {
      if (!existsSync(b) || !sameFiles(a, b)) return false
    } else if (!existsSync(b) || !readFileSync(a).equals(readFileSync(b))) return false
  }
  return true
}

/** Is Primer's plugin (Pelota's old name) still installed in Claude Code? */
const primerPluginInstalled = () => {
  try {
    return !!JSON.parse(read(join(homedir(), '.claude', 'plugins', 'installed_plugins.json')))?.plugins?.['primer@primer']
  } catch {
    return false
  }
}
/** Is Primer's marketplace still in Claude Code? */
const primerMarketplace = () => {
  try {
    return !!JSON.parse(read(join(homedir(), '.claude', 'plugins', 'known_marketplaces.json')))?.primer
  } catch {
    return false
  }
}
/** Remove Primer's plugin and marketplace from Claude Code: Pelota's plugin replaces them. */
async function retirePrimerPlugin() {
  if (primerPluginInstalled()) await run('claude', ['plugin', 'uninstall', 'primer@primer'])
  if (primerMarketplace()) await run('claude', ['plugin', 'marketplace', 'remove', 'primer'])
}

/**
 * Pelota was called Primer: replace what Primer set up in each agent that has it (Claude Code's
 * plugin, Codex's MCP server, instructions and skills), at startup. Says nothing; a failure shows
 * on the agent's dock icon like any other.
 */
export async function agentsFromPrimer(): Promise<void> {
  if (primerPluginInstalled() && !claudeConnected()) await connectAgent('claude-code').catch(() => {})
  else await retirePrimerPlugin()
  if (/^\[mcp_servers\.primer\]/m.test(read(codexConfig())) || read(codexAgentsMd()).includes('<!-- primer:begin -->')) await connectAgent('codex').catch(() => {})
}

/** Where Claude Code thinks Pelota's marketplace (this folder) is, if it knows it. */
const marketplacePath = (): string | undefined => {
  try {
    const m = JSON.parse(read(join(homedir(), '.claude', 'plugins', 'known_marketplaces.json')))?.pelota
    return m?.source?.path ?? m?.installLocation
  } catch {
    return undefined
  }
}
const samePath = (a: string, b: string) => {
  const real = (p: string) => {
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }
  return real(a) === real(b)
}

let refreshing: Promise<boolean> | null = null
/**
 * Claude Code runs the plugin from a copy it made at install time, and refreshes that copy only
 * when the version changes. After Pelota is updated or rebuilt, the copy can be stale (an old
 * server can't read new boards), so reinstall it. New sessions get the fresh copy. True if refreshed.
 */
export function refreshClaudePlugin(): Promise<boolean> {
  refreshing ??= (async () => {
    const copy = pluginCopy()
    if (!copy) return false
    // Pelota's folder moved (renamed, cloned elsewhere): Claude Code still looks in the old one.
    const known = marketplacePath()
    const moved = !!known && !samePath(known, ROOT)
    if (!moved && sameFiles(join(ROOT, 'plugin'), copy)) return false
    // Claude Code runs it from Pelota's own plugin folder: already current, nothing to reinstall.
    const from = (await listedPlugin())?.readFromFolder
    if (!moved && from && samePath(from, join(ROOT, 'plugin'))) return false
    await run('claude', ['plugin', 'uninstall', 'pelota@pelota'])
    if (moved) await run('claude', ['plugin', 'marketplace', 'remove', 'pelota'])
    for (const args of [['plugin', 'marketplace', 'add', ROOT], ['plugin', 'install', 'pelota@pelota']]) await run('claude', args)
    // If the reinstall failed, the plugin is gone: say so on the dock (the next launch retries).
    if (!pluginCopy()) problems.set('claude-code', "Pelota's plugin couldn't be updated in Claude Code. Try again from the board’s Agents menu.")
    else problems.delete('claude-code')
    return true
  })().finally(() => (refreshing = null))
  return refreshing
}

export async function disconnectAgent(id: AgentId): Promise<void> {
  if (id === 'claude-code') {
    const r = await run('claude', ['plugin', 'uninstall', 'pelota@pelota'])
    if (!r.ok && !/not installed|not found/i.test(r.out)) throw new Error(`Claude Code couldn't remove Pelota's plugin${lastLine(r.out) ? ` (${lastLine(r.out)})` : ''}.`)
    return
  }
  if (existsSync(codexConfig())) writeFileSync(codexConfig(), withoutSection(read(codexConfig())) + '\n')
  if (existsSync(codexAgentsMd())) writeFileSync(codexAgentsMd(), withoutGuide(read(codexAgentsMd())) + '\n')
  if (existsSync(codexHooks())) writeFileSync(codexHooks(), codexHooksText(false))
  for (const dir of [...COMMANDS.map(codexSkillDir), ...RETIRED.map(codexSkillDir), ...primerSkills()]) rmSync(dir, { recursive: true, force: true })
}

