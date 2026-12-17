// Pelota's MCP server (stdio). Lets Claude Code and Codex read and
// write the same boxes the person sees on the canvas, so no agent starts from scratch.
//
//   node server/mcp.ts            (dev)
//   node plugin/server/pelota-mcp.mjs  (bundled into the Claude Code plugin)
import { readFileSync, statSync } from 'node:fs'
import type { ContentBlock } from '@modelcontextprotocol/sdk/types.js'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { type PrimerState, allBoxes, childrenOf, daysUnchanged, isTokenRef, STALE_DAYS, TIDY_OVER } from '../src/model.ts'
import { boardRead, boardDenied } from './editorAccess.ts'
import { mutate, readState, setFolder } from './db.ts'
import { fileAccess, boxMarkdown, pathOf, putFile, readBytes, writeText } from './files.ts'
import { basename } from 'node:path'
import { existingTitle, IMAGE_MIME, extOf, safeName } from './folders.ts'
import { arrange, estimateSize, stackBoard } from './place.ts'
import { archiveCards, PINNED } from './archive.ts'
import { selectionGuide, selectionIntent, selectionOn } from './selection.ts'
import { codeReferenceGuide } from '../src/codeRefs.ts'
import { sinceLastSession } from './since.ts'
import { workingHere } from './session.ts'
import {
  addHeading,
  addNote,
  addSource,
  moveNote,
  boxForFolder,
  createBox,
  findBox,
  PrimerError,
  removeNote,
  findNote,
  renameBox,
  search,
  updateNote,
} from './ops.ts'

const server = new McpServer(
  { name: 'pelota', version: '0.1.30' },
  {
    instructions: [
      selectionGuide,
      codeReferenceGuide,
      'Pelota stores the person\'s projects as "boards" on a canvas, like desktops. A board is a project folder: its AGENTS.md holds standing instructions, and its pelota/ subfolder holds the post-its, text files, images, sketches, sources and saved past conversations, each a plain file. Claude Code and Codex share these boards, so either can pick up where the other stopped.',
      "When you start work on a project, call get_board (with the board, or the folder you're working in) and follow its AGENTS.md. The post-its are the project's current state.",
      'Keep the board current, so the next agent (possibly a different tool) can continue: read existing post-its before adding anything. Skip unchanged points. Use update_note on the original id for a revised decision. Add only new facts, decisions and agreed next steps. One short point per post-it (under ~200 characters).',
      'A post-it is one point, not a log. When the step on a post-it is finished, move it to the board’s Done or Completed section with move_note if present, otherwise archive it (archive_note: it leaves the board and is kept in pelota/archive/, where search finds it) and add a follow-up only if agreed. Never rewrite it into a status report of what was done.',
      'Do this before you finish a meaningful piece of work. Leave the board as it is after a question or a trivial change (a typo, a rename). Write down a next step only when the person asked for it or agreed to it: keep your own suggestions in your reply, and never record that nothing is planned. Change post-its others wrote only when they are clearly out of date.',
      `Keep boards small enough to read at a glance. When get_board says a board needs tidying (more than ${TIDY_OVER} post-its, or ones unchanged for ${STALE_DAYS} days), call tidy_board and clean it up as part of your update. Don't rearrange the cards unless the person asks: they may have placed them on purpose.`,
      'Look at the board\'s images and sketches when they matter to the task (read_file, or open the path). Past conversations are saved as files: read one only when you need its detail.',
      'Some boards have headings (sections like Todo, In progress, Done); get_board lists post-its under them. Keep post-its under the right one: pass add_note the heading a new post-it belongs under, and move_note one when its work starts or finishes. Add headings (add_heading) only when the person asks for sections.',
      'To show a structure (architecture, a flow, states), write a Mermaid diagram into a board file (write_file, a .mmd file or a ```mermaid block in Markdown): its card draws it.',
    ].join('\n'),
  },
)

