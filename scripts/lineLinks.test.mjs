import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { linkKey, rememberLines, resolveLine } from '../server/lineLinks.ts'

function fixture(t, code) {
  const dir = mkdtempSync(join(tmpdir(), 'pelota-links-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'My Card.ts')
  const write = text => writeFileSync(file, text)
  write(code)
  const key = linkKey('n', 'My Card.ts:2')
  const cache = rememberLines(dir)
  cache.remember('n', 'See `My Card.ts:2`')
  const saved = JSON.parse(JSON.stringify(cache.links))
  return { dir, file, saved, key, write, resolve: () => resolveLine(file, 2, saved[key]) }
}

test('a line follows insertions and moves without caching source or changing the note', t => {
  const f = fixture(t, 'intro\n  const amount = subtotal()\nend')
  assert.equal(f.resolve(), 2)
  assert.doesNotMatch(JSON.stringify(f.saved), /subtotal|intro|My Card/)
  f.write('const amount = subtotal()\r\nend\r\n')
  assert.equal(f.resolve(), 1)
  const updated = rememberLines(f.dir, f.saved)
  updated.remember('n', 'See `My Card.ts:2` again')
  assert.deepEqual(updated.links, f.saved)
  f.write('intro\nreplaced\nend')
  assert.equal(f.resolve(), undefined)
  assert.equal(resolveLine(f.file, 2), undefined)
})

test('matching neighbors distinguish duplicated lines, never prefer the old number', t => {
  const f = fixture(t, 'first\nreturn total\nend')
  f.write('other\nreturn total\nstop\nfirst\nreturn total\nend')
  assert.equal(f.resolve(), 5)
  f.write('first\nreturn total\nend\nfirst\nreturn total\nend')
  assert.equal(f.resolve(), undefined)
})

test('an indistinguishable duplicate left after deletion is not the original', t => {
  const f = fixture(t, 'first\nreturn total\nend\nfirst\nreturn total\nend')
  assert.equal(f.resolve(), 2)
  f.write('first\nreturn total\nend')
  assert.equal(f.resolve(), undefined)
})

test('no guesses for old imports, invalid lines, binaries, oversized files or escaping links', t => {
  const f = fixture(t, 'first\nconst ok = true')
  function checkMissing(ref, latest) {
    const cache = rememberLines(f.dir)
    cache.remember('n', ref, latest)
    assert.deepEqual(Object.values(cache.links), [null])
  }
  checkMissing('`My Card.ts:2`', 1)
  checkMissing('`My Card.ts:3`')
  f.write('first\nconst ok = true\0')
  checkMissing('`My Card.ts:2`')
  f.write('first\n' + 'a'.repeat(1024 * 1024))
  checkMissing('`My Card.ts:2`')
  const other = fixture(t, 'outside\nsecret')
  symlinkSync(other.file, join(f.dir, 'escape.ts'))
  checkMissing('escape.ts:2')
})

test('a batch of notes on one file all keep their original positions', t => {
  const code = Array.from({ length: 150 }, (_, i) => 'const item = ' + i).join('\n')
  const f = fixture(t, code)
  const { remember, links } = rememberLines(f.dir)
  for (let n = 1; n <= 150; n++) remember('id' + n, '`My Card.ts:' + n + '`')
  assert.equal(Object.values(links).filter(Boolean).length, 150)
  f.write('// prepended\n' + code)
  assert.equal(resolveLine(f.file, 150, links[linkKey('id150', 'My Card.ts:150')]), 151)
})

test('editor notes survive reload with no anchor data in the project', async t => {
  const { destination, save } = await import('../editors/vscode/note.cjs')
  const { assemble, persist, locsOf } = await import('../server/folders.ts')
  const { mkdirSync, readFileSync } = await import('node:fs')
  const f = fixture(t, 'first\nconst original = 1\nlast')
  const board = join(f.dir, 'pelota')
  mkdirSync(board)
  writeFileSync(join(board, '.board.json'), JSON.stringify({ title: 'Checkout', cards: {} }))
  await save(await destination(f.file, 2), 'Review this')
  const index = { format: 2, version: 1, canvases: [{ id: 'one', name: 'Canvas', boxes: [
    { id: 'board', folder: f.dir, x: 0, y: 0, w: 480, h: 280 },
  ] }] }
  const cache = { boxes: {} }
  const { state } = assemble(index, cache)
  const note = state.boards[0].nodes.find(n => n.type === 'idea')
  const location = locsOf(state).get(note.id)
  const next = persist({ boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }, state, index, cache)
  const restored = JSON.parse(JSON.stringify(cache))
  const anchor = restored.boxes.board.lineLinks[linkKey(note.id, 'My Card.ts:2')]
  assert.ok(anchor)
  f.write('// inserted\nfirst\nconst original = 1\nlast')
  assert.equal(resolveLine(f.file, 2, anchor), 3)
  const reloaded = assemble(next, restored).state.boards[0].nodes.find(n => n.id === note.id)
  assert.equal(reloaded.data.text, note.data.text)
  for (const path of [location.rel, 'pelota/.board.json', 'pelota/board.canvas']) {
    const raw = readFileSync(join(f.dir, path), 'utf8')
    assert.ok(!raw.includes(anchor.lineHash) && !raw.includes('const original'))
  }
})
