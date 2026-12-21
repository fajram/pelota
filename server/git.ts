// Whether a board is in git, and the switch that keeps it out. Pelota never commits: sharing a
// board stays the person's own `git add`.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { DIR } from './folders.ts'

/**
 * `none`: the folder isn't in a git repository. `tracked`: some of pelota/ is committed or staged.
 * `excluded`: kept out by the switch (the repository's own info/exclude, private to this clone).
 * `ignored`: kept out by a .gitignore. `untracked`: git sees it, and nothing is committed yet.
 */
export type GitState = 'none' | 'error' | 'tracked' | 'excluded' | 'ignored' | 'untracked'

const git = (folder: string, args: string[]) =>
  execFileSync('git', ['--no-optional-locks', '-C', folder, ...args], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 4000 })

/** The rule that ignores the board, as `git check-ignore -v` names it: the file, the line and the pattern. */
function ignoredBy(folder: string): { file: string; line: number; pattern: string } | null {
  try {
    // Exits 1 (throws) when nothing ignores it
    const m = /^(.*):(\d+):(.*)\t/.exec(git(folder, ['check-ignore', '-v', '--', `${DIR}/.board.json`]))
    return m ? { file: m[1]!, line: Number(m[2]), pattern: m[3]! } : null
  } catch (error) {
    if ((error as { status?: number }).status !== 1) throw error
    return null
  }
}

/** A rule in the repository's info/exclude that names the board's folder and nothing wider (`pelota/`, `/app/pelota/`). */
const ownRule = (by: { file: string; pattern: string }) => /(^|\/)info\/exclude$/.test(by.file) && new RegExp(`(^|/)${DIR}/?$`).test(by.pattern)

export function gitState(folder: string): GitState {
  try {
    if (git(folder, ['rev-parse', '--is-inside-work-tree']).trim() !== 'true') return 'none'
    if (git(folder, ['ls-files', '--', DIR]).trim()) return 'tracked'
    const by = ignoredBy(folder)
    return !by ? 'untracked' : ownRule(by) ? 'excluded' : 'ignored'
  } catch (error) {
    const message = String((error as { stderr?: string }).stderr)
    return message.startsWith('fatal: not a git repository') ? 'none' : 'error'
  }
}

/** The board's folder as the repository's exclude file names it: from the repository's root. */
const pattern = (folder: string) => `/${git(folder, ['rev-parse', '--show-prefix']).trim()}${DIR}/`
const excludeFile = (folder: string) => {
  const p = git(folder, ['rev-parse', '--git-path', 'info/exclude']).trim()
  return isAbsolute(p) ? p : join(folder, p)
}

/**
 * Keep the board out of git, or let it in again: one line in the repository's info/exclude, which
 * is never committed, so neither the project's .gitignore nor anyone else's clone changes. Files
 * already committed stay committed (the state says `tracked`).
 */
export function keepOutOfGit(folder: string, keepOut: boolean): GitState {
  const state = gitState(folder)
  // Only the two states the switch moves between: committed files stay committed, and a .gitignore is the project's own
  if (state !== (keepOut ? 'untracked' : 'excluded')) return state
  const file = excludeFile(folder)
  if (keepOut) {
    const text = existsSync(file) ? readFileSync(file, 'utf8') : ''
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${pattern(folder)}\n`)
    return gitState(folder)
  }
  // Take out the rule git names, whoever wrote it (`pelota/` typed by hand counts), until none is left
  for (let i = 0; i < 8; i++) {
    const by = ignoredBy(folder)
    if (!by || !ownRule(by)) break
    const lines = readFileSync(file, 'utf8').split('\n')
    if (lines[by.line - 1] !== by.pattern) break // not the line git meant: leave the file alone
    lines.splice(by.line - 1, 1)
    writeFileSync(file, lines.join('\n'))
  }
  return gitState(folder)
}

/**
 * A board new to a project starts out of git: `git add -A` would otherwise sweep it into a commit
 * nobody decided on. Only where nothing is settled yet: a board that's committed, or that the
 * project's own rules ignore, is left as it is. Never throws (a board is made either way).
 */
export function keepOutByDefault(folder: string) {
  try {
    if (gitState(folder) === 'untracked') keepOutOfGit(folder, true)
  } catch {
    // git missing or the repository unreadable: the switch in the folder menu still works later
  }
}
