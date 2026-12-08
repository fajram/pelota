import { mkdirSync, readFileSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { homedir } from "node:os";

// src/model.ts
/** The file every box has: standing instructions agents read first. */
const AGENTS_MD = "AGENTS.md";
/** The first board on a fresh install. Its box gets a blank AGENTS.md like every box. */
function seedState() {
	return {
		version: 1,
		boards: [{
			id: "board-1",
			name: "Canvas #1",
			nodes: [
				{
					id: "primer-app",
					type: "primer",
					position: {
						x: 0,
						y: 0
					},
					width: 760,
					height: 280,
					data: {
						title: "Primer",
						folders: []
					}
				},
				{
					id: "i1",
					type: "idea",
					parentId: "primer-app",
					position: {
						x: 240,
						y: 64
					},
					data: { text: "Context is scattered across tools and chats" }
				},
				{
					id: "i2",
					type: "idea",
					parentId: "primer-app",
					position: {
						x: 416,
						y: 64
					},
					data: { text: "Switch between Claude Code and Codex without starting over" }
				},
				{
					id: "s1",
					type: "source",
					parentId: "primer-app",
					position: {
						x: 24,
						y: 200
					},
					data: {
						kind: "link",
						url: "https://modelcontextprotocol.io/introduction"
					}
				}
			]
		}]
	};
}
const boxesOf = (b) => b.nodes.filter((n) => n.type === "primer");
function allBoxes(state) {
	return state.boards.flatMap((board) => boxesOf(board).map((box) => ({
		board,
		box
	})));
}
const childrenOf = (board, boxId) => board.nodes.filter((n) => n.parentId === boxId);
function boxSources(board, boxId) {
	return childrenOf(board, boxId).filter((n) => n.type === "source" && !!n.data.url).map((n) => ({
		...n.data,
		id: n.id
	}));
}
const INLINE_TEXT = 2e3;
const byLine = (d) => d.by ? `, by ${d.by}${d.at ? ` ${d.at.slice(0, 10)}` : ""}` : "";
/** A box as Markdown: what an agent reads to pick up the project. Items carry ids so agents can edit them. */
function boxToMarkdown({ board, box }, files) {
	const { title, folders } = box.data;
	const kids = childrenOf(board, box.id).sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
	const notes = kids.filter((n) => n.type === "idea" && !!n.data.text.trim());
	const all = kids.filter((n) => n.type === "file");
	const agentsMd = all.find((n) => n.data.name === "AGENTS.md" && n.data.kind === "text");
	const texts = all.filter((n) => n.data.kind === "text" && n !== agentsMd);
	const images = all.filter((n) => n.data.kind === "image");
	const talks = all.filter((n) => n.data.kind === "conversation").sort((a, b) => (b.data.at ?? "").localeCompare(a.data.at ?? ""));
	const sketches = kids.filter((n) => n.type === "drawing");
	const sources = boxSources(board, box.id);
	const out = [`# ${title || "Untitled"} (Primer board)`, `Canvas: ${board.name || "Untitled canvas"} · id: ${box.id}`];
	const body = (agentsMd ? files.text(agentsMd)?.trim() : "")?.replace(/^#\s*AGENTS\.md\s*\n+/i, "").trim();
	if (body) out.push(`## AGENTS.md (follow these instructions)\n\n${body.replace(/^#/gm, "###")}`);
	out.push(`## Post-its\n\n${notes.length ? notes.map((n) => `- ${n.data.text.trim().replace(/\n+/g, " ")} [id ${n.id}${byLine(n.data)}]`).join("\n") : "(none yet)"}`);
	if (texts.length) out.push(`## Files\n\n${texts.map((n) => {
		const body = files.text(n) ?? "";
		const head = `### ${n.data.name} [id ${n.id}${byLine(n.data)}]\nPath: ${files.path(n)}`;
		return body.length <= INLINE_TEXT ? `${head}\n\n${body.trim().replace(/^#/gm, "####") || "(empty)"}` : `${head}\n(${body.length} characters: read it with read_file or from the path)\n\n${body.slice(0, 400).trim()}…`;
	}).join("\n\n")}`);
	if (images.length) out.push(`## Images (open them to see them)\n\n${images.map((n) => `- ${n.data.name}: ${files.path(n)} [id ${n.id}]`).join("\n")}`);
	if (sketches.length) out.push(`## Sketches (drawn by the person, SVG)\n\n${sketches.map((n) => `- ${files.path(n)} [id ${n.id}]`).join("\n")}`);
	const mcps = sources.filter((s) => s.kind === "mcp");
	const links = sources.filter((s) => s.kind === "link");
	if (mcps.length) out.push(`## MCP servers for this project\n\nWhen Primer opens an agent on this board, these are connected. Use them for this project's work (for GitHub: its issues, PRs and code), and put what matters on post-its (e.g. the PR you opened).\n\n${mcps.map((s) => `- ${s.name}: ${s.url}${s.token ? ` (token from ${s.token})` : ""}`).join("\n")}`);
	if (links.length) out.push(`## Links\n\n${links.map((s) => `- ${s.url}`).join("\n")}`);
	if (talks.length) out.push(`## Past conversations (newest first; read one when you need its detail)\n\n${talks.slice(0, 8).map((n) => `- ${n.data.name}: ${files.path(n)}${n.data.preview ? `\n  Started with: ${n.data.preview.split("\n").find((l) => l.trim() && !l.startsWith("#"))?.slice(0, 140) ?? ""}` : ""}`).join("\n")}`);
	if (folders.length) out.push(`## Linked folders\n\n${folders.map((f) => `- ${f}`).join("\n")}`);
	return out.join("\n\n") + "\n";
}

