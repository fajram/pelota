import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assemble, persist, locsOf } from '../server/folders.ts'
import { writeText } from '../server/files.ts'
import { addNote, applyPatch, createBox, updateNote } from '../server/ops.ts'

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'pelota-reliability-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return root
}

function fixture(folder) {
  const cache = { boxes: {} }
  const index = { format: 2, version: 1, canvases: [{ id: 'c', name: 'Canvas', boxes: [{ id: 'b', folder, x: 0, y: 0, w: 600, h: 400 }] }] }
  const save = (edit) => {
    const { state } = assemble(index, cache)
    const before = { boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }
    edit?.(state)
    persist(before, state, index, cache)
  }
  return { save, cache, index }
}

test('a writer killed partway through a save cannot truncate the saved file', t => {
  const file = join(project(t), 'note.md')
  writeFileSync(file, 'previous')
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs'
    import { syncBuiltinESMExports } from 'node:module'
    const write = fs.writeFileSync
    fs.writeFileSync = (path, bytes, opts) => {
      write(path, bytes.slice(0, 2), opts)
      process.kill(process.pid, 'SIGKILL')
    }
    syncBuiltinESMExports()
    const { writeIfChanged } = await import('./server/folders.ts')
    writeIfChanged(process.argv[1], 'replacement')
  `, file])
  assert.equal(child.signal, 'SIGKILL')
  assert.equal(readFileSync(file, 'utf8'), 'previous')
})

test('a move and simultaneous edits preserve newer post-it text', () => {
  const board = { id: 'canvas', name: 'Canvas', nodes: [] }
  const state = { boards: [board], version: 1 }
  const { box } = createBox(state, { title: 'Project' }).ref
  const { id } = addNote(state, box.id, 'Original', 'Claude')
  const stale = structuredClone(board.nodes.find(n => n.id === id))
  updateNote(state, id, 'Revised', 'Codex', 'Original')
  assert.throws(() => updateNote(state, id, 'Other', 'Claude', 'Original'), /changed/)
  stale.position.x += 80
  applyPatch(state, board.id, [stale], [], { [id]: 'Original' })
  const saved = board.nodes.find(n => n.id === id)
  assert.equal(saved.position.x, stale.position.x)
  assert.equal(saved.data.text, 'Revised')
  assert.equal(saved.data.by, 'Codex')
  stale.data = { text: 'My draft' }
  applyPatch(state, board.id, [stale], [], { [id]: 'Original' })
  assert.deepEqual(board.nodes.filter(n => n.type === 'idea').map(n => n.data.text).sort(), ['My draft', 'Revised'])
})

test('an unrelated save leaves a branch without its tracked board alone', t => {
  const folder = project(t)
  const git = (...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args])
  git('init', '-q', '-b', 'main')
  git('commit', '--allow-empty', '-qm', 'empty')
  git('switch', '-qc', 'with-board')
  const { save, cache, index } = fixture(folder)
  save(s => addNote(s, 'b', 'Keep this decision', 'Claude'))
  git('add', '-f', 'pelota')
  git('commit', '-qm', 'board')
  save()
  git('switch', '-q', 'main')
  assert.equal(assemble(index, cache).dirty, false, 'reading an absent board must not trigger another save')
  save()
  assert.equal(existsSync(join(folder, 'pelota')), false)
  git('switch', '-q', 'with-board')
  assert.ok(assemble(index, cache).state.boards[0].nodes.some(n => n.data.text === 'Keep this decision'))
})

test('Git pull brings in a note and a subsequent conflict keeps both sides on disk', t => {
  const folder = project(t)
  const peer = project(t)
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: 'pipe' })
  git(folder, 'init', '-q', '-b', 'main')
  const { cache, index } = fixture(folder)
  const read = () => assemble(index, cache).state
  const state = read()
  const before = { boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }
  const { id } = addNote(state, 'b', 'Initial', 'Claude')
  persist(before, state, index, cache)
  git(folder, 'add', '-f', 'pelota')
  git(folder, 'commit', '-qm', 'board')
  git(peer, 'clone', '-q', folder, '.')
  const rel = locsOf(read()).get(id).rel
  const edit = (cwd, text) => {
    writeFileSync(join(cwd, rel), text + '\n')
    git(cwd, 'commit', '-qam', text)
  }
  edit(peer, 'Incoming')
  git(folder, 'pull', '--ff-only', peer, 'main')
  const text = () => read().boards[0].nodes.find(n => n.id === id).data.text
  assert.equal(text(), 'Incoming')
  edit(folder, 'Local version')
  edit(peer, 'Remote version')
  assert.throws(() => git(folder, 'pull', '--no-rebase', peer, 'main'))
  const conflict = readFileSync(join(folder, rel), 'utf8')
  assert.match(conflict, /<<<<<<< HEAD/)
  assert.match(text(), /Local version[\s\S]*Remote version/)
  const merged = read()
  persist({ boards: structuredClone(merged.boards), locs: new Map(locsOf(merged)) }, merged, index, cache)
  assert.equal(readFileSync(join(folder, rel), 'utf8'), conflict)
})

test('a rename immediately after an atomic edit preserves the card without a watcher scan', t => {
  const folder = project(t)
  const { save, cache, index } = fixture(folder)
  save()
  const file = join(folder, 'pelota', 'Brief.md')
  writeFileSync(file, 'Original')
  save()
  const card = state => state.boards[0].nodes.find(n => n.data.name === 'Brief.md')
  const id = card(assemble(index, cache).state).id
  save(s => writeText(s, id, 'Revised'))
  renameSync(join(folder, 'pelota/documents/Brief.md'), join(folder, 'pelota/documents/Changed.pdf'))
  save()
  const renamed = assemble(index, cache).state.boards[0].nodes.find(n => n.id === id)
  assert.equal(renamed?.data.name, 'Changed.pdf')
})
