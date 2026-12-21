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