/** The client's name, used to sign the post-its it writes. */
function clientName(): string {
  const name = server.server.getClientVersion()?.name ?? ''
  if (/claude-code|claude code/i.test(name)) return 'Claude Code'
  if (/opencode/i.test(name)) return 'OpenCode'
  if (/codex/i.test(name)) return 'Codex'
  if (/claude/i.test(name)) return 'Claude'
  return name || 'Agent'
}

const text = (t: string) => ({ content: [{ type: 'text' as const, text: t }] })

/** Run a tool body; turn Pelota errors into readable tool errors. */
function tool<A>(fn: (args: A) => string) {
  return async (args: A) => {
    try {
      return text(fn(args))
    } catch (e) {
      boardDenied(clientName(), e)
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
    description: 'List every Pelota board (project) on every canvas, with its id and folder.',
    annotations: { readOnlyHint: true },
  },
  tool(() => {
    const boxes = allBoxes(readState())
    if (!boxes.length) return 'No boards yet. Use create_board to make one.'
    return boxes
      .map(({ board, box }) => {
        return [
          `- **${box.data.title || 'Untitled'}** (id ${box.id}) on canvas "${board.name}"`,
          `  folder: ${box.data.folder}${box.data.missing ? ' (missing)' : ''}`,
        ]
          .filter(Boolean)
          .join('\n')
      })
      .join('\n')
  }),
)

const boardArgs = {
  board: boxArg.optional(),
  folder: z.string().optional().describe('An absolute folder path, e.g. the current working directory.'),
}

function requestedBoard(state: PrimerState, { board, folder }: { board?: string; folder?: string }) {
  const dir = folder || process.cwd()
  const ref = board ? findBox(state, board) : !folder && process.env.PELOTA_BOX ? findBox(state, process.env.PELOTA_BOX) : boxForFolder(state, dir)
  if (!ref) throw new PrimerError(`No board has ${dir} as its folder. Use link_folder or create_board, or pass a board (list_boards shows them).`)
  return ref
}

server.registerTool(
  'get_selection',
  {
    title: 'Read selected cards',
    description: 'Read the current canvas selection for short corrections, edits, questions or “build this”. Returns only selected cards on this board, including text, images, sketches, board-relative positions and file ids for read_file. Defaults to the session board. Call again when the person changes the selection.',
    inputSchema: boardArgs,
    annotations: { readOnlyHint: true },
  },
  async (args: { board?: string; folder?: string }) => {
    try {
      const state = readState()
      const ref = requestedBoard(state, args)
      boardRead(clientName(), ref)
      const { board, box } = ref
      const ids = selectionOn(box.id, 1)
      if (!ids) return text(`No cards selected on "${box.data.title}". Select one or more cards on this board.`)
      const cards = childrenOf(board, box.id).filter((n) => ids.has(n.id))
        .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)
      if (cards.length !== ids.size) return text('The selection changed or is still saving. Check get_selection again before acting.')
      const content: ContentBlock[] = [{ type: 'text', text: `${cards.length} selected on "${box.data.title}". Positions in pixels from the board’s top left. ${selectionIntent}` }]
      const files = fileAccess(state)
      let imageBudget = 3_000_000
      let textBudget = 16_000
      for (const n of cards) {
        const { w, h } = estimateSize(n)
        const label = `[id ${n.id}, x ${n.position.x}, y ${n.position.y}, ${w}×${h}]`
        const add = (body: string) => {
          const last = content.at(-1)
          const line = `${label} ${body}`
          if (last?.type === 'text') last.text += `\n\n${line}`
          else content.push({ type: 'text', text: line })
        }
        if (n.type === 'idea') add(`Post-it${n.data.pinned ? ' (pinned)' : ''}: ${n.data.text}`)
        if (n.type === 'heading') add(`Heading: ${n.data.text}`)
        if (n.type === 'source') add(n.data.kind === 'link' ? n.data.url : `MCP server: ${n.data.name} ${n.data.url}`)
        if (n.type !== 'file' && n.type !== 'drawing') continue
        const path = files.path(n)
        const name = n.type === 'drawing' ? 'Sketch (SVG)' : `${n.data.name} (${n.data.kind})`
        const head = `${name}\n${path}`
        const mime = IMAGE_MIME[extOf(path)]
        const image = n.type === 'file' && n.data.kind === 'image' && ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime ?? '')
        const inline = n.type === 'drawing' || n.data.kind === 'text' || mime === 'image/svg+xml'
        // Keep large selections bounded. Conversations and binary attachments stay references.
        if (image || inline) {
          try {
            if (statSync(path).size <= (image ? imageBudget : textBudget)) {
              const bytes = readFileSync(path)
              if (image) {
                imageBudget -= bytes.length
                add(head)
                content.push({ type: 'image', mimeType: mime!, data: bytes.toString('base64') })
              } else {
                textBudget -= bytes.length
                add(`${head}\n${bytes.toString('utf8')}`)
              }
              continue
            }
          } catch {
            add(`${head} (unavailable on disk)`)
            continue
          }
        }
        add(`${head}\nUse read_file or open the path for the contents.`)
      }
      return { content }
    } catch (e) {
      boardDenied(clientName(), e)
      if (e instanceof PrimerError) return { ...text(e.message), isError: true }
      throw e
    }
  },
)

