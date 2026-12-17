// Local API for the web app, mounted into the Vite dev server at /api.
// The app reads and writes the same boards the MCP server uses (each in its own folder).
//
//   GET  /api/state    → PrimerState
//   GET  /api/version  → { version }
//   GET  /api/events   → server-sent events: { version } whenever anything changed (agents, folders, saves)
//   POST /api/patch    → { boardId, upserts, removes } → { version }
//   POST /api/boards   → { op: create | rename | delete, … } → { version }
//   GET  /api/agents   → { agents: AgentStatus[] }   (which agents are here, connected or not)
//   POST /api/agents/connect → { id, off? } → { agents }   (connect, or disconnect with off)
//   GET  /api/dock     → { agents: DockAgent[] }   (agents to drag onto boxes)
//   POST /api/launch   → { agent, box } → { folder, linked }   (open a local agent on a box)
//   POST /api/files    → { box, name, kind, text | base64, position?, size? } → { node }   (add a file)
//   POST /api/editor   → { box } or { note, value } (a project file referenced by a post-it)
//   POST /api/open     → { id }   (open a file card in its own app)
//   POST /api/files/text → { id, text }; POST /api/files/rename → { id, name }
//   GET  /api/files/text?id= → { text };  GET /api/file/<id> → the file's bytes (images)
//   POST /api/box      → { op: choose-folder | reveal-folder, box }
//   POST /api/drop-folder → { name, entries, canvas?, x, y } → { box, folder, existed } | null   (a folder dropped on the canvas)
//   POST /api/sample → { canvas?, x, y } → { box, existed }   (Try a sample board: server/sample.ts)
//   POST /api/start    → { pick, canvas? } → { box, title, imported } | null   (first board, from a project folder)
import type { IncomingMessage, ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import type { Connect, Plugin } from 'vite'
import { z } from 'zod'
import { agentStatuses, connectAgent, disconnectAgent, agentsFromPrimer, refreshClaudePlugin } from './connect.ts'
import { dataFile, mutate, readState, readVersion } from './db.ts'
import { chooseFolder, dockAgents, dropFolder, launch, openEditor, openFile, revealFile, revealFolder, showTerminal } from './launch.ts'
import { makeSample } from './sample.ts'
import { startsAtLogin, takeAutoNotice } from './login.ts'
import { prepareCopies, pathOf, putFile, readBytes, renameFile, writeText } from './files.ts'
import { extOf, IMAGE_MIME } from './folders.ts'
import { noteLinks } from './links.ts'
import { postItRefs } from '../src/codeRefs.ts'
import { applyPatch, boardOp, findBox, findNote, PrimerError } from './ops.ts'
import { closeTerm, followTerm, getTerm, listTerms, termInput, termResize } from './terminal.ts'
import { bringBack, archivedOn, archiveCards } from './archive.ts'
import { contributors } from './contributors.ts'
import { gitState, keepOutOfGit } from './git.ts'
import { runningAgents } from './running.ts'
import { writeSelection } from './selection.ts'
import { ensureWatching, onVersion } from './watch.ts'
import type { StoredNode } from '../src/model.ts'

const MAX_BODY_BYTES = 30_000_000 // images arrive as base64
/** The repo folder, for the Connect panel's setup commands. */
const ROOT = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')

const Patch = z.object({
  boardId: z.string(),
  upserts: z.array(z.object({ id: z.string(), type: z.enum(['idea', 'source', 'primer', 'file', 'drawing', 'heading']) }).passthrough()).max(5000),
  removes: z.array(z.string()).max(5000),
})
const BoardOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create'), id: z.string(), name: z.string().max(200) }),
  z.object({ op: z.literal('rename'), id: z.string(), name: z.string().max(200) }),
  z.object({ op: z.literal('delete'), id: z.string() }),
])
const NewFile = z.object({
  box: z.string(),
  name: z.string().min(1).max(200),
  kind: z.enum(['text', 'image', 'other']),
  text: z.string().optional(),
  base64: z.string().optional(),
  position: z.object({ x: z.number(), y: z.number() }).optional(),
  size: z.object({ w: z.number().min(40).max(4000), h: z.number().min(40).max(4000) }).optional(),
})

const BoxOp = z.object({ op: z.enum(['choose-folder', 'reveal-folder']), box: z.string() })

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

/** Only the app itself may write, so other websites can't change your data. */
function fromThisApp(req: IncomingMessage): boolean {
  const origin = req.headers.origin
  if (!origin) return req.method === 'GET'
  try {
    return new URL(origin).host === req.headers.host
  } catch {
    return false
  }
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > MAX_BODY_BYTES) {
        reject(new Error('Request too large.'))
        req.destroy()
      }
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(body))
      } catch {
        reject(new Error('Invalid JSON.'))
      }
    })
    req.on('error', reject)
  })
}

