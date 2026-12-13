// "Try a sample board": a tiny project whose board has one decision left open, so a new person can
// correct a post-it, drag Claude Code or Codex onto the board and watch it build from their version,
// before linking a project of their own.
//
// ~/Pelota/Tip calculator: plain JavaScript (no dependencies, `node --test`, works offline), an
// AGENTS.md, one git commit (so the Stop hook can see what the agent changed), the person's
// post-it, Claude Code's post-it with the next step (a default tip of 15%: a number that's the
// person's to choose, and that shows up in the code) and the short conversation that left it. What
// to try is said by a banner above the board (PrimerNode, `data.sample`), not a post-it: it's for
// the person, and agents shouldn't read it as the project's state.
// Pressing it again shows the same board rather than making a second one.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { mutate, readState } from './db.ts'
import { workspaceRoot } from './folders.ts'
import { allBoxes, childrenOf } from '../src/model.ts'
import { putFile } from './files.ts'
import { addNote, createBox, findBox } from './ops.ts'
import { estimateSize } from './place.ts'

const TITLE = 'Tip calculator'
/** The sample's layout: the board's padding, the gap between cards, and where cards start under its header. */
const PAD = 24
const GAP = 16
const TOP = 64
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

**Claude Code:** A default tip, so \`tip(50)\` works without a percentage. I've put 15% on the board as the next step. If you'd tip differently, change the number on the post-it and whoever picks it up will use yours.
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
      // The person's post-its are unsigned, as theirs are; Claude Code's says what's next.
      const mine = (text: string) => {
        const made = addNote(s, ref.box.id, text, 'You')
        const note = ref.board.nodes.find((n) => n.id === made.id)
        if (note) note.data = { text }
      }
      mine('Keep it dependency-free')
      addNote(s, ref.box.id, 'Rounding is in, 4 tests pass. Next: add a default tip of 15%', 'Claude Code')
      // Saved as Pelota saves Claude Code's conversations, so the card is signed by it
      const at = new Date(Date.now() - 60 * 60 * 1000)
      const name = `Claude Code ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.md`
      putFile(s, ref.box.id, { name, kind: 'conversation', by: 'Claude Code' }, conversation(at))
    }
    return ref.box.id
  })
  // Then lay it out (its AGENTS.md card exists once the folder has been read back): the post-its
  // together in a row at the top, the file cards in a row below, and centre it where it was asked for.
  mutate((s) => {
    const { board, box } = findBox(s, result)
    if (fresh) {
      const kids = childrenOf(board, box.id)
      const row = (nodes: typeof kids, y: number) => {
        let x = PAD
        let bottom = y
        for (const n of nodes) {
          const { w, h } = estimateSize(n)
          n.position = { x, y }
          x += w + GAP
          bottom = Math.max(bottom, y + h)
        }
        return { right: x - GAP, bottom }
      }
      const notes = row(kids.filter((n) => n.type === 'idea'), TOP)
      const cards = row(kids.filter((n) => n.type !== 'idea').sort((a, b) => Number(b.type === 'file' && !!b.data.guide) - Number(a.type === 'file' && !!a.data.guide)), notes.bottom + GAP)
      box.width = Math.max(notes.right, cards.right) + PAD
      box.height = cards.bottom + PAD
    }
    box.position = { x: Math.round(o.x - (box.width ?? 420) / 2), y: Math.round(o.y - (box.height ?? 260) / 2) }
  })
  return { box: result, existed: false }
}