// OpenCode opens one stdio connection per launch. Re-reading the board in the
// same connection shouldn't move the baseline for the next handoff.
const openCodeBoards = new Set<string>()

server.registerTool(
  'get_board',
  {
    title: 'Get a board',
    description:
      "Read a board: its AGENTS.md (follow it), post-its (with ids, and who wrote them), text files, images and sketches (with paths), sources, past conversations and its folder. Pass the board, or the folder you're working in to get its board. With neither, returns the board for this session.",
    inputSchema: boardArgs,
    annotations: { readOnlyHint: true },
  },
  tool((args: { board?: string; folder?: string }) => {
    const state = readState()
    const ref = requestedBoard(state, args)
    // Who's working in its folder now, and what they changed (from the session hooks)
    const others = workingHere(ref.box.data.folder)
    const board = boxMarkdown(state, ref)
    let since = ''
    if (clientName() === 'OpenCode' && !openCodeBoards.has(ref.box.id)) {
      openCodeBoards.add(ref.box.id)
      try {
        since = sinceLastSession(ref, 'OpenCode')
      } catch {
        // A damaged local snapshot must not prevent reading a board.
      }
    }
    boardRead(clientName(), ref)
    return [since, board, others].filter(Boolean).join('\n\n')
  }),
)

const noteText = z.string().min(1).max(600).describe('One short point: a decision, a fact, or a next step.')
const byArg = z.string().max(60).optional().describe('Who is writing, e.g. "Claude Code". Defaults to this client.')

server.registerTool(
  'add_note',
  {
    title: 'Add a post-it',
    description:
      'Check for an existing point first. Use update_note if it changed. Add a post-it only for a new decision, fact or agreed next step. Identical text reuses the existing id. Signed with your name. On a board with headings, pass the heading it belongs under; otherwise use near for a decision about a selected image or sketch.',
    inputSchema: {
      board: boxArg,
      text: noteText,
      heading: z.string().optional().describe('Heading text or id from get_board. Takes priority over near.'),
      near: z.string().optional().describe('Id of a selected image or sketch from get_selection. Places a related note beside it when space permits.'),
      agent: byArg,
    },
  },
  tool(({ board: box, text: note, heading, near, agent }: { board: string; text: string; heading?: string; near?: string; agent?: string }) => {
    const { result } = mutate((s) => addNote(s, box, note, agent || clientName(), heading, near))
    boardRead(clientName(), result.ref)
    if (result.existed) return `This post-it already exists on "${result.ref.box.data.title}" (id ${result.id}).`
    return `Added a post-it to "${result.ref.box.data.title}"${result.heading ? `, under "${result.heading}"` : ''} (id ${result.id}).`
  }),
)

