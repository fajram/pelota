import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assemble, locsOf, persist } from '../server/folders.ts'

test('JSON Canvas moves stay inside the board and respect card resize handles', t => {
  const folder = mkdtempSync(join(tmpdir(), 'pelota-canvas-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const root = join(folder, 'pelota')
  const canvas = join(root, 'board.canvas')
  const files = {
    'notes/n.md': 'Note',
    'documents/doc.md': 'Document',
    'documents/flow.md': '\x60\x60\x60mermaid\nflowchart LR\nA-->B\n\x60\x60\x60',
    'images/photo.svg': '<svg width="200" height="100"></svg>',
    'sketches/sketch.svg': '<svg data-pelota-sketch="1" width="160" height="100"></svg>',
  }
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(join(root, name.split('/')[0]), { recursive: true })
    writeFileSync(join(root, name), body)
  }
  const cache = { boxes: {} }
  let index = { format: 2, version: 1, canvases: [{ id: 'c', name: 'Canvas', boxes: [{ id: 'b', folder, x: 0, y: 0, w: 1600, h: 1000 }] }] }
  function save(state) {
    index = persist({ boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }, state, index, cache)
    return JSON.parse(readFileSync(canvas, 'utf8')).nodes
  }
  const { state } = assemble(index, cache)
  state.boards[0].nodes.push({ id: 'h', type: 'heading', parentId: 'b', position: { x: 60, y: 80 }, width: 123, height: 32, data: { text: 'Heading' } })
  const nodes = save(state)
  const find = (list, file) => list.find(n => n.file === file || n.id === file)
  const original = structuredClone(nodes)
  const change = (file, props) => Object.assign(find(nodes, file), props)
  change('notes/n.md', { x: -10, width: 400 })
  change('documents/doc.md', { x: 320, y: 250, width: 500, height: 300 })
  change('documents/flow.md', { x: 40, y: 80, width: 435, height: 220 })
  change('sketches/sketch.svg', { y: 999, width: 800, height: 800 })
  change('h', { x: 1590, width: 500, height: 200, text: '## Renamed' })
  const photo = find(nodes, 'images/photo.svg')
  change('images/photo.svg', { x: 45, y: 100, width: photo.width * 2, height: photo.height * 2 })
  for (const n of nodes) { n.x += 1000; n.y -= 150 }
  writeFileSync(canvas, JSON.stringify({ nodes, edges: [] }))
  const restored = assemble(index, cache)
  assert.ok(restored.dirty)
  const saved = save(restored.state)
  for (const key of ['notes/n.md', 'documents/doc.md', 'sketches/sketch.svg', 'h']) {
    const after = find(saved, key)
    const before = find(original, key)
    assert.equal(after.width, before.width)
    assert.equal(after.height, before.height)
    assert.equal(after.x - 1000, key === 'documents/doc.md' ? 320 : before.x)
    assert.equal(after.y + 150, key === 'documents/doc.md' ? 250 : before.y)
  }
  assert.equal(find(saved, 'h').text, '## Renamed')
  assert.equal(find(saved, 'documents/flow.md').width, 435)
  assert.equal(find(saved, 'images/photo.svg').width, photo.width)
  assert.equal(assemble(index, cache).dirty, false)
})

test('Obsidian text becomes one post-it and repeated vault drops move existing files with their arrows', t => {
  const folder = mkdtempSync(join(tmpdir(), 'pelota-drops-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const root = join(folder, 'pelota')
  const canvas = join(root, 'board.canvas')
  mkdirSync(join(root, 'notes'), { recursive: true })
  mkdirSync(join(root, 'images'))
  mkdirSync(join(root, 'sketches'))
  writeFileSync(join(root, 'sketches', 'drawing.svg'), '<svg data-pelota-sketch="1" width="213" height="97"><path d="M1 2L3 4"/></svg>')
  writeFileSync(join(root, 'notes', 'hello.md'), 'Original')
  writeFileSync(join(root, 'images', 'b.svg'), '<svg width="100" height="100"></svg>')
  const cache = { boxes: {} }
  let index = { format: 2, version: 1, canvases: [{ id: 'c', name: 'Canvas', boxes: [{ id: 'b', folder, x: 0, y: 0, w: 1600, h: 1000 }] }] }
  function save() {
    const { state } = assemble(index, cache)
    index = persist({ boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }, state, index, cache)
    return JSON.parse(readFileSync(canvas, 'utf8'))
  }
  const cv = save()
  const note = cv.nodes.find(n => n.file === 'notes/hello.md')
  const image = cv.nodes.find(n => n.file === 'images/b.svg')
  const text = 'Hello [local](images/b.svg) [web](https://example.org) [[hello]]'
  const added = { id: 'from-obsidian', type: 'text', text, x: 250, y: 300, width: 260, height: 90 }
  cv.nodes.unshift({ ...note, id: 'drop1', x: 700, y: 210 })
  cv.nodes.push(added, { ...image, id: 'drop2', x: 820, y: 450 }, { ...added, id: 'empty', text: '' })
  cv.edges.push({ id: 'a', fromNode: added.id, toNode: 'drop1' }, { id: 'b', fromNode: 'drop2', toNode: note.id })
  writeFileSync(canvas, JSON.stringify(cv))
  const saved = save()
  const post = saved.nodes.find(n => n.id === added.id)
  assert.equal(post.type, 'file')
  assert.equal(post.text, undefined)
  assert.deepEqual([post.x, post.y], [250, 300])
  assert.equal(readFileSync(join(root, post.file), 'utf8').trim(), text.replace('](images/', '](../images/'))
  assert.equal(saved.nodes.find(n => n.id === 'empty').type, 'text')
  for (const [n, x, y] of [[note, 700, 210], [image, 820, 450]]) {
    assert.deepEqual(saved.nodes.filter(m => m.file === n.file).map(m => [m.id, m.x, m.y]), [[n.id, x, y]])
  }
  assert.deepEqual(saved.edges, [{ id: 'a', fromNode: post.id, toNode: note.id }, { id: 'b', fromNode: image.id, toNode: note.id }])
  assert.equal(assemble(index, cache).dirty, false)
  const again = save()
  const byId = nodes => Object.fromEntries(nodes.map(n => [n.id, n]))
  assert.deepEqual(byId(again.nodes), byId(saved.nodes))
  assert.deepEqual(again.edges, saved.edges)
  assert.deepEqual(save(), again)
  const sketch = again.nodes.find(n => n.file === 'sketches/drawing.svg')
  for (const [x, y, expectedX, expectedY] of [[1490, 940, 1387, 903], [-50, -40, 0, 0], [300, 450, 300, 450], [1800, 900, 1387, 900], [-500, 1100, 0, 903]]) {
    const snapshot = JSON.parse(readFileSync(canvas, 'utf8'))
    snapshot.nodes.push({ ...sketch, id: 'new-placement', x, y, width: 110, height: 60 })
    writeFileSync(canvas, JSON.stringify(snapshot))
    const next = save()
    assert.deepEqual(next.nodes.filter(n => n.file === sketch.file), [{ ...sketch, x: expectedX, y: expectedY }])
    assert.equal(assemble(index, cache).dirty, false)
  }
})

test('post-it branches sync both ways without replacing Obsidian edge metadata', async t => {
  const { applyPatch } = await import('../server/ops.ts')
  const folder = mkdtempSync(join(tmpdir(), 'pelota-links-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const root = join(folder, 'pelota')
  const canvas = join(root, 'board.canvas')
  mkdirSync(join(root, 'notes'), { recursive: true })
  for (const name of ['one', 'two', 'three']) writeFileSync(join(root, 'notes', name + '.md'), name)
  const cache = { boxes: {} }
  let index = { format: 2, version: 1, canvases: [{ id: 'c', name: 'Canvas', boxes: [{ id: 'b', folder, x: 0, y: 0, w: 1600, h: 1000 }] }] }
  function save(change = () => {}) {
    const { state } = assemble(index, cache)
    const before = { boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }
    change(state.boards[0].nodes.filter(n => n.type === 'idea'), state)
    index = persist(before, state, index, cache)
    return JSON.parse(readFileSync(canvas, 'utf8'))
  }
  let stale
  const cv = save(([a, b]) => {
    b.data.branchFrom = a.id
    stale = structuredClone(b)
  })
  assert.equal(cv.edges.length, 1)
  const first = cv.edges[0]
  const other = cv.nodes.find(n => n.color === '3' && ![first.fromNode, first.toNode].includes(n.id))
  const arrow = { id: 'obs', fromNode: other.id, toNode: first.toNode, color: '4', label: 'also', fromSide: 'bottom', toEnd: 'arrow' }
  cv.edges.push(arrow)
  writeFileSync(canvas, JSON.stringify(cv))
  const both = save(notes => assert.deepEqual(notes.find(n => n.id === first.toNode).data.branchFrom, [first.fromNode, other.id]))
  assert.deepEqual(both.edges, cv.edges)
  assert.equal(assemble(index, cache).dirty, false)
  cv.edges = [arrow]
  writeFileSync(canvas, JSON.stringify(cv))
  const one = save((notes, state) => {
    assert.equal(notes.find(n => n.id === first.toNode).data.branchFrom, other.id)
    const base = stale.data.text
    stale.data.text = 'Edited while Obsidian was open'
    applyPatch(state, 'c', [stale], [], { [stale.id]: base })
  })
  assert.deepEqual(one.edges, [arrow])
  assert.deepEqual(save((notes, state) => {
    const child = structuredClone(notes.find(n => n.id === first.toNode))
    delete child.data.branchFrom
    applyPatch(state, 'c', [child], [], {}, [child.id])
  }).edges, [])
  cv.edges = [first]
  writeFileSync(canvas, JSON.stringify(cv))
  assert.deepEqual(save().edges, [first])
  cv.edges = []
  writeFileSync(canvas, JSON.stringify(cv))
  assert.deepEqual(save(notes => assert.ok(notes.every(n => !n.data.branchFrom))).edges, [])
  assert.equal(assemble(index, cache).dirty, false)
})
