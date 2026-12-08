// One-click setup for the two agents Primer supports: Claude Code and Codex.
//
// Claude Code: the Primer plugin (MCP server + a session hook that loads the box + /primer:*
// commands), installed through its CLI.
// Codex: Primer's MCP server in ~/.codex/config.toml, plus a short block in Codex's global
// ~/.codex/AGENTS.md telling it to load the box at the start of a task and keep it current
// (Codex has no session hooks, so this is how it gets the same behavior).
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export type AgentId = 'claude-code' | 'codex'
export type AgentStatus = { id: AgentId; name: string; status: 'connected' | 'ready' | 'missing'; note: string }

const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const RUN = join(ROOT, 'plugin/server/run.sh')
const MCP = join(ROOT, 'plugin/server/primer-mcp.mjs')

const run = (cmd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile(cmd, args, { timeout: 60_000 }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}` })),
  )
const has = async (bin: string) => (await run('sh', ['-c', `command -v ${bin}`])).ok

const codexDir = () => join(homedir(), '.codex')
const codexConfig = () => join(codexDir(), 'config.toml')
const codexAgentsMd = () => join(codexDir(), 'AGENTS.md')
const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '')

const BEGIN = '<!-- primer:begin -->'
const END = '<!-- primer:end -->'
/** What Codex reads before every task, so it loads the box and keeps it current. */
const CODEX_GUIDE = `${BEGIN}
## Primer (project context shared with Claude Code)

When the \`primer\` MCP tools are available:
- At the start of a task, call \`get_board\` with \`folder\` set to the current working directory (or the board named in the request) and follow the board's AGENTS.md. Its post-its are the project's current state.
- Keep the board current as you work: \`add_note\` for each decision or next step (one short point each), \`update_note\` for ones that changed, \`remove_note\` for ones that are done. Do this before you finish.
- If no board is linked to this folder and the work belongs to a project, offer to link one (\`link_folder\`).
${END}`

const tomlSection = `[mcp_servers.primer]\ncommand = "sh"\nargs = [${JSON.stringify(RUN)}, ${JSON.stringify(MCP)}]\n`
const withoutSection = (toml: string) => toml.replace(/^\[mcp_servers\.primer\][\s\S]*?(?=^\[|(?![\s\S]))/m, '').trimEnd()
const withoutGuide = (md: string) => md.replace(new RegExp(`\\n*${BEGIN}[\\s\\S]*?${END}\\n*`), '\n').trim()

/** Codex is connected when both its MCP server entry and the guide are in place. */
export const codexConnected = () => /^\[mcp_servers\.primer\]/m.test(read(codexConfig())) && read(codexAgentsMd()).includes(BEGIN)

export async function agentStatuses(): Promise<AgentStatus[]> {
  // Claude Code: is the plugin installed and enabled?
  let claude: AgentStatus['status'] = 'missing'
  if (await has('claude')) {
    claude = 'ready'
    const list = await run('claude', ['plugin', 'list', '--json'])
    try {
      const plugins = JSON.parse(list.out.slice(list.out.indexOf('['))) as { id: string; enabled: boolean }[]
      if (plugins.some((p) => p.id === 'primer@primer' && p.enabled)) claude = 'connected'
    } catch {
      // unreadable list: offer to connect
    }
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
    for (const args of [
      ['plugin', 'marketplace', 'add', ROOT],
      ['plugin', 'install', 'primer@primer'],
    ]) {
      const r = await run('claude', args)
      if (!r.ok && !/already/i.test(r.out)) throw new Error(r.out.trim().split('\n').at(-1) || "Couldn't install the plugin.")
    }
    return
  }
  // Codex. Replace any earlier Primer entries; keep everything else.
  mkdirSync(codexDir(), { recursive: true })
  const toml = withoutSection(read(codexConfig()))
  writeFileSync(codexConfig(), `${toml ? toml + '\n\n' : ''}${tomlSection}`)
  const md = withoutGuide(read(codexAgentsMd()))
  writeFileSync(codexAgentsMd(), `${md ? md + '\n\n' : ''}${CODEX_GUIDE}\n`)
}

/** Is Primer's plugin installed in Claude Code? (Read from its files: quicker than `claude plugin list`.) */
export const claudeConnected = () => pluginCopy() !== null

/** Where Claude Code keeps its own copy of the plugin, if it's installed. */
function pluginCopy(): string | null {
  try {
    const installed = JSON.parse(read(join(homedir(), '.claude', 'plugins', 'installed_plugins.json')))
    const path = installed?.plugins?.['primer@primer']?.[0]?.installPath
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

let refreshing: Promise<boolean> | null = null
/**
 * Claude Code runs the plugin from a copy it made at install time, and refreshes that copy only
 * when the version changes. After Primer is updated or rebuilt, the copy can be stale (an old
 * server can't read new boards), so reinstall it. New sessions get the fresh copy. True if refreshed.
 */
export function refreshClaudePlugin(): Promise<boolean> {
  refreshing ??= (async () => {
    const copy = pluginCopy()
    if (!copy || sameFiles(join(ROOT, 'plugin'), copy)) return false
    await run('claude', ['plugin', 'uninstall', 'primer@primer'])
    for (const args of [['plugin', 'marketplace', 'add', ROOT], ['plugin', 'install', 'primer@primer']]) await run('claude', args)
    return true
  })().finally(() => (refreshing = null))
  return refreshing
}

export async function disconnectAgent(id: AgentId): Promise<void> {
  if (id === 'claude-code') {
    const r = await run('claude', ['plugin', 'uninstall', 'primer@primer'])
    if (!r.ok && !/not installed|not found/i.test(r.out)) throw new Error(r.out.trim().split('\n').at(-1) || "Couldn't remove the plugin.")
    return
  }
  if (existsSync(codexConfig())) writeFileSync(codexConfig(), withoutSection(read(codexConfig())) + '\n')
  if (existsSync(codexAgentsMd())) writeFileSync(codexAgentsMd(), withoutGuide(read(codexAgentsMd())) + '\n')
}