server.registerTool(
  'add_heading',
  {
    title: 'Add a heading',
    description:
      'Add a heading to a board: a section, like "Todo", "In progress" or "Done", that holds the post-its below it. The first goes below the cards, each next one to its right, so they make lanes. Only when the person asks for sections. A heading with the same text is reused.',
    inputSchema: { board: boxArg, text: z.string().min(1).describe('The heading, e.g. "Todo".') },
  },
  tool(({ board: box, text }: { board: string; text: string }) => {
    const { result } = mutate((s) => addHeading(s, box, text))
    return result.existed
      ? `"${result.ref.box.data.title}" already has that heading (id ${result.id}).`
      : `Added the heading to "${result.ref.box.data.title}" (id ${result.id}). Move post-its under it with move_note.`
  }),
)

server.registerTool(
  'move_note',
  {
    title: 'Move a post-it under a heading',
    description:
      'Move a post-it under one of its board\'s headings (by its text or id), at the bottom of that section. Use it to mark work started or finished, e.g. from "In progress" to "Done". Ids come from get_board.',
    inputSchema: { id: z.string(), heading: z.string().min(1).describe('The heading\'s text (e.g. "Done") or id.') },
  },
  tool(({ id, heading }: { id: string; heading: string }) => {
    const { result } = mutate((s) => moveNote(s, id, heading))
    return `Moved the post-it under "${result.heading}".`
  }),
)

server.registerTool(
  'update_note',
  {
    title: 'Update a post-it',
    description: 'Revise an existing point in place (e.g. "Use npm" → "Use pnpm"). Leave unchanged points alone. Ids come from get_board.',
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
    description: 'Remove a post-it that is wrong or no longer true. For finished work use archive_note, which keeps it. Ids come from get_board.',
    inputSchema: { id: z.string() },
    annotations: { destructiveHint: true },
  },
  tool(({ id }: { id: string }) => {
    mutate((s) => {
      if (findNote(s, id).node.data.pinned) throw new PrimerError(PINNED)
      removeNote(s, id)
    })
    return 'Removed the post-it.'
  }),
)

server.registerTool(
  'archive_note',
  {
    title: 'Archive a post-it',
    description:
      "Archive a post-it when its work is finished or it no longer needs to be in view: it leaves the board and is kept as a file in the board's pelota/archive/ folder, where search still finds it and the person can bring it back. If the board has a section for finished work (a heading like Done or Completed), move it there with move_note instead: the person wants those in view. Split out anything unfinished into its own post-it first. Ids come from get_board.",
    inputSchema: { id: z.string() },
  },
  tool(({ id }: { id: string }) => {
    const [went] = archiveCards([id], 'agent')
    return went ? `Archived: kept as pelota/archive/${went.file}.` : 'Removed the empty post-it.'
  }),
)

server.registerTool(
  'tidy_board',
  {
    title: 'Tidy a board',
    description: `List a board's post-its with how long each has been unchanged, and how to clean them up: merge duplicates, archive what's finished (archive_note), remove what's no longer true, keep it to about ${TIDY_OVER}. This tool changes nothing itself.`,
    inputSchema: { board: boxArg },
    annotations: { readOnlyHint: true },
  },
  tool(({ board }: { board: string }) => {
    const ref = findBox(readState(), board)
    const notes = childrenOf(ref.board, ref.box.id).flatMap((n) => (n.type === 'idea' && n.data.text.trim() ? [{ id: n.id, d: n.data }] : []))
    if (!notes.length) return `"${ref.box.data.title}" has no post-its: nothing to tidy.`
    const now = Date.now()
    const list = notes
      .map(({ id, d }) => {
        const days = daysUnchanged(d, now)
        const age = days === 0 ? 'today' : days === 1 ? '1 day' : `${days} days`
        return `- ${d.text.trim().replace(/\n+/g, ' ')} [id ${id}, by ${d.by ?? 'the person'}${d.pinned ? ", pinned" : ""}, unchanged ${age}]`
      })
      .join('\n')
    return [
      `# Post-its on "${ref.box.data.title}" (${notes.length})`,
      list,
      '## How to tidy',
      [
        `- Read the project first if you need to: a post-it is only stale if it's no longer true. Old but still true stays.`,
        `- Merge post-its that say the same thing only when they cover the same task. Keep the original id and archive redundant agent notes. Leave pins, human corrections and distinct sections intact.`,
        `- Archive post-its that are finished with archive_note: they leave the board and are kept in pelota/archive/. On a board with a section for finished work (a heading like Done), move them there instead. Remove (remove_note) only ones decided differently or no longer true.`,
        `- Rewrite vague ones into one short, concrete point.`,
        `- Leave the person's own post-its (by the person) unless they're clearly done; when unsure, ask.`,
        `- Aim for about ${TIDY_OVER} post-its or fewer. Removed post-its go to the Trash, so the person can get them back.`,
        `- Afterwards, say in one line what you merged and removed.`,
      ].join('\n'),
    ].join('\n\n')
  }),
)

