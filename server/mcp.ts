// Primer's MCP server (stdio). Lets Claude Code and Codex read and
// write the same boxes the person sees on the canvas, so no agent starts from scratch.
//
//   node server/mcp.ts            (dev)
//   node plugin/server/primer-mcp.mjs  (bundled into the Claude Code plugin)
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { AGENTS_MD, allBoxes, childrenOf } from '../src/model.ts'
import { mutate, readState } from './db.ts'
import { boxMarkdown, drawingPath, putFile, readBytes, writeText } from './files.ts'
import {
  addNote,
  addSource,
  boxForFolder,
  createBox,
  findBox,
  linkFolder,
  PrimerError,
  removeNote,
  search,
  updateNote,
} from './ops.ts'

const server = new McpServer(
  { name: 'primer', version: '0.1.0' },
  {
    instructions: [
      'Primer stores the person\'s projects as "boards" on a canvas, like desktops: an AGENTS.md file with standing instructions, post-its, text files, images, sketches, sources, saved past conversations, and linked folders. Claude Code and Codex share these boards, so either can pick up where the other stopped.',
      "When you start work on a project, call get_board (with the board, or the folder you're working in) and follow its AGENTS.md. The post-its are the project's current state.",
      'Keep the board current, so the next agent (possibly a different tool) can continue: when a decision is made or work is done, add a post-it for it, update post-its that changed, and remove ones that are done or wrong. One short point per post-it (under ~200 characters).',
      'Do this before you finish a meaningful piece of work. Change post-its others wrote only when they are clearly out of date.',
      'Look at the board\'s images and sketches when they matter to the task (read_file, or open the path). Past conversations are saved as files: read one only when you need its detail.',
    ].join('\n'),
  },
)

/** The client's name, used to sign the post-its it writes. */
function clientName(): string {
  const name = server.server.getClientVersion()?.name ?? ''
  if (/claude-code|claude code/i.test(name)) return 'Claude Code'
  if (/codex/i.test(name)) return 'Codex'
  if (/claude/i.test(name)) return 'Claude'
  return name || 'Agent'
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })

/** Run a tool body; turn Primer errors into readable tool errors. */
function tool<A>(fn: (args: A) => string) {
  return async (args: A) => {
    try {
      return text(fn(args))
    } catch (e) {
      if (e instanceof PrimerError) return { ...text(e.message), isError: true }
      throw e
    }
  }
}

const boxArg = z.string().describe('The board: its id, or its title (a unique part of it is enough).')

server.registerTool(
  'list_boards',
  {
    title: 'List boards',
    description: 'List every Primer board (project) on every canvas, with its id and linked folders.',
    annotations: { readOnlyHint: true },
  },
  tool(() => {
    const boxes = allBoxes(readState())
    if (!boxes.length) return 'No boards yet. Use create_board to make one.'
    return boxes
      .map(({ board, box }) => {
        return [
          `- **${box.data.title || 'Untitled'}** (id ${box.id}) on canvas "${board.name}"`,
          box.data.folders.length ? `  folders: ${box.data.folders.join(', ')}` : '',
        ]
          .filter(Boolean)
          .join('\n')
      })
      .join('\n')
  }),
)

server.registerTool(
  'get_board',
  {
    title: 'Get a board',
    description:
      "Read a board: its AGENTS.md (follow it), post-its (with ids, and who wrote them), text files, images and sketches (with paths), sources, past conversations and linked folders. Pass the board, or the folder you're working in to get the board linked to it. With neither, returns the board for this session.",
    inputSchema: {
      board: boxArg.optional(),
      folder: z.string().optional().describe('An absolute folder path, e.g. the current working directory.'),
    },
    annotations: { readOnlyHint: true },
  },
  tool(({ board: box, folder }: { board?: string; folder?: string }) => {
    const state = readState()
    if (box) return boxMarkdown(findBox(state, box))
    // No box named: the one this session was opened on (PRIMER_BOX), else the folder's.
    if (!folder && process.env.PRIMER_BOX) return boxMarkdown(findBox(state, process.env.PRIMER_BOX))
    const dir = folder || process.cwd()
    const ref = boxForFolder(state, dir)
    if (!ref) throw new PrimerError(`No board is linked to ${dir}. Use link_folder, or pass a board (list_boards shows them).`)
    return boxMarkdown(ref)
  }),
)

