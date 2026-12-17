const vscode = require('vscode')
const { dirname, join } = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { destination, project, save } = require('./note.cjs')

async function sendSelection() {
  const editor = vscode.window.activeTextEditor
  if (!editor || editor.selection.isEmpty || editor.document.uri.scheme !== 'file') {
    void vscode.window.showInformationMessage('Select code in a local file first.')
    return
  }
  try {
    const target = await destination(editor.document.uri.fsPath, editor.selection.start.line + 1)
    const text = await vscode.window.showInputBox({
      title: `Send to Pelota · ${target.title}`,
      placeHolder: 'What should we remember?',
      prompt: target.reference,
      validateInput: value => value.trim() ? undefined : 'Write a short note.',
    })
    if (!text?.trim()) return
    await save(target, text.trim())
    vscode.window.setStatusBarMessage(`Post-it added to ${target.title}`, 3500)
  } catch (error) {
    void vscode.window.showErrorMessage(`Send to Pelota: ${error.message}`)
  }
}

async function openProject(resource) {
  const uri = resource?.scheme ? resource : vscode.window.activeTextEditor?.document.uri
  const folders = vscode.workspace.workspaceFolders ?? []
  const folder = uri?.scheme === 'file' ? dirname(uri.fsPath)
    : folders.length === 1 && folders[0].uri.scheme === 'file' ? folders[0].uri.fsPath : undefined
  if (!folder) return vscode.window.showInformationMessage('Open a local project file first.')
  try {
    const { board } = await project(folder)
    // Explicitly target Pelota without changing the default app for JSON Canvas files.
    await promisify(execFile)('/usr/bin/open', ['-a', '/Applications/Pelota.app', join(board, 'board.canvas')])
  } catch (error) {
    const reason = error.cmd ? 'Install the Pelota Mac app in Applications and check that the board still exists.' : error.message
    void vscode.window.showErrorMessage(`Open in Pelota: ${reason}`)
  }
}

// Scope the title button to each visible file, including split editor groups.
function watchBoards(context) {
  let generation = 0
  const refresh = async () => {
    const request = ++generation
    const files = await Promise.all(vscode.window.visibleTextEditors.map(async ({ document }) => {
      if (document.uri.scheme !== 'file') return
      try {
        await project(dirname(document.uri.fsPath))
        return document.uri.fsPath
      } catch { /* No readable board for this file. */ }
    }))
    if (request === generation) await vscode.commands.executeCommand('setContext', 'pelota.boardFiles', files.filter(Boolean))
  }
  const watcher = vscode.workspace.createFileSystemWatcher('**/pelota/.board.json', false, true, false)
  context.subscriptions.push(watcher, watcher.onDidCreate(refresh), watcher.onDidDelete(refresh),
    vscode.window.onDidChangeVisibleTextEditors(refresh))
  void refresh()
}

exports.activate = context => {
  watchBoards(context)
  context.subscriptions.push(vscode.commands.registerCommand('pelota.openProject', openProject))
  context.subscriptions.push(vscode.commands.registerCommand('pelota.sendSelection', sendSelection))
}