// server/home.ts
/** Where Primer keeps everything: ~/.primer (PRIMER_HOME overrides). */
const primerHome = () => process.env.PRIMER_HOME || join(homedir(), ".primer");

// server/ops.ts
const PAD = 24;
const HEADER = 64;
var PrimerError = class extends Error {};
/** Find a box by id, or by title (exact, then partial; case-insensitive). */
function findBox(state, ref) {
	const boxes = allBoxes(state);
	const byId = boxes.find((b) => b.box.id === ref);
	if (byId) return byId;
	const q = ref.trim().toLowerCase();
	const exact = boxes.filter((b) => b.box.data.title.trim().toLowerCase() === q);
	if (exact.length === 1) return exact[0];
	const partial = exact.length ? exact : boxes.filter((b) => b.box.data.title.toLowerCase().includes(q));
	if (partial.length === 1) return partial[0];
	const list = (partial.length ? partial : boxes).map((b) => `"${b.box.data.title || "Untitled"}" (id ${b.box.id}, canvas "${b.board.name}")`).join(", ");
	throw new PrimerError(partial.length ? `More than one board matches "${ref}": ${list}. Use the id.` : `No board matches "${ref}". Boards: ${list || "none"}.`);
}
/** The box linked to a folder (or its nearest linked parent folder). */
function boxForFolder(state, dir) {
	const path = resolve(dir);
	let best = null;
	for (const ref of allBoxes(state)) for (const f of ref.box.data.folders) {
		const folder = resolve(f);
		if ((path === folder || path.startsWith(folder + sep)) && (!best || folder.length > best.len)) best = {
			ref,
			len: folder.length
		};
	}
	return best?.ref ?? null;
}
/** Post-its are squares, like FigJam's. Keep in step with NOTE_SIZE in src/store.ts. */
const NOTE = 160;
const estimateSize = (n) => {
	if (n.type === "source") return {
		w: 200,
		h: 58
	};
	if (n.type === "idea") return {
		w: 160,
		h: 160
	};
	if (n.type === "file" || n.type === "drawing") return {
		w: n.width ?? 200,
		h: n.height ?? 132
	};
	return {
		w: n.width ?? 420,
		h: n.height ?? 260
	};
};
/** First free slot in the box's grid; grows the box if it's full. */
function place(board, boxId, node) {
	const box = board.nodes.find((n) => n.id === boxId);
	const size = estimateSize(node);
	const cell = 176;
	const cols = Math.max(1, Math.floor(((box.width ?? 420) - PAD) / cell));
	const taken = childrenOf(board, boxId).map((c) => ({
		...c.position,
		...estimateSize(c)
	}));
	const free = (x, y) => !taken.some((t) => x < t.x + t.w + 12 && t.x < x + size.w + 12 && y < t.y + t.h + 12 && t.y < y + size.h + 12);
	let position = {
		x: PAD,
		y: HEADER
	};
	search: for (let row = 0; row < 200; row++) for (let col = 0; col < cols; col++) {
		const p = {
			x: PAD + col * cell,
			y: HEADER + row * 44
		};
		if (free(p.x, p.y)) {
			position = p;
			break search;
		}
	}
	box.width = Math.max(box.width ?? 420, position.x + size.w + PAD);
	box.height = Math.max(box.height ?? 260, position.y + size.h + PAD);
	return {
		...node,
		parentId: boxId,
		position
	};
}
/** Files from before post-its replaced the handoff log: turn recent entries into signed post-its. */
function migrateLogs(state) {
	let changed = false;
	for (const board of state.boards) for (const box of board.nodes) {
		const data = box.data;
		if (box.type !== "primer" || !data.log) continue;
		for (const h of data.log.slice(-4)) board.nodes.push(place(board, box.id, {
			id: h.id,
			type: "idea",
			position: {
				x: 0,
				y: 0
			},
			data: {
				text: h.text.slice(0, 280),
				by: h.by,
				at: h.at
			}
		}));
		delete data.log;
		changed = true;
	}
	return changed;
}