server.registerTool(
  'arrange_board',
  {
    title: 'Arrange a board',
    description: "Tidy up a board's layout, like Figma's Tidy up: lay its cards out in tidy columns (masonry, the same as Tidy on the canvas), like with like: AGENTS.md at the top left, then the post-its, documents, images and sketches, links, and saved conversations last, each kind in its own reading order. Headings and the post-its under them stay as they are (they only move down together if the cards above need the room). When the person has two or more cards selected on the board in Pelota, only those are tidied, where they are. Only when the person asks (e.g. /pelota:tidy): they may have placed cards on purpose. It changes positions only.",
    inputSchema: { board: boxArg },
    annotations: { idempotentHint: true },
  },
  tool(({ board }: { board: string }) => {
    const { result } = mutate((s) => {
      const ref = findBox(s, board)
      const only = selectionOn(ref.box.id)
      return { title: ref.box.data.title, only: only?.size, moved: arrange(ref.board, ref.box.id, only) }
    })
    if (result.only) return `Tidied the ${result.only} cards selected on "${result.title}" (the rest stay as they are; ${result.moved} moved).`
    return result.moved ? `Arranged "${result.title}" in columns (${result.moved} ${result.moved === 1 ? 'card' : 'cards'} moved).` : `"${result.title}" was already tidy.`
  }),
)

server.registerTool(
  'stack_board',
  {
    title: 'Stack a board',
    description: "Stack a board's cards, one stack per kind: the post-its in one messy pile (like real ones), and conversations, files, images and sketches, and links each in a neat stack, with AGENTS.md on its own. When the person has two or more cards selected on the board in Pelota, only those are stacked, where they are. Only when the person asks (e.g. /pelota:stack). It changes positions only; arrange_board spreads them out again.",
    inputSchema: { board: boxArg },
    annotations: { idempotentHint: true },
  },
  tool(({ board }: { board: string }) => {
    const { result } = mutate((s) => {
      const ref = findBox(s, board)
      const only = selectionOn(ref.box.id)
      return { title: ref.box.data.title, only: only?.size, stacks: stackBoard(ref.board, ref.box.id, only) }
    })
    if (!result.stacks.length) return `"${result.title}" has no cards to stack.`
    const made = result.stacks.map((p) => `${p.kind} (${p.count})`).join(', ')
    return result.only ? `Stacked the ${result.only} cards selected on "${result.title}": ${made}. The rest stay as they are.` : `Stacked "${result.title}": ${made}.`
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
    if (token && !isTokenRef(token)) throw new PrimerError('Store tokens as a $NAME reference to the environment, not the secret itself.')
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
      const file = childrenOf(ref.board, ref.box.id).find((n) => n.type === 'file' && n.data.guide)!
      writeText(s, file.id, content, clientName())
      return ref
    })
    return `Updated the instructions of "${result.box.data.title}" (${result.box.data.folder}).`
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
        const svg = readFileSync(pathOf(state, drawing.id), 'utf8')
        return text(`A sketch the person drew (SVG):\n\n${svg}`)
      }
      const got = readBytes(state, id)
      if (!got) return { ...text('That file is missing on disk.'), isError: true }
      if (got.node.data.kind === 'image') {
        const mimeType = IMAGE_MIME[extOf(got.node.data.name)] ?? 'image/png'
        return { content: [{ type: 'image' as const, data: got.bytes.toString('base64'), mimeType }] }
      }
      if (got.node.data.kind === 'other') return text(`${got.node.data.name} isn't text. Open it with your own tools: ${pathOf(state, id)}`)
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
  'rename_board',
  {
    title: 'Rename a board',
    description:
      'Rename a board, only when the person asks to, or to name an "Untitled" board once its project is clear. Other titles are the person\'s: leave them. A board in ~/Pelota has its folder renamed to match, once no agent is working in it.',
    inputSchema: { board: boxArg, title: z.string().min(1).max(120).describe('The new name.') },
  },
  tool(({ board: box, title }: { board: string; title: string }) => {
    const { result } = mutate((s) => renameBox(s, box, title))
    const now = findBox(readState(), result.id).box
    const name = safeName(now.data.title, 'Untitled').slice(0, 80)
    const base = basename(now.data.folder)
    const follows = base === name || (base.startsWith(name + ' ') && /^\d+$/.test(base.slice(name.length + 1)))
    const folderNote = now.data.workspace && !follows ? ` Its folder (${now.data.folder}) keeps its name while an agent works in it, and follows the new one once none does.` : ''
    return `Renamed "${result.was}" to "${now.data.title}".${folderNote}`
  }),
)

