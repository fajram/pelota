// "Try a sample board": a tiny project with one task left on its board, so a new person can drag
// Claude Code or Codex onto it and watch the handoff work before linking a project of their own.
//
// ~/Pelota/Tip calculator: plain JavaScript (no dependencies, `node --test`, works offline), an
// AGENTS.md, one git commit (so the Stop hook can see what the agent changed), the person's
// post-it, Claude Code's post-it with the next step, the short conversation that left it, and a
// photo of a Casio scientific calculator (public/sample/casio.jpg: "2018-08-29 Casio FX-61F
// Scientific Calculator" by Dave Jones, Wikimedia Commons, CC0).
// Pressing it again shows the same board rather than making a second one.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mutate, readState } from './db.ts'
import { workspaceRoot } from './folders.ts'
import { allBoxes, childrenOf } from '../src/model.ts'
import { putFile } from './files.ts'
import { addNote, createBox, findBox } from './ops.ts'
import { arrange, estimateSize } from './place.ts'

const TITLE = 'Tip calculator'
/** Pelota's own folder: the repo (server/sample.ts) or the package (bin/pelota.mjs). */
const ROOT = fileURLToPath(new URL('..', import.meta.url))
/** The photo, from public/ (the repo) or dist/ (the built app, which the build copies it into). */
function photo(): Buffer | null {
  for (const dir of ['public', 'dist']) {
    const p = join(ROOT, dir, 'sample', 'casio.jpg')
    if (existsSync(p)) return readFileSync(p)
  }
  return null
}

const FILES: Record<string, string> = {
  'AGENTS.md': `# Tip calculator

Pelota's sample project: a tiny tip calculator in plain JavaScript.

- Keep it dependency-free.
- Run the tests with \`node --test\` before you finish.
- Keep the Pelota board current: when you finish a task, update its post-it with what's next.
`,
  'package.json': `${JSON.stringify({ name: 'tip-calculator', private: true, type: 'module', scripts: { test: 'node --test' } }, null, 2)}\n`,
  'tip.js': `// The tip on a bill, and the total with it, rounded to the cent.

export function tip(bill, percent) {
  if (bill < 0 || percent < 0) throw new RangeError('The bill and the percentage must not be negative')
  return Math.round(bill * percent) / 100
}

export function total(bill, percent) {
  return Math.round((bill + tip(bill, percent)) * 100) / 100
}
`,
  'tip.test.js': `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { tip, total } from './tip.js'

test('18% of $50 is $9', () => assert.equal(tip(50, 18), 9))
test('20% of $80 is $16', () => assert.equal(tip(80, 20), 16))
test('the total includes the tip', () => assert.equal(total(50, 18), 59))
test('a negative bill is refused', () => assert.throws(() => tip(-1, 18), RangeError))
`,
}

/** The conversation that left the next step on the board, as Pelota saves Claude Code's. */
function conversation(at: Date) {
  const when = at.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  return `# Claude Code — ${when}

**You:** make a tip calculator: the tip and the total, rounded to the cent

**Claude Code:** Added \`tip()\` and \`total()\` in tip.js, with 4 tests. They pass with \`node --test\`, and there are no dependencies.

**You:** what's next?

**Claude Code:** Splitting the bill between people. The catch is the cents: $100 split 3 ways is $33.34 + $33.33 + $33.33, so the shares have to add up to the total. I've left it on the board as the next step for whoever picks it up.
`
}

const pad = (n: number) => String(n).padStart(2, '0')

/** A folder for the sample that isn't something else: the sample's own, or a new one. */
function folderFor(): string {
  for (let i = 1; ; i++) {
    const folder = join(workspaceRoot(), i === 1 ? TITLE : `${TITLE} ${i}`)
    if (!existsSync(folder) || readdirSync(folder).length === 0 || existsSync(join(folder, 'pelota', '.board.json'))) return folder
  }
}

/** Make the sample board on a canvas, centred on `at`, or find the one already made. */
export function makeSample(o: { canvas?: string; x: number; y: number }): { box: string; existed: boolean } {
  const state = readState()
  const made = allBoxes(state).find((b) => b.box.data.folder.startsWith(join(workspaceRoot(), TITLE)) && existsSync(join(b.box.data.folder, 'tip.js')))
  if (made) return { box: made.box.id, existed: true }

  const folder = folderFor()
  const fresh = !existsSync(join(folder, 'pelota', '.board.json'))
  if (fresh) {
    mkdirSync(folder, { recursive: true })
    for (const [name, text] of Object.entries(FILES)) writeFileSync(join(folder, name), text)
    try {
      // One commit, so what an agent changes shows up in git (and the Stop hook can see it)
      const git = (...args: string[]) => execFileSync('git', args, { cwd: folder, stdio: 'ignore' })
      git('init', '-q')
      git('add', 'AGENTS.md', 'package.json', 'tip.js', 'tip.test.js')
      git('-c', 'user.name=Pelota', '-c', 'user.email=sample@pelota.dev', 'commit', '-q', '-m', 'Tip and total, rounded to the cent')
    } catch {
      // no git: the sample works without it
    }
  }

  const { result } = mutate((s) => {
    const ref = createBox(s, { title: TITLE, board: o.canvas, folder }).ref
    if (fresh) {
      // The person's post-it is unsigned, as theirs are; Claude Code's says what's next.
      const mine = addNote(s, ref.box.id, 'Keep it dependency-free', 'You')
      const note = ref.board.nodes.find((n) => n.id === mine.id)
      if (note) note.data = { text: 'Keep it dependency-free' }
      addNote(s, ref.box.id, 'Rounding is in, 4 tests pass. Next: split the bill between people, with shares that add up to the total', 'Claude Code')
      // Saved as Pelota saves Claude Code's conversations, so the card is signed by it
      const at = new Date(Date.now() - 60 * 60 * 1000)
      const name = `Claude Code ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.md`
      putFile(s, ref.box.id, { name, kind: 'conversation', by: 'Claude Code' }, conversation(at))
    }
    return ref.box.id
  })
  // Then lay it out as Tidy does, in two columns with AGENTS.md first (its card exists once the
  // folder has been read back), and centre it where it was asked for.
  mutate((s) => {
    const { board, box } = findBox(s, result)
    if (fresh) {
      // Exactly two columns of its widest card (arrange fits as many as the width allows)
      const colW = Math.max(...childrenOf(board, box.id).map((n) => estimateSize(n).w))
      box.width = 2 * colW + 16 + 2 * 24
      arrange(board, box.id)
      // The photo stands to the left of the cards, so the board is wider than it is tall
      const jpg = photo()
      if (jpg) {
        const cards = childrenOf(board, box.id)
        const top = Math.min(...cards.map((n) => n.position.y))
        const left = Math.min(...cards.map((n) => n.position.x))
        const { node: pic } = putFile(s, box.id, { name: 'Casio calculator.jpg', kind: 'image' }, jpg, { size: { w: 200, h: 352 } })
        const shift = (pic.width ?? 200) + 16
        for (const n of cards) n.position = { x: n.position.x + shift, y: n.position.y }
        pic.position = { x: left, y: top }
        const all = [...cards, pic]
        box.width = Math.max(...all.map((n) => n.position.x + estimateSize(n).w)) + 24
        box.height = Math.max(...all.map((n) => n.position.y + estimateSize(n).h)) + 24
      }
    }
    box.position = { x: Math.round(o.x - (box.width ?? 420) / 2), y: Math.round(o.y - (box.height ?? 260) / 2) }
  })
  return { box: result, existed: false }
}