const noteText = z.string().min(1).max(600).describe('One short point: a decision, a fact, or a next step.')
const byArg = z.string().max(60).optional().describe('Who is writing, e.g. "Claude Code". Defaults to this client.')

server.registerTool(
  'add_note',
  {
    title: 'Add a post-it',
    description: 'Add a post-it to a board: a decision, something learned, or a next step. Signed with your name.',
    inputSchema: { board: boxArg, text: noteText, agent: byArg },
  },
  tool(({ board: box, text: note, agent }: { board: string; text: string; agent?: string }) => {
    const { result } = mutate((s) => addNote(s, box, note, agent || clientName()))
    return `Added a post-it to "${result.ref.box.data.title}" (id ${result.id}).`
  }),
)

server.registerTool(
  'update_note',
  {
    title: 'Update a post-it',
    description: 'Rewrite a post-it that changed (e.g. "Next: search page" → "Search page done; next: filters"). Ids come from get_board.',
    inputSchema: { id: z.string(), text: noteText, agent: byArg },
  },
  tool(({ id, text: note, agent }: { id: string; text: string; agent?: string }) => {
    mutate((s) => updateNote(s, id, note, agent || clientName()))
    return 'Updated the post-it.'
  }),
)

server.registerTool(
  'remove_note',
  {
    title: 'Remove a post-it',
    description: 'Remove a post-it that is done or no longer true. Ids come from get_board.',
    inputSchema: { id: z.string() },
    annotations: { destructiveHint: true },
  },
  tool(({ id }: { id: string }) => {
    mutate((s) => removeNote(s, id))
    return 'Removed the post-it.'
  }),
)

server.registerTool(
  'add_source',
  {
    title: 'Add a source',
    description: 'Add a source to a board: a web link, or a remote MCP server agents can use.',
    inputSchema: {
      board: boxArg,
      url: z.url({ protocol: /^https?$/ }),
      kind: z.enum(['link', 'mcp']).optional().describe('Default: link.'),
      name: z.string().max(60).optional().describe('Required for an MCP server.'),
      token: z.string().max(200).optional().describe('For an MCP server: a $NAME environment reference, never a raw secret.'),
    },
  },
  tool(({ board: box, url, kind, name, token }: { board: string; url: string; kind?: 'link' | 'mcp'; name?: string; token?: string }) => {
    if (kind === 'mcp' && !name) throw new PrimerError('An MCP source needs a name.')
    if (token && !token.startsWith('$')) throw new PrimerError('Store tokens as a $NAME reference to the environment, not the secret itself.')
    const source = kind === 'mcp' ? { kind, url, name: name!, ...(token ? { token } : {}) } : { kind: 'link' as const, url }
    const { result } = mutate((s) => addSource(s, box, source))
    return `Added the source to "${result.ref.box.data.title}".`
  }),
)

server.registerTool(
  'update_agents_md',
  {
    title: "Update a board's AGENTS.md",
    description:
      "Replace a board's AGENTS.md file (standing instructions every agent reads first). Read it with get_board first, keep its structure, and change only what the person agreed to.",
    inputSchema: { board: boxArg, content: z.string().max(40_000).describe('The full new AGENTS.md.') },
  },
  tool(({ board: box, content }: { board: string; content: string }) => {
    const { result } = mutate((s) => {
      const ref = findBox(s, box)
      const file = childrenOf(ref.board, ref.box.id).find((n) => n.type === 'file' && n.data.name === AGENTS_MD)
      return file ? (writeText(s, file.id, content, clientName()), ref) : putFile(s, box, { name: AGENTS_MD, kind: 'text', by: clientName() }, content).ref
    })
    return `Updated AGENTS.md in "${result.box.data.title}".`
  }),
)

