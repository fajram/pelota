import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assemble, locsOf, persist } from '../server/folders.ts'

test('a Finder rename between loading and saving cannot recreate the old workspace', t => {
  const root = mkdtempSync(join(tmpdir(), 'pelota-move-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const old = process.env.PELOTA_WORKSPACES
  process.env.PELOTA_WORKSPACES = root
  t.after(() => {
    if (old === undefined) delete process.env.PELOTA_WORKSPACES
    else process.env.PELOTA_WORKSPACES = old
  })
  const folder = join(root, 'Before')
  const moved = join(root, 'After')
  mkdirSync(join(folder, 'pelota', 'notes'), { recursive: true })
  writeFileSync(join(folder, 'pelota', 'notes', 'idea.md'), 'Keep me')
  const index = { format: 2, version: 1, canvases: [{ id: 'c', name: 'Canvas', boxes: [{ id: 'b', folder, x: 0, y: 0, w: 600, h: 400 }] }] }
  const cache = { boxes: {} }
  const { state } = assemble(index, cache)
  const before = { boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }
  renameSync(folder, moved)
  assert.throws(() => persist(before, state, index, cache), /folder moved/)
  assert.equal(existsSync(folder), false)
  assert.equal(readFileSync(join(moved, 'pelota', 'notes', 'idea.md'), 'utf8'), 'Keep me')
})

test('a workspace rename survives an unavailable macOS reference without adopting a copy', t => {
  const root = mkdtempSync(join(tmpdir(), 'pelota-rename-'))
  const old = process.env.PELOTA_WORKSPACES
  process.env.PELOTA_WORKSPACES = root
  t.after(() => {
    if (old === undefined) delete process.env.PELOTA_WORKSPACES
    else process.env.PELOTA_WORKSPACES = old
    rmSync(root, { recursive: true, force: true })
  })
  const folder = join(root, 'Before')
  const moved = join(root, 'After')
  for (const dir of [folder, join(root, 'A copy')]) {
    mkdirSync(join(dir, 'pelota', 'notes'), { recursive: true })
    writeFileSync(join(dir, 'pelota', 'notes', 'idea.md'), 'Keep me')
  }
  const index = { format: 2, version: 1, canvases: [{ id: 'c', name: 'Canvas', boxes: [{ id: 'rename-test', folder, x: 0, y: 0, w: 600, h: 400 }] }] }
  const cache = { boxes: {} }
  const { state } = assemble(index, cache)
  const next = persist({ boards: structuredClone(state.boards), locs: new Map(locsOf(state)) }, state, index, cache)
  renameSync(folder, moved)
  const result = assemble(next, cache)
  const board = result.state.boards[0].nodes.find(n => n.id === 'rename-test')
  assert.equal(board?.data.folder, moved)
  assert.equal(board.data.title, 'After')
  assert.ok(result.state.boards[0].nodes.some(n => n.parentId === board.id && n.data.text === 'Keep me'))
  assert.equal(existsSync(folder), false)
})
