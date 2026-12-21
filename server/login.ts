// Start Pelota when the person logs in, so the canvas and agents' boards are always there.
//
// A macOS launch agent (~/Library/LaunchAgents/dev.pelota.server.plist) runs this copy of Pelota
// at login, without opening a browser, and restarts it if it crashes. It runs through
// plugin/server/run.sh, which finds Node wherever it lives (nvm, Homebrew, …), and gets the PATH
// Pelota had when it was turned on, so it finds `claude` and `codex` as the person's shell does.
//
// The first time `pelota` runs in a Terminal, it asks (Enter means yes). With no Terminal to ask in,
// it turns itself on and the canvas says so once (autoStartAtLogin). Run with npx, Pelota lives in npm's cache, which npm may clear, so it first
// copies itself to ~/.pelota/app (stableCopy) and the login item runs that copy; running
// `npx pelota` again with a newer version updates it and restarts the login item. Turning it off with --no-login (or --uninstall, which removes everything) is remembered in
// ~/.pelota/settings.json, and Pelota never turns it back on by itself.
//
//   PELOTA_LAUNCH_AGENTS overrides the folder; with PELOTA_LAUNCH_LOG set, launchctl isn't run (tests).
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { PrimerError } from './errors.ts'
import { pelotaHome } from './home.ts'

export const LOGIN_LABEL = 'dev.pelota.server'
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')
const agentsDir = () => process.env.PELOTA_LAUNCH_AGENTS ?? join(homedir(), 'Library', 'LaunchAgents')
export const loginPlist = () => join(agentsDir(), `${LOGIN_LABEL}.plist`)
const home = pelotaHome
const logFile = () => join(home(), 'server.log')

/** Does Pelota start at login? */
export const startsAtLogin = () => existsSync(loginPlist())

/** The person's choice (absent until they or Pelota made one), and whether the canvas has said Pelota turned it on. */
type Settings = { editor?: 'VS Code' | 'Cursor'; startAtLogin?: boolean; autoOn?: boolean; announced?: boolean }
const settingsFile = () => join(home(), 'settings.json')
export function readSettings(): Settings {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8')) as Settings
  } catch {
    return {}
  }
}
export function saveSettings(patch: Settings) {
  try {
    mkdirSync(home(), { recursive: true })
    writeFileSync(settingsFile(), `${JSON.stringify({ ...readSettings(), ...patch }, null, 1)}\n`)
  } catch {
    // not remembered: at worst Pelota offers it again
  }
}

/** Is this copy of Pelota inside npm's npx cache? npm may clear that, which would break the login item. */
const inNpxCache = () => /[/\\]_npx[/\\]/.test(ROOT)

/** Where a Pelota run with npx keeps its own copy, for the login item to run. */
export const appDir = () => join(home(), 'app')
const PARTS = ['bin', 'dist', 'plugin', '.claude-plugin', 'package.json']
const versionOf = (root: string) => {
  try {
    return (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version?: string }).version ?? '0.0.0'
  } catch {
    return '0.0.0'
  }
}
/** What a copy is: its version and its built server and canvas. */
function signature(root: string): string {
  const h = createHash('sha256').update(versionOf(root))
  for (const f of ['bin/pelota.mjs', 'dist/index.html']) {
    try {
      h.update(readFileSync(join(root, f)))
    } catch {
      h.update('missing')
    }
  }
  return h.digest('hex')
}
/** a < b, for versions like 0.1.0. */
const older = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split(/[.-]/).map((n) => Number(n) || 0))
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0)
  return false
}

let copied: { root: string; updated: boolean } | null = null
/**
 * The Pelota the login item runs. From a git checkout or a global install, this one. From npm's
 * npx cache, a copy in ~/.pelota/app, made or brought up to date now (never replaced by an older
 * version); `updated` says it changed, so a running login item should restart.
 */
