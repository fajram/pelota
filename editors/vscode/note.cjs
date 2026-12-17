const { lstat, mkdir, readFile, realpath, writeFile } = require('node:fs/promises')
const { basename, dirname, join, relative, sep } = require('node:path')

async function stat(path) {
  try { return await lstat(path) } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

// A nested project can have its own board. Never create a board on the user's behalf.
async function project(directory) {
  for (let root = await realpath(directory); ; root = dirname(root)) {
    const board = join(root, 'pelota')
    const meta = join(board, '.board.json')
    if ((await stat(meta))?.isFile()) {
      if (!(await stat(board)).isDirectory()) throw new Error('The board folder must not be a symbolic link.')
      const { title } = JSON.parse(await readFile(meta, 'utf8'))
      return { board, title: title || basename(root) }
    }
    if (dirname(root) === root) throw new Error('Drop this project folder onto the Pelota canvas first.')
  }
}

async function destination(file, line) {
  const source = await realpath(file)
  if (!(await stat(source))?.isFile()) throw new Error('Save the file before sending a note.')
  const target = await project(dirname(source))
  const path = relative(dirname(target.board), source).split(sep).join('/')
  if (/[\r\n`]/.test(path)) throw new Error('This file name cannot be linked from a post-it.')
  return { ...target, reference: `${path}:${line}` }
}

async function save({ board, reference }, text) {
  const notes = join(board, 'notes')
  if (!(await stat(board))?.isDirectory() || !(await stat(join(board, '.board.json')))?.isFile()) {
    throw new Error('The board moved. Select the code again.')
  }
  try { await mkdir(notes) } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
  if (!(await stat(notes))?.isDirectory()) throw new Error('The notes folder must not be a symbolic link.')
  const slug = text.toLowerCase().match(/[\p{L}\p{N}]+/gu)?.slice(0, 6).join('-').slice(0, 60) || 'note'
  const link = /^[\w.@+/-]+\.[a-zA-Z][\w-]*:\d+$/.test(reference) ? reference : '`' + reference + '`'
  const body = text + '\n\n' + link + '\n'
  for (let n = 1; ; n++) {
    const file = join(notes, (n === 1 ? slug : slug + '-' + n) + '.md')
    try {
      await writeFile(file, body, { flag: 'wx' })
      return
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  }
}

module.exports = { destination, project, save }
