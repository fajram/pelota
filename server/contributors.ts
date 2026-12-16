import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DIR, locsOf } from './folders.ts'
import { creditRevision, type GitCredit, type PrimerState } from '../src/model.ts'

const run = promisify(execFile)
const paths = ['notes', 'documents', 'conversations', 'images', 'files', 'sketches'].map(dir => DIR + '/' + dir)

// One history walk per tracked board, never one per card. Only the commit author
// is known, not who typed the text. Email stays on the server for matching "You".
async function credits(folder: string, cards: Map<string, { id: string; edited: string }>) {
  const git = async (...args: string[]) =>
    (await run('git', ['--no-optional-locks', '-C', folder, ...args], { timeout: 4000 })).stdout
  const result: [string, GitCredit][] = []
  try {
    const tracked = new Set((await git('ls-files', '-z', '--', ...paths)).split('\0'))
    if (![...cards.keys()].some(path => tracked.has(path))) return result
    const head = (await git('rev-parse', '--verify', 'HEAD')).trim()
    const [email, changes, log] = await Promise.all([
      git('config', '--get', 'user.email').catch(() => ''),
      git('diff', '--no-ext-diff', '--no-textconv', '--relative', '--name-only', '-z', head, '--', ...paths),
      git('log', '--relative', '--no-renames', '--name-only', '-z', '--format=%x00%an%x00%ae%x00%h%x00%aI', head, '--', ...paths),
    ])
    const dirty = new Set(changes.split('\0'))
    // Each commit starts with an extra NUL. Paths may contain spaces and newlines.
    for (const entry of log.slice(1).split('\0\0')) {
      const [name, author, commit, date, ...files] = entry.split('\0')
      if (!name || !commit || !date) continue
      for (const path of files) {
        const rel = path.replace(/^\n/, '')
        const card = cards.get(rel)
        if (!card || !tracked.delete(rel) || dirty.has(rel)) continue
        if (author && author.toLowerCase() === email.trim().toLowerCase()) continue
        result.push([card.id, { name, commit, date, edited: card.edited }])
      }
    }
  } catch {
    // Missing Git, no commits or unavailable history: keep the usual signature.
  }
  return result
}

export async function contributors(state: PrimerState, canvas: string) {
  const nodes = state.boards.find(b => b.id === canvas)?.nodes ?? []
  const locs = locsOf(state)
  const result = []
  for (const box of nodes) {
    if (box.type !== 'primer' || !box.data.folder || box.data.missing) continue
    const cards = new Map<string, { id: string; edited: string }>()
    for (const node of nodes) {
      if (node.parentId !== box.id) continue
      const edited = creditRevision(node)
      if (!edited) continue
      const loc = locs.get(node.id)
      if (loc) cards.set(loc.rel, { id: node.id, edited })
    }
    if (cards.size) result.push(credits(box.data.folder, cards))
  }
  return Object.fromEntries((await Promise.all(result)).flat())
}