server.registerTool(
  'read_file',
  {
    title: 'Read a file in a board',
    description:
      "Read a file from a board by its id (from get_board): a text file's contents, an image to look at, a sketch (SVG), or a past conversation. You can also open the path get_board gives with your own file tools.",
    inputSchema: { id: z.string() },
    annotations: { readOnlyHint: true },
  },
  async ({ id }: { id: string }) => {
    try {
      const state = readState()
      const drawing = state.boards.flatMap((b) => b.nodes).find((n) => n.id === id && n.type === 'drawing')
      if (drawing?.type === 'drawing') {
        const svg = (await import('node:fs')).readFileSync(drawingPath(drawing), 'utf8')
        return text(`A sketch the person drew (SVG):\n\n${svg}`)
      }
      const got = readBytes(state, id)
      if (!got) return { ...text('That file is missing on disk.'), isError: true }
      if (got.node.data.kind === 'image') {
        const ext = got.node.data.name.split('.').pop()?.toLowerCase() ?? 'png'
        const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/png'
        return { content: [{ type: 'image' as const, data: got.bytes.toString('base64'), mimeType }] }
      }
      return text(got.bytes.toString('utf8'))
    } catch (e) {
      if (e instanceof PrimerError) return { ...text(e.message), isError: true }
      throw e
    }
  },
)

server.registerTool(
  'write_file',
  {
    title: 'Write a text file in a board',
    description:
      'Create a text file in a board, or replace one with the same name: a spec, a plan, research notes. Prefer post-its for short points; use a file for anything longer than a few lines.',
    inputSchema: {
      board: boxArg,
      name: z.string().min(1).max(120).describe('File name, e.g. "Launch plan.md".'),
      content: z.string().max(500_000),
      agent: z.string().max(60).optional().describe('Who is writing. Defaults to this client.'),
    },
  },
  tool(({ board: box, name, content, agent }: { board: string; name: string; content: string; agent?: string }) => {
    const { result } = mutate((s) => putFile(s, box, { name, kind: 'text', by: agent || clientName() }, content, { replace: true }))
    return `${result.created ? 'Created' : 'Updated'} "${result.node.data.name}" in "${result.ref.box.data.title}" (id ${result.node.id}).`
  }),
)

server.registerTool(
  'link_folder',
  {
    title: 'Link a folder to a board',
    description: 'Link a folder (e.g. a repo) to a board, so agents working in that folder load the board automatically.',
    inputSchema: { board: boxArg, folder: z.string().describe('Absolute path, e.g. the current working directory.') },
  },
  tool(({ board: box, folder }: { board: string; folder: string }) => {
    const { result } = mutate((s) => linkFolder(s, box, folder))
    return `Linked ${result.path} to "${result.ref.box.data.title}".`
  }),
)

server.registerTool(
  'create_board',
  {
    title: 'Create a board',
    description: 'Create a new board (project), optionally on a named canvas and linked to a folder.',
    inputSchema: {
      title: z.string().min(1).max(120),
      canvas: z.string().optional().describe('Canvas name or id. Default: the first canvas.'),
      folder: z.string().optional().describe('Absolute folder path to link.'),
    },
  },
  tool(({ title, canvas, folder }: { title: string; canvas?: string; folder?: string }) => {
    const { result } = mutate((s) => createBox(s, { title, board: canvas, folder }))
    return `Created "${result.ref.box.data.title}" (id ${result.ref.box.id}) on canvas "${result.ref.board.name}"${folder ? `, linked to ${folder}` : ''}.`
  }),
)

server.registerTool(
  'search',
  {
    title: 'Search Primer',
    description: 'Search every board: titles, AGENTS.md, post-its and sources.',
    inputSchema: { query: z.string().min(1).max(200) },
    annotations: { readOnlyHint: true },
  },
  tool(({ query }: { query: string }) => {
    const hits = search(readState(), query)
    if (!hits.length) return `Nothing matches "${query}".`
    return hits.map((h) => `- ${h.box} (id ${h.boxId}, canvas "${h.board}") · ${h.where}: ${h.text.slice(0, 200)}`).join('\n')
  }),
)

await server.connect(new StdioServerTransport())
