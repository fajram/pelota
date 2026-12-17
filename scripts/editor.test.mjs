import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { destination, save } from '../editors/vscode/note.cjs'
import { assemble } from '../server/folders.ts'
import { postItRefs } from '../src/codeRefs.ts'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pelota-extension-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

async function board(folder) {
  const dir = join(folder, 'pelota')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, '.board.json'), JSON.stringify({ title: 'Checkout', cards: {} }))
}

test('the closest board receives a human post-it and an editor link, never the code', async t => {
  const root = await fixture(t)
  const folder = join(root, 'web')
  await board(root)
  await board(folder)
  await mkdir(join(folder, 'src', '[id]'), { recursive: true })
  const files = ['src/checkout.ts', 'src/My Card.tsx', 'src/[id]/page.tsx', 'Makefile']
  for (const file of files) {
    const path = join(folder, file)
    await writeFile(path, 'private source')
    const target = await destination(path, 42)
    assert.equal(target.title, 'Checkout')
    await save(target, 'Simplify this')
  }
  const entry = { id: 'board', folder, x: 0, y: 0, w: 480, h: 280 }
  const { state } = assemble({ format: 2, version: 1, canvases: [{ id: 'one', name: 'Canvas', boxes: [entry] }] }, { boxes: {} })
  const cards = state.boards[0].nodes.filter(n => n.type === 'idea')
  assert.equal(cards.length, files.length)
  assert.deepEqual(cards.map(({ data }) => {
    assert.equal(data.by, undefined)
    assert.ok(data.text.startsWith('Simplify this\n\n') && !data.text.includes('private source'))
    const [ref] = postItRefs(data.text)
    assert.equal(ref.line, 42)
    return ref.file
  }).sort(), files.sort())
  assert.deepEqual(await readdir(join(root, 'pelota')), ['.board.json'])
})

test('no board or redirected notes folder leaves the project alone', async t => {
  const root = await fixture(t)
  const file = join(root, 'a.js')
  await writeFile(file, 'original')
  await assert.rejects(destination(file, 1), /Drop this project/)
  await board(root)
  await symlink(root, join(root, 'pelota', 'notes'))
  const target = await destination(file, 1)
  await assert.rejects(save(target, 'Example'), /symbolic link/)
  assert.equal(await readFile(file, 'utf8'), 'original')
  assert.deepEqual((await readdir(root)).sort(), ['a.js', 'pelota'])
})
