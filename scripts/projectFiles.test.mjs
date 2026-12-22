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

test('post-it references preserve paths, card priority and punctuation without guessing line links', async () => {
  const { postItRefs } = await import('../src/noteRefs.ts')
  const text = 'See src/player.js, ./main.ts and `src/My Card.tsx`. Review Design notes.md.'
  const refs = postItRefs(text, [{ name: 'Design notes.md', id: 'note' }])
  assert.deepEqual(refs.map(r => r.card ?? r.file), ['src/player.js', 'main.ts', 'src/My Card.tsx', 'note'])
  for (const ref of refs) assert.equal(text.slice(ref.start, ref.start + ref.value.length), ref.value)
  assert.deepEqual(postItRefs('src/player.js:42 src/player.js#L7 /outside.js ../private.ts `file.js:10`'), [])
  assert.deepEqual(postItRefs('https://example.org/test.js [README.md](https://example.org)').map(r => r.url),
    ['https://example.org/test.js', 'https://example.org'])
  assert.equal(postItRefs('[player](../../src/player.js)')[0].file, 'src/player.js')
})

test('post-it file links follow exact project paths and disappear on removal', async t => {
  const { noteLinks } = await import('../server/links.ts')
  const { locsOf } = await import('../server/folders.ts')
  const { mkdirSync, unlinkSync } = await import('node:fs')
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'pelota-links-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  execFileSync('git', ['init', '-q'], { cwd: dir })
  for (const folder of ['src', 'test']) {
    mkdirSync(join(dir, folder))
    writeFileSync(join(dir, folder, 'player.js'), 'const player = 1')
  }
  writeFileSync(join(dir, '.gitignore'), 'private.js\n')
  writeFileSync(join(dir, 'private.js'), '')
  writeFileSync(join(dir, 'AGENTS.md'), '')
  symlinkSync('src/player.js', join(dir, 'alias.js'))
  const state = { boards: [{ nodes: [{ type: 'primer', id: 'box', data: { folder: dir } }] }] }
  locsOf(state).set('guide', { box: 'box', rel: 'AGENTS.md' })
  const files = ['player.js', 'src/player.js', 'src/player.js:1', '../player.js', 'private.js', 'alias.js', 'missing.ts', 'AGENTS.md']
  const guide = { file: 'AGENTS.md', card: 'guide' }
  assert.deepEqual(await noteLinks(state, 'box', files), [guide, { file: 'src/player.js' }])
  execFileSync('git', ['add', 'src/player.js'], { cwd: dir })
  unlinkSync(join(dir, 'src/player.js'))
  assert.deepEqual(await noteLinks(state, 'box', files), [guide])
})

test('a drop links one locally excluded source file without exposing its siblings or making a copy', async t => {
  const { matchCodeFile, pickedFile, noteLinks, searchProject } = await import('../server/links.ts')
  const { projectSource } = await import('../server/projectSource.ts')
  const { execFileSync } = await import('node:child_process')
  const { mkdirSync, readFileSync, unlinkSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'pelota-drop-'))
  const home = process.env.PELOTA_HOME
  process.env.PELOTA_HOME = join(dir, '.local')
  t.after(() => {
    if (home === undefined) delete process.env.PELOTA_HOME
    else process.env.PELOTA_HOME = home
    rmSync(dir, { recursive: true, force: true })
  })
  execFileSync('git', ['init', '-q'], { cwd: dir })
  const file = 'examples/music-player/waveform.js'
  const other = 'examples/music-player/other.js'
  mkdirSync(join(dir, 'examples/music-player'), { recursive: true })
  writeFileSync(join(dir, '.git/info/exclude'), '/examples/music-player/\n')
  writeFileSync(join(dir, file), 'render()')
  writeFileSync(join(dir, other), 'private()')
  const state = { boards: [{ nodes: [{ type: 'primer', id: 'box', data: { folder: dir } }] }] }
  const drop = text => matchCodeFile(state, 'box', 'waveform.js', text)
  assert.equal(await drop('wrong()'), null)
  writeFileSync(join(dir, 'waveform.js'), 'render()')
  assert.equal(await drop('render()'), null)
  unlinkSync(join(dir, 'waveform.js'))
  await assert.rejects(pickedFile(dir, file))
  assert.equal(await drop('render()'), file)
  assert.deepEqual(await noteLinks(state, 'box', [file, other]), [{ file }])
  await assert.rejects(pickedFile(dir, other))
  assert.deepEqual(await searchProject(state, 'box', 'waveform', new AbortController().signal), [])
  const ref = await pickedFile(dir, file)
  const { version } = projectSource(dir, ref)
  projectSource(dir, ref, { version, text: 'updated()' })
  assert.equal(readFileSync(join(dir, file), 'utf8'), 'updated()')
  assert.deepEqual(await pickedFile(dir, file), ref)
  unlinkSync(join(dir, file))
  symlinkSync('other.js', join(dir, file))
  await assert.rejects(pickedFile(dir, file))
})