export function stableCopy(): { root: string; updated: boolean } {
  if (copied) return copied
  if (!inNpxCache()) return (copied = { root: ROOT, updated: false })
  const dest = appDir()
  if (existsSync(join(dest, 'bin', 'pelota.mjs')) && (signature(dest) === signature(ROOT) || older(versionOf(ROOT), versionOf(dest)))) {
    return (copied = { root: dest, updated: false })
  }
  const fresh = `${dest}.new-${process.pid}`
  const old = `${dest}.old-${process.pid}`
  try {
    rmSync(fresh, { recursive: true, force: true })
    for (const part of PARTS) if (existsSync(join(ROOT, part))) cpSync(join(ROOT, part), join(fresh, part), { recursive: true })
    if (existsSync(dest)) renameSync(dest, old)
    renameSync(fresh, dest)
    rmSync(old, { recursive: true, force: true })
  } catch (e) {
    rmSync(fresh, { recursive: true, force: true })
    if (!existsSync(dest) && existsSync(old)) renameSync(old, dest)
    throw new PrimerError(`Couldn't copy Pelota to ${dest.replace(homedir(), '~')} (${(e as Error).message}).`)
  }
  return (copied = { root: dest, updated: true })
}

/** Ask in the Terminal whether to start at login; Enter means yes. Null when there's no Terminal to ask in. */
async function askInTerminal(): Promise<boolean | null> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return null
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  rl.on('SIGINT', () => process.exit(130))
  const answer = await new Promise<string>((done) => rl.question('Start Pelota when you log in, so it keeps running after you close this window? [Y/n] ', done))
  rl.close()
  return !/^\s*n/i.test(answer)
}

/**
 * The first time, with nobody's choice recorded yet, on macOS: ask in the Terminal, or with no
 * Terminal turn it on (the canvas then says so once). A "no" is remembered. Says nothing if it
 * can't (npx pelota --login still turns it on).
 */
export async function autoStartAtLogin(): Promise<boolean> {
  if (process.platform !== 'darwin' && !process.env.PELOTA_LAUNCH_LOG) return false
  if (readSettings().startAtLogin !== undefined || startsAtLogin()) return false
  const yes = await askInTerminal()
  if (yes === false) {
    saveSettings({ startAtLogin: false })
    return false
  }
  try {
    await setStartsAtLogin(true)
    saveSettings({ autoOn: yes === null, announced: false })
    if (yes) console.log('Want Pelota in your Dock? See https://www.pelota.dev/docs#dock')
    return true
  } catch {
    return false
  }
}

/**
 * Pelota was called Primer, whose login item (dev.primer.server) runs a copy that's gone now.
 * Remove it, and if Primer started at login, Pelota does instead. Settings came along with
 * ~/.primer, so a choice to turn it off is kept.
 */
export async function retirePrimerLoginItem(): Promise<void> {
  const old = join(agentsDir(), 'dev.primer.server.plist')
  if (!existsSync(old)) return
  await launchctl(['bootout', `${domain()}/dev.primer.server`])
  rmSync(old, { force: true })
  // Primer recorded `startAtLogin: true` when it turned this on; with no choice recorded, the first-run default applies.
  if (readSettings().startAtLogin === true && !startsAtLogin()) await setStartsAtLogin(true).catch(() => {})
}

/** True once, for the canvas to say that Pelota turned this on by itself. */
export function takeAutoNotice(): boolean {
  const s = readSettings()
  if (!s.autoOn || s.announced || !s.startAtLogin) return false
  saveSettings({ announced: true })
  return true
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** The launch agent: run.sh → bin/pelota.mjs, no browser, restarted if it crashes (not when it exits cleanly). */
function plist(root: string): string {
  const env: Record<string, string> = { PELOTA_NO_OPEN: '1', PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin' }
  for (const k of ['PELOTA_HOME', 'PELOTA_PORT', 'PELOTA_WORKSPACES']) if (process.env[k]) env[k] = process.env[k]!
  const args = ['/bin/sh', join(root, 'plugin/server/run.sh'), join(root, 'bin/pelota.mjs')]
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${LOGIN_LABEL}</string>
\t<key>ProgramArguments</key>
\t<array>
${args.map((a) => `\t\t<string>${xml(a)}</string>`).join('\n')}
\t</array>
\t<key>EnvironmentVariables</key>
\t<dict>
${Object.entries(env).map(([k, v]) => `\t\t<key>${k}</key>\n\t\t<string>${xml(v)}</string>`).join('\n')}
\t</dict>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<dict>
\t\t<key>SuccessfulExit</key>
\t\t<false/>
\t</dict>
\t<key>ThrottleInterval</key>
\t<integer>10</integer>
\t<key>StandardOutPath</key>
\t<string>${xml(logFile())}</string>
\t<key>StandardErrorPath</key>
\t<string>${xml(logFile())}</string>
</dict>
</plist>
`
}

const launchctl = (args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) => {
    if (process.env.PELOTA_LAUNCH_LOG) {
      appendFileSync(process.env.PELOTA_LAUNCH_LOG, `launchctl ${args.join(' ')}\n`)
      return resolve({ ok: true, out: '' })
    }
    execFile('launchctl', args, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}` }))
  })
