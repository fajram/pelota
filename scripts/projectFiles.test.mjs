import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('quick open accepts listed files and rejects ignored files, aliases and traversal', async t => {
  const { pickedFile } = await import('../server/links.ts')
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'pelota-pick-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  writeFileSync(join(dir, 'My Card.ts'), 'a')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  writeFileSync(join(dir, '.gitignore'), 'private.ts\n')
  writeFileSync(join(dir, 'private.ts'), 'local only')
  symlinkSync('private.ts', join(dir, 'alias.ts'))
  assert.deepEqual(await pickedFile(dir, 'My Card.ts'), { file: 'My Card.ts' })
  for (const name of ['private.ts', 'alias.ts', '../My Card.ts', '.git/config']) {
    await assert.rejects(pickedFile(dir, name), /no longer available/)
  }
  writeFileSync(join(dir, '.gitignore'), '*.ts\n')
  await assert.rejects(pickedFile(dir, 'My Card.ts'), /no longer available/)
})

test('search combines paths, project text, full board documents and notes without reading ignored files or symlinks', async t => {
  const { searchProject } = await import('../server/links.ts')
  const { locsOf } = await import('../server/folders.ts')
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'pelota-search-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  writeFileSync(join(dir, '.gitignore'), 'private.ts\n')
  for (const file of ['private.ts', 'source.ts']) writeFileSync(join(dir, file), 'A Needle here')
  writeFileSync(join(dir, 'needle.md'), 'by name')
  writeFileSync(join(dir, 'binary'), 'needle\0')
  writeFileSync(join(dir, 'board.md'), 'x'.repeat(800) + 'needle')
  symlinkSync('private.ts', join(dir, 'alias.ts'))
  const state = { boards: [{ nodes: [
    { type: 'primer', id: 'box', data: { folder: dir } },
    { type: 'idea', id: 'note', parentId: 'box', data: { text: 'A needle.' } },
    { type: 'heading', id: 'heading', parentId: 'box', data: { text: 'needle' } },
    { type: 'file', id: 'doc', parentId: 'box', data: { name: 'board.md', kind: 'text' } },
  ] }] }
  locsOf(state).set('doc', { box: 'box', rel: 'board.md' })
  const hits = await searchProject(state, 'box', 'NEEDLE', new AbortController().signal)
  assert.deepEqual(hits.map(h => h.card || h.file).sort(), ['doc', 'heading', 'needle.md', 'note', 'source.ts'])
  assert.equal(hits.find(h => h.file === 'source.ts').snippet, 'A Needle here')
})
