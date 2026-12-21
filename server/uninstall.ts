// `pelota --uninstall`: remove everything Pelota installed, in one go, and leave the boards.
//
//   1. Stop the Pelota server that's running, and its login item (dev.pelota.server).
//   2. Claude Code: Pelota's plugin and its marketplace (`claude plugin …`).
//   3. Codex: Pelota's MCP server, hooks, skills and AGENTS.md block (disconnectAgent).
//   4. ~/.pelota: the index of boards, settings, the app copy npx made, what hooks remember.
//
// The boards are left alone: they're the projects' pelota/ folders (and ~/Pelota/<name> for boards
// without one). Running Pelota again and adding a project folder brings its board back.
// In a Terminal it asks first; with no Terminal (a script) it goes ahead.
import { execFile } from 'node:child_process'
import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { createInterface } from 'node:readline'
import { disconnectAgent } from './connect.ts'
import { workspaceRoot } from './folders.ts'
import { pelotaHome } from './home.ts'
import { setStartsAtLogin } from './login.ts'

const run = (cmd: string, args: string[]) =>
  new Promise<{ ok: boolean; out: string }>((resolve) =>
    execFile(cmd, args, { timeout: 60_000 }, (err, stdout, stderr) => resolve({ ok: !err, out: `${stdout}${stderr}` })),
  )
const tilde = (p: string) => p.replace(homedir(), '~')

async function ask(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return true
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = await new Promise<string>((resolve) => rl.question(question, resolve))
  rl.close()
  return /^y(es)?$/i.test(answer.trim())
}

/** Stop a Pelota server listening on this port (one started by hand; the login item is stopped by launchctl). */
async function stopServer(port: number) {
  const r = await run('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])
  for (const pid of r.out.split('\n').map(Number).filter((p) => p && p !== process.pid)) {
    const cmd = (await run('ps', ['-o', 'command=', '-p', String(pid)])).out
    if (/pelota/i.test(cmd)) {
      try {
        process.kill(pid)
      } catch {
        // already gone
      }
    }
  }
}

export async function uninstall(port: number): Promise<number> {
  const home = pelotaHome()
  const ok = await ask(
    `This removes Pelota from Claude Code, Codex and your login items, and deletes ${tilde(home)}.\nYour boards stay in their folders. Uninstall? [y/N] `,
  )
  if (!ok) {
    console.log('Nothing changed.')
    return 0
  }
  const done: string[] = []
  const failed: string[] = []

  try {
    await setStartsAtLogin(false)
    done.push('stopped starting at login')
  } catch (e) {
    failed.push(e instanceof Error ? e.message : String(e))
  }
  await stopServer(port)

  if ((await run('sh', ['-c', 'command -v claude'])).ok) {
    try {
      await disconnectAgent('claude-code')
      const m = await run('claude', ['plugin', 'marketplace', 'remove', 'pelota'])
      if (!m.ok && !/not found|no marketplace|does not exist/i.test(m.out)) throw new Error(`Claude Code couldn't remove Pelota's marketplace (${m.out.trim().split('\n').at(-1)}).`)
      done.push("removed Claude Code's plugin")
    } catch (e) {
      failed.push(e instanceof Error ? e.message : String(e))
    }
  }

  try {
    await disconnectAgent('codex')
    if (existsSync(`${homedir()}/.codex`)) done.push("removed Pelota from Codex (MCP server, hooks, skills, AGENTS.md block)")
  } catch (e) {
    failed.push(`Couldn't remove Pelota from Codex: ${e instanceof Error ? e.message : e}`)
  }

  try {
    rmSync(home, { recursive: true, force: true })
    done.push(`deleted ${tilde(home)}`)
  } catch (e) {
    failed.push(`Couldn't delete ${tilde(home)}: ${e instanceof Error ? e.message : e}`)
  }

  console.log(`Pelota is uninstalled: ${done.join(', ')}.`)
  console.log(`Your boards are still in their folders (each project's pelota/, and ${tilde(workspaceRoot())}). To start again: npx pelota`)
  for (const f of failed) console.error(`Not done: ${f}`)
  return failed.length ? 1 : 0
}