// server/files.ts
const PREVIEW = 400;
const MAX_FILE_BYTES = 2e7;
const filesDir = () => join(primerHome(), "files");
const dirOf = (id) => join(filesDir(), id.replace(/[^\w-]/g, ""));
const pathOf = (node) => join(dirOf(node.id), node.data.name);
/** A safe file name: no folders or control characters. */
function safeName(name, fallback = "Untitled.md") {
	return name.replace(/[/\\:\u0000-\u001f]/g, "-").replace(/^\.+/, "").trim().slice(0, 120) || fallback;
}
const previewOf = (text) => text.slice(0, PREVIEW);
function readText(node) {
	try {
		return readFileSync(pathOf(node), "utf8");
	} catch {
		return null;
	}
}
/** A sketch as an SVG file agents can open. Written on demand. */
function drawingPath(node) {
	const w = Math.max(1, Math.round(node.width ?? 100));
	const h = Math.max(1, Math.round(node.height ?? 100));
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n<rect width="100%" height="100%" fill="white"/>\n<g fill="none" stroke="#1d1d1f" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">\n${node.data.paths.map((d) => `  <path d="${d.replace(/[^\d\s.,MLQCZmlqcz-]/g, "")}"/>`).join("\n")}\n</g>\n</svg>\n`;
	mkdirSync(dirOf(node.id), { recursive: true });
	const file = join(dirOf(node.id), "sketch.svg");
	writeFileSync(file, svg);
	return file;
}
const fileAccess = {
	text: readText,
	path: (n) => n.type === "drawing" ? drawingPath(n) : pathOf(n)
};
/** A box as Markdown, with its files' contents and paths. */
const boxMarkdown = (ref) => boxToMarkdown(ref, fileAccess);
const SIZE = {
	text: {
		w: 200,
		h: 132
	},
	conversation: {
		w: 200,
		h: 132
	}
};
/**
* Add a file to a box, or update the one with the same name (or, for conversations, the same
* session). Writes the bytes. Returns the node.
*/
function putFile(state, boxRef, file, bytes, opts = {}) {
	const ref = findBox(state, boxRef);
	const size = Buffer.byteLength(bytes);
	if (size > 2e7) throw new PrimerError("That file is too big (20 MB at most).");
	const name = safeName(file.name, file.kind === "image" ? "Image.png" : "Untitled.md");
	const at = (/* @__PURE__ */ new Date()).toISOString();
	const existing = childrenOf(ref.board, ref.box.id).find((n) => n.type === "file" && (file.session ? n.data.session === file.session : opts.replace === true && n.data.name === name && n.data.kind === file.kind));
	const data = {
		name: existing?.data.name ?? name,
		kind: file.kind,
		...file.kind === "image" ? {} : { preview: previewOf(bytes.toString()) },
		size,
		at,
		...file.by ? { by: file.by } : {},
		...file.session ? { session: file.session } : {}
	};
	let node;
	if (existing) {
		existing.data = data;
		node = existing;
	} else {
		const dims = opts.size ?? SIZE[file.kind];
		const fresh = {
			id: randomUUID(),
			type: "file",
			position: {
				x: 0,
				y: 0
			},
			width: dims.w,
			height: dims.h,
			data
		};
		node = place(ref.board, ref.box.id, fresh);
		ref.board.nodes.push(node);
	}
	mkdirSync(dirOf(node.id), { recursive: true });
	writeFileSync(pathOf(node), bytes);
	return {
		ref,
		node,
		created: !existing
	};
}
/**
* Bring old data up to date and make sure every box has an AGENTS.md file. Returns true if
* anything changed. Runs on every write.
*/
function prepare(state) {
	let changed = false;
	for (const ref of allBoxes(state)) {
		const data = ref.box.data;
		const legacy = typeof data.agentsMd === "string" ? data.agentsMd : null;
		if ("agentsMd" in data) {
			delete data.agentsMd;
			changed = true;
		}
		if (!childrenOf(ref.board, ref.box.id).some((n) => n.type === "file" && n.data.name === "AGENTS.md")) {
			const keep = legacy && !/^# AGENTS\.md\s+What every agent should know[\s\S]*## Goal\s+## Decisions so far\s+## How to help\s+- Be concise and concrete\.\s*$/.test(legacy) ? legacy : "";
			const { node } = putFile(state, ref.box.id, {
				name: AGENTS_MD,
				kind: "text"
			}, keep);
			const spot = {
				x: 24,
				y: 64,
				w: node.width ?? 200,
				h: node.height ?? 132
			};
			if (childrenOf(ref.board, ref.box.id).every((n) => n === node || n.position.x >= spot.x + spot.w || n.position.y >= spot.y + spot.h || n.position.x + (n.width ?? 160) <= spot.x || n.position.y + (n.height ?? 160) <= spot.y)) node.position = {
				x: spot.x,
				y: spot.y
			};
			changed = true;
		}
	}
	return changed;
}