function eventStream(res: ServerResponse, subscribe: (emit: (event: unknown) => void) => () => void) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' })
  const stop = subscribe((event) => res.write(`data: ${JSON.stringify(event)}\n\n`))
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000)
  res.once('close', () => {
    stop()
    clearInterval(ping)
  })
}

export const handler: Connect.NextHandleFunction = async (req, res, next) => {
  const url = req.url ?? ''
  const path = url.split('?', 1)[0]
  const param = (key: string) => new URL(url, 'http://x').searchParams.get(key) ?? ''
  if (!fromThisApp(req)) return send(res, 403, { error: 'Forbidden' })
  try {
    if (req.method === 'GET' && path === '/state') return send(res, 200, { ...readState(), file: dataFile(), root: ROOT })
    if (req.method === 'GET' && path === '/agents') return send(res, 200, { agents: await agentStatuses() })
    if (req.method === 'GET' && path === '/dock') return send(res, 200, { agents: await dockAgents() })
    if (req.method === 'GET' && path === '/login-item') return send(res, 200, { on: startsAtLogin(), auto: takeAutoNotice() })
    if (req.method === 'GET' && path.startsWith('/file/')) {
      const got = readBytes(readState(), decodeURIComponent(path.slice(6)))
      if (!got) return send(res, 404, { error: 'Missing.' })
      res.statusCode = 200
      res.setHeader('Content-Type', got.node.data.kind === 'image' ? (IMAGE_MIME[extOf(got.node.data.name)] ?? 'application/octet-stream') : 'text/plain; charset=utf-8')
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
      res.setHeader('Cache-Control', 'no-cache')
      return res.end(got.bytes)
    }
    if (req.method === 'GET' && path === '/files/text') {
      const id = param('id')
      const got = readBytes(readState(), id)
      return send(res, 200, { text: got ? got.bytes.toString('utf8') : '' })
    }
    if (req.method === 'GET' && path === '/events') {
      ensureWatching()
      return eventStream(res, (emit) => {
        emit({ version: readVersion() })
        return onVersion((version) => emit({ version }))
      })
    }
    if (req.method === 'GET' && path === '/terms') return send(res, 200, { terms: listTerms() })
    if (req.method === 'GET' && path === '/running') return send(res, 200, { running: await runningAgents() })
    if (req.method === 'GET' && path === '/contributors') return send(res, 200, await contributors(readState(), param('canvas')))
    if (req.method === 'GET' && path === '/git') {
      const { box } = findBox(readState(), param('box'))
      return send(res, 200, { state: gitState(box.data.folder) })
    }
    if (req.method === 'GET' && path === '/archive') return send(res, 200, { notes: archivedOn(param('box')) })
    if (req.method === 'GET' && path === '/term/stream') {
      // Resolve the session before sending stream headers so a missing tab still gets a JSON 404.
      let term
      try {
        term = getTerm(param('id'))
      } catch (e) {
        return send(res, 404, { error: (e as Error).message })
      }
      return eventStream(res, (emit) => followTerm(term, emit))
    }
    if (req.method === 'GET' && path === '/version') {
      ensureWatching()
      return send(res, 200, { version: readVersion() })
    }
    if (req.method === 'POST') {
      if (!req.headers['content-type']?.includes('application/json')) return send(res, 415, { error: 'Expected JSON.' })
      const body = await readBody(req)
      if (path === '/patch') {
        const p = Patch.parse(body)
        const { version, result: copies } = mutate((s) => {
          const upserts = p.upserts as unknown as StoredNode[]
          const files = prepareCopies(s, p.boardId, upserts)
          applyPatch(s, p.boardId, upserts, p.removes)
          return files
        })
        return send(res, 200, { version, copies })
      }
      if (path === '/selection') {
        const s = z.object({ box: z.string().nullable(), ids: z.array(z.string()).max(1000) }).parse(body)
        writeSelection(s.box, s.ids)
        return send(res, 200, {})
      }
      if (path === '/boards') {
        const op = BoardOp.parse(body)
        return send(res, 200, { version: mutate((s) => boardOp(s, op)).version })
      }
      if (path === '/files') {
        const f = NewFile.parse(body)
        const bytes = f.base64 !== undefined ? Buffer.from(f.base64, 'base64') : (f.text ?? '')
        const { result, version } = mutate((s) => {
          const r = putFile(s, f.box, { name: f.name, kind: f.kind }, bytes, { size: f.size })
          if (f.position && r.created) r.node.position = { x: Math.round(f.position.x), y: Math.round(f.position.y) }
          return r.node
        })
        return send(res, 200, { node: result, version })
      }
      if (path === '/files/text') {
        const { id, text } = z.object({ id: z.string(), text: z.string().max(5_000_000) }).parse(body)
        return send(res, 200, { node: mutate((s) => writeText(s, id, text)).result })
      }
      if (path === '/files/rename') {
        const { id, name } = z.object({ id: z.string(), name: z.string().min(1).max(200) }).parse(body)
        return send(res, 200, { node: mutate((s) => renameFile(s, id, name)).result })
      }
      if (path === '/open' || path === '/reveal') {
        const { id } = z.object({ id: z.string() }).parse(body)
        const file = pathOf(readState(), id)
        if (path === '/reveal') await revealFile(file)
        else await openFile(file)
        return send(res, 200, {})
      }
      if (path === '/agents/connect') {
        const { id, off } = z.object({ id: z.enum(['claude-code', 'codex']), off: z.boolean().optional() }).parse(body)
        await (off ? disconnectAgent(id) : connectAgent(id))
        return send(res, 200, { agents: await agentStatuses() })
      }
      if (path === '/launch') {
        const o = z.object({ agent: z.enum(['claude-code', 'codex', 'opencode']), box: z.string(), panel: z.object({ cols: z.number(), rows: z.number(), dark: z.boolean().optional() }).optional() }).parse(body)
        return send(res, 200, await launch(o.agent, o.box, o.panel ? { panel: o.panel } : { terminal: true }))
      }
      if (path === '/running/show') {
        await showTerminal()
        return send(res, 200, {})
      }
      if (path === '/term/input') {
        const { id, data } = z.object({ id: z.string(), data: z.string().max(1_000_000) }).parse(body)
        termInput(id, data)
        return send(res, 200, {})
      }
      if (path === '/term/resize') {
        const { id, cols, rows, dark } = z.object({ id: z.string(), cols: z.number(), rows: z.number(), dark: z.boolean().optional() }).parse(body)
        termResize(id, cols, rows, dark)
        return send(res, 200, {})
      }
      if (path === '/term/close') {
        const { id } = z.object({ id: z.string() }).parse(body)
        closeTerm(id)
        return send(res, 200, { terms: listTerms() })
      }
      if (path === '/sample') {
        const o = z.object({ canvas: z.string().optional(), x: z.number(), y: z.number() }).parse(body)
        return send(res, 200, makeSample(o))
      }
      if (path === '/drop-folder') {
        const o = z.object({ name: z.string().min(1).max(255), entries: z.array(z.string().max(255)).max(2000), canvas: z.string().optional(), x: z.number(), y: z.number() }).parse(body)
        return send(res, 200, { dropped: await dropFolder(o) })
      }
      if (path === '/archive') {
        const op = z.union([z.object({ op: z.literal('archive'), ids: z.array(z.string()).min(1).max(200) }), z.object({ op: z.literal('restore'), box: z.string(), file: z.string().max(255) })]).parse(body)
        if (op.op === 'archive') return send(res, 200, { archived: archiveCards(op.ids) })
        return send(res, 200, { id: bringBack(op.box, op.file) ?? null })
      }
      if (path === '/git') {
        const op = z.object({ box: z.string(), keepOut: z.boolean() }).parse(body)
        return send(res, 200, { state: keepOutOfGit(findBox(readState(), op.box).box.data.folder, op.keepOut) })
      }
      if (path === '/links') {
        const op = z.object({ box: z.string(), files: z.array(z.string().max(4096)).max(4096).optional() }).parse(body)
        return send(res, 200, await noteLinks(readState(), op.box, op.files))
      }
      if (path === '/editor') {
        const op = z.union([z.object({ box: z.string() }), z.object({ note: z.string(), value: z.string() })]).parse(body)
        const state = readState()
        if ('box' in op) await openEditor(findBox(state, op.box).box.data.folder)
        else {
          const { node } = findNote(state, op.note)
          const ref = postItRefs(node.data.text).find((r) => r.value === op.value)
          if (!node.parentId || !ref?.file) throw new PrimerError('This reference changed. Check the post-it and try again.')
          await openEditor(findBox(state, node.parentId).box.data.folder, { file: ref.file, line: ref.line })
        }
        return send(res, 200, {})
      }
      if (path === '/box') {
        const op = BoxOp.parse(body)
        if (op.op === 'choose-folder') {
          const r = await chooseFolder(op.box)
          return send(res, 200, { folder: r?.folder ?? null, how: r?.how ?? null })
        }
        // Only the box's own folder, so this can't open arbitrary paths.
        await revealFolder(findBox(readState(), op.box).box.data.folder)
        return send(res, 200, {})
      }
    }
  } catch (e) {
    if (e instanceof z.ZodError) return send(res, 400, { error: 'Invalid request.' })
    if (e instanceof PrimerError) return send(res, 409, { error: e.message })
    return send(res, 500, { error: e instanceof Error ? e.message : 'Failed.' })
  }
  next()
}

export function apiPlugin(): Plugin {
  return {
    name: 'pelota-api',
    configureServer(server) {
      server.middlewares.use('/api', handler)
      ensureWatching()
      void agentsFromPrimer().then(refreshClaudePlugin) // agents set up by Primer (the old name), then Claude Code's copy of the plugin, if Pelota changed since
    },
  }
}
