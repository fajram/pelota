import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('scoped saves leave other canvases intact and archive only changes the index', async t => {
  const root = mkdtempSync(join(tmpdir(), 'pelota-canvases-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  Object.assign(process.env, { HOME: root, PELOTA_FIND_ROOTS: root, PELOTA_HOME: root, PELOTA_WORKSPACES: join(root, 'ws'), PELOTA_TRASH: join(root, 'trash') })
  const { archiveCanvas, boardFolders, mutate, readCanvas, readState, syncFromDisk } = await import('../server/db.ts')
  const canvases = ['a', 'b'].map(id => {
    const folder = join(root, id)
    mkdirSync(join(folder, 'pelota', 'notes'), { recursive: true })
    writeFileSync(join(folder, 'pelota', 'notes', 'note.md'), id)
    return { id, name: id, boxes: [{ id: 'box-' + id, folder, x: 0, y: 0, w: 1200, h: 1000 }] }
  })
  const index = join(root, 'pelota.json')
  writeFileSync(index, JSON.stringify({ format: 2, version: 1, canvases }))
  readState()
  const other = () => JSON.parse(readFileSync(index, 'utf8')).canvases[1]
  const initial = other()
  const folder = initial.boxes[0].folder
  const note = join(folder, 'pelota', 'notes', 'note.md')
  const layout = join(folder, 'pelota', 'board.canvas')
  const before = readFileSync(layout)
  assert.deepEqual(readCanvas('a').boards[1].nodes, [])
  mutate(s => {
    assert.equal(s.boards.length, 1)
    s.boards[0].nodes.find(n => n.type === 'idea').data.text = 'edited'
  }, 'a')
  assert.deepEqual(other(), initial)
  archiveCanvas('b', true)
  assert.throws(() => archiveCanvas('a', true))
  assert(!boardFolders().includes(folder))
  const { dropFolder } = await import('../server/launch.ts')
  const dropped = await dropFolder({ name: 'b', entries: ['pelota'], canvas: 'a', x: 10, y: 10 })
  assert.deepEqual(dropped, { box: 'box-b', folder, existed: true, canvas: 'b', archived: true })
  assert.deepEqual(readFileSync(layout), before)
  assert.equal(readFileSync(note, 'utf8'), 'b')
  writeFileSync(note, 'changed outside Pelota')
  assert.equal(syncFromDisk(new Set([folder])), false)
  archiveCanvas('b', false)
  assert.deepEqual(other(), initial)
  assert(readCanvas('b').boards[1].nodes.some(n => n.data.text === 'changed outside Pelota'))
})