// server/db.ts
const dataFile = () => join(primerHome(), "primer.json");
const LOCK_STALE_MS = 1e4;
const LOCK_WAIT_MS = 5e3;
function sleep(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
function withLock(fn) {
	mkdirSync(primerHome(), { recursive: true });
	const lock = `${dataFile()}.lock`;
	const start = Date.now();
	for (;;) try {
		mkdirSync(lock);
		break;
	} catch {
		try {
			if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmdirSync(lock);
		} catch {}
		if (Date.now() - start > LOCK_WAIT_MS) throw new Error("Primer data is busy; try again.");
		sleep(15);
	}
	try {
		return fn();
	} finally {
		rmdirSync(lock);
	}
}
/** Current state (creates the file with an example board on first run). */
function readState() {
	try {
		const state = JSON.parse(readFileSync(dataFile(), "utf8"));
		if (!needsUpgrade(state)) return state;
		mutate(() => void 0);
		return JSON.parse(readFileSync(dataFile(), "utf8"));
	} catch (e) {
		if (e.code !== "ENOENT") throw e;
		return withLock(() => {
			try {
				return JSON.parse(readFileSync(dataFile(), "utf8"));
			} catch {
				const seed = seedState();
				prepare(seed);
				write(seed);
				return seed;
			}
		});
	}
}
/** The first canvas's old default names, never changed by the person: now "Canvas #1". */
const isOldDefault = (b) => b.id === "board-1" && (b.name === "My board" || b.name === "Board #1");
/** Old data (handoff logs, AGENTS.md as a field) or a box missing its AGENTS.md file. */
function needsUpgrade(state) {
	return state.boards.some(isOldDefault) || allBoxes(state).some(({ board, box }) => "log" in box.data || "agentsMd" in box.data || !childrenOf(board, box.id).some((n) => n.type === "file" && n.data.name === "AGENTS.md"));
}
function write(state) {
	const tmp = `${dataFile()}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(state, null, 1));
	renameSync(tmp, dataFile());
}
/** Change the state atomically. `fn` mutates the state it's given and may return a result. */
function mutate(fn) {
	return withLock(() => {
		let state;
		try {
			state = JSON.parse(readFileSync(dataFile(), "utf8"));
		} catch {
			state = seedState();
		}
		migrateLogs(state);
		prepare(state);
		for (const b of state.boards) if (isOldDefault(b)) b.name = "Canvas #1";
		const result = fn(state);
		prepare(state);
		state.version += 1;
		write(state);
		return {
			result,
			version: state.version
		};
	});
}

// server/hook.ts
function main() {
	let cwd = process.cwd();
	try {
		const input = JSON.parse(readFileSync(0, "utf8") || "{}");
		if (input.cwd) cwd = input.cwd;
	} catch {}
	const state = readState();
	let ref = boxForFolder(state, cwd);
	if (process.env.PRIMER_BOX) try {
		ref = findBox(state, process.env.PRIMER_BOX);
	} catch {}
	let context;
	if (ref) context = [
		`This session is for the Primer board "${ref.box.data.title}" (id ${ref.box.id}). Its context is below; follow its AGENTS.md.`,
		`Keep this board current as you work, so the next agent (any tool) can continue: add a post-it (primer add_note, board "${ref.box.id}") for each decision or next step, update ones that changed, and remove ones that are done. Do it before you finish.`,
		"",
		boxMarkdown(ref)
	].join("\n");
	else {
		const n = allBoxes(state).length;
		if (!n) return;
		context = `Primer is connected (${n} ${n === 1 ? "board" : "boards"}), but no board is linked to ${cwd}. If the person's work here belongs to a project, suggest /primer:link to link it so its context loads automatically.`;
	}
	process.stdout.write(JSON.stringify({ hookSpecificOutput: {
		hookEventName: "SessionStart",
		additionalContext: context
	} }));
}
try {
	main();
} catch (e) {
	process.stderr.write(`Primer: ${e instanceof Error ? e.message : String(e)}\n`);
}

export {  };