server.registerTool(
  'link_folder',
  {
    title: "Set a board's folder",
    description:
      "Make a folder (e.g. a repo) the board's folder, and agents working in that folder load the board automatically. If the folder already has a board (a pelota/ subfolder), the board shows that one's cards; otherwise its pelota/ subfolder (post-its, files, sketches) moves there.",
    inputSchema: { board: boxArg, folder: z.string().describe('Absolute path, e.g. the current working directory.') },
  },
  tool(({ board: box, folder }: { board: string; folder: string }) => {
    const id = findBox(readState(), box).box.id
    const how = setFolder(id, folder)
    const result = findBox(readState(), id)
    return how === 'shown'
      ? `"${result.box.data.title}" now shows the board already in ${result.box.data.folder} (its old folder keeps its files). Call get_board to read it.`
      : `"${result.box.data.title}" now lives in ${result.box.data.folder}.`
  }),
)

server.registerTool(
  'create_board',
  {
    title: 'Create a board',
    description: "Create a new board (project) for a folder, optionally on a named canvas. Without a folder it gets one of its own, ~/Pelota/<title>.",
    inputSchema: {
      title: z.string().min(1).max(120),
      canvas: z.string().optional().describe('Canvas name or id. Default: the first canvas.'),
      folder: z.string().optional().describe("Absolute path of the project's folder."),
    },
  },
  tool(({ title, canvas, folder }: { title: string; canvas?: string; folder?: string }) => {
    const { result } = mutate((s) => createBox(s, { title: (folder && existingTitle(folder)) || title, board: canvas, folder }))
    const made = findBox(readState(), result.ref.box.id).box
    return `Created "${made.data.title}" (id ${made.id}) on canvas "${result.ref.board.name}", in ${made.data.folder}.`
  }),
)

server.registerTool(
  'search',
  {
    title: 'Search Pelota',
    description:
      "Search every board: titles, post-its, sources, and the full text of files and saved conversations from every agent. Every word must appear. A match in a file gives its path and line (and who was speaking, in a conversation): read around it to find the reasoning behind a decision.",
    inputSchema: { query: z.string().min(1).max(200) },
    annotations: { readOnlyHint: true },
  },
  tool(({ query }: { query: string }) => {
    const hits = search(readState(), query)
    if (!hits.length) return `Nothing matches "${query}".`
    return hits.map((h) => `- ${h.box} (id ${h.boxId}, canvas "${h.board}") · ${h.where}: ${h.text.length > 300 ? h.text.slice(0, 300) + '…' : h.text}`).join('\n')
  }),
)

await server.connect(new StdioServerTransport())
