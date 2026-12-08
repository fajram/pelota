// Start Pelota when the person logs in, so the canvas and agents' boards are always there.
//
// A macOS launch agent (~/Library/LaunchAgents/dev.pelota.server.plist) runs this copy of Pelota
// at login, without opening a browser, and restarts it if it crashes. It runs through
// plugin/server/run.sh, which finds Node wherever it lives (nvm, Homebrew, …), and gets the PATH
// Pelota had when it was turned on, so it finds `claude` and `codex` as the person's shell does.
//
// It's on by default: the first time `pelota` runs, it turns itself on (autoStartAtLogin) and the
// canvas says so once. Turning it off with --uninstall is remembered in
// ~/.pelota/settings.json, and Pelota never turns it back on by itself.
//
//   PELOTA_LAUNCH_AGENTS overrides the folder; with PELOTA_LAUNCH_LOG set, launchctl isn't run (tests).
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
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
type Settings = { startAtLogin?: boolean; autoOn?: boolean; announced?: boolean }
const settingsFile = () => join(home(), 'settings.json')
function readSettings(): Settings {
  try {
    return JSON.parse(readFileSync(settingsFile(), 'utf8')) as Settings
  } catch {
    return {}
  }
}
function saveSettings(patch: Settings) {
  try {
    mkdirSync(home(), { recursive: true })
    writeFileSync(settingsFile(), `${JSON.stringify({ ...readSettings(), ...patch }, null, 1)}\n`)
  } catch {
    // not remembered: at worst Pelota offers it again
  }
}

/** Is this copy of Pelota inside npm's npx cache? npm may clear that, which would break the login item. */
const inNpxCache = () => /[/\\]_npx[/\\]/.test(ROOT)

/**
 * Turn starting at login on by itself, the first time: only if nobody has chosen yet, on macOS,
 * and not from npm's cache. Says nothing if it can't (npx pelota --install still turns it on).
 */
export async function autoStartAtLogin(): Promise<boolean> {
  if (process.platform !== 'darwin' && !process.env.PELOTA_LAUNCH_LOG) return false
  if (readSettings().startAtLogin !== undefined || startsAtLogin() || inNpxCache()) return false
  try {
    await setStartsAtLogin(true)
    saveSettings({ autoOn: true, announced: false })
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
  if (readSettings().startAtLogin === true && !startsAtLogin() && !inNpxCache()) await setStartsAtLogin(true).catch(() => {})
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
function plist(): string {
  const env: Record<string, string> = { PELOTA_NO_OPEN: '1', PATH: process.env.PATH ?? '/usr/bin:/bin:/usr/sbin:/sbin' }
  for (const k of ['PELOTA_HOME', 'PELOTA_PORT', 'PELOTA_WORKSPACES']) if (process.env[k]) env[k] = process.env[k]!
  const args = ['/bin/sh', join(ROOT, 'plugin/server/run.sh'), join(ROOT, 'bin/pelota.mjs')]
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
      mkdirSync(agentsDir(), { recursive: true })
      writeFileSync(loginPlist(), plist())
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
  if (!startsAtLogin() || isLoginInstance() || process.env.PELOTA_LAUNCH_LOG) return false
  const started = await launchctl(['kickstart', `${domain()}/${LOGIN_LABEL}`])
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