const domain = () => `gui/${process.getuid?.() ?? 501}`

/**
 * Turn starting at login on or off. On: writes the launch agent and loads it (if another Pelota is
 * already running, the new one sees it and quits, so nothing changes until the next login). Off:
 * removes it; a Pelota it started keeps running until the person logs out, so the canvas they're
 * using doesn't vanish.
 */
export async function setStartsAtLogin(on: boolean): Promise<void> {
  if (process.platform !== 'darwin' && !process.env.PELOTA_LAUNCH_LOG) throw new PrimerError('Starting at login works on macOS for now.')
  saveSettings({ startAtLogin: on })
  if (on) {
    try {
      const { root } = stableCopy()
      mkdirSync(agentsDir(), { recursive: true })
      writeFileSync(loginPlist(), plist(root))
    } catch (e) {
      throw new PrimerError(`Couldn't turn on starting at login: ${loginPlist().replace(homedir(), '~')} can't be written (${(e as Error).message}).`)
    }
    if (process.env.XPC_SERVICE_NAME === LOGIN_LABEL) return // this server is it: already loaded
    await launchctl(['bootout', `${domain()}/${LOGIN_LABEL}`]) // an older copy, if any
    const r = await launchctl(['bootstrap', domain(), loginPlist()])
    if (!r.ok) throw new PrimerError(`macOS didn't accept Pelota as a login item (${r.out.trim().split('\n').at(-1)}).`)
    return
  }
  rmSync(loginPlist(), { force: true })
  // Unload it unless it's what's running this server (that would stop the canvas mid-use).
  if (process.env.XPC_SERVICE_NAME !== LOGIN_LABEL) await launchctl(['bootout', `${domain()}/${LOGIN_LABEL}`])
}

/** Is this server the one the login item started? */
export const isLoginInstance = () => process.env.XPC_SERVICE_NAME === LOGIN_LABEL

/**
 * When the login item is on and someone runs `pelota` by hand, let the login item's copy serve
 * instead (start it if it isn't running), so closing Terminal doesn't stop Pelota. False if it
 * didn't come up in time: then this copy serves, as before.
 */
export async function handOffToLoginItem(url: string): Promise<boolean> {
  if (!startsAtLogin() || isLoginInstance()) return false
  let started: { ok: boolean }
  try {
    const { root, updated } = stableCopy()
    if (!readFileSync(loginPlist(), 'utf8').includes(xml(join(root, 'bin/pelota.mjs')))) {
      // It runs another copy (one in npm's cache, say): point it at this one, and restart it.
      writeFileSync(loginPlist(), plist(root))
      await launchctl(['bootout', `${domain()}/${LOGIN_LABEL}`])
      started = await launchctl(['bootstrap', domain(), loginPlist()])
    } else {
      // A newer version was just copied in: restart the running one (-k) so it serves the new code.
      started = await launchctl(['kickstart', ...(updated ? ['-k'] : []), `${domain()}/${LOGIN_LABEL}`])
    }
  } catch {
    return false
  }
  if (process.env.PELOTA_LAUNCH_LOG) return false // tests: nothing really started
  // Not loaded: load it. If macOS won't (switched off in System Settings), serve from here at once.
  if (!started.ok && !(await launchctl(['bootstrap', domain(), loginPlist()])).ok) return false
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch(`${url}/api/version`)).ok) return true
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100))
  }
  return false
}
