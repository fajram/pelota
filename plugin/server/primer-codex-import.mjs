import { mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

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

// server/conversations.ts
const MAX_CHARS = 4e5;
const real = (p) => {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
};
const jsonLines = (file) => readFileSync(file, "utf8").split("\n").flatMap((l) => {
	try {
		return l.trim() ? [JSON.parse(l)] : [];
	} catch {
		return [];
	}
});
/** Codex session file → turns (defensive: Codex's format may change). Also returns its cwd. */
function codexTurns(file) {
	let cwd;
	const turns = [];
	for (const line of jsonLines(file)) {
		const p = line.payload ?? line;
		if (typeof p.cwd === "string") cwd ??= p.cwd;
		if (p.type === "message" && (p.role === "user" || p.role === "assistant")) {
			const text = (Array.isArray(p.content) ? p.content : []).filter((c) => typeof c.text === "string").map((c) => c.text).join("\n").trim();
			if (!text || /^<(user_instructions|environment_context|INSTRUCTIONS)/i.test(text) || text.startsWith("# AGENTS.md instructions")) continue;
			turns.push({
				who: p.role === "user" ? "You" : "Codex",
				text
			});
		} else if (p.type === "function_call" && typeof p.name === "string") {
			let detail = "";
			try {
				const args = JSON.parse(String(p.arguments ?? "{}"));
				detail = Array.isArray(args.command) ? args.command.join(" ") : args.command ?? "";
			} catch {}
			turns.push({
				who: "tool",
				text: `${p.name}${detail ? `: ${detail.slice(0, 160)}` : ""}`
			});
		}
	}
	return {
		cwd,
		turns
	};
}
/** Turns → a Markdown file. Consecutive tool lines fold into one. */
function toMarkdown(agent, started, turns) {
	const out = [`# ${agent} · ${started.toLocaleString([], {
		dateStyle: "medium",
		timeStyle: "short"
	})}`, ""];
	let tools = [];
	const flushTools = () => {
		if (tools.length) out.push(`> ${agent} used ${tools.length === 1 ? "a tool" : `${tools.length} tools`}: ${tools.join(" · ")}`, "");
		tools = [];
	};
	for (const t of turns) {
		if (t.who === "tool") {
			tools.push(t.text);
			continue;
		}
		flushTools();
		out.push(`**${t.who}:** ${t.text}`, "");
	}
	flushTools();
	const md = out.join("\n");
	return md.length > MAX_CHARS ? `${md.slice(0, MAX_CHARS)}\n\n… (cut: the conversation was very long)\n` : md;
}
const fileName = (agent, at) => {
	const pad = (n) => String(n).padStart(2, "0");
	return `${agent} ${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())} ${pad(at.getHours())}.${pad(at.getMinutes())}.md`;
};
/** Save (or update, for a resumed session) a conversation file in a box. */
function saveConversation(boxId, agent, session, started, turns) {
	if (!turns.some((t) => t.who === "You")) return null;
	const md = toMarkdown(agent, started, turns);
	return mutate((s) => putFile(s, boxId, {
		name: fileName(agent, started),
		kind: "conversation",
		by: agent,
		session
	}, md)).result;
}
/** Save the Codex sessions written since `since` (ms) in `folder` (where Primer opened Codex). */
function importCodex(boxId, since, folder = process.cwd()) {
	const root = join(homedir(), ".codex", "sessions");
	const found = [];
	const walk = (dir, depth) => {
		let entries = [];
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const e of entries) {
			const p = join(dir, e);
			if (depth < 3) walk(p, depth + 1);
			else if (e.endsWith(".jsonl")) try {
				if (statSync(p).mtimeMs >= since) found.push(p);
			} catch {}
		}
	};
	walk(root, 0);
	const state = readState();
	const ref = findBox(state, boxId);
	let saved = 0;
	for (const file of found) {
		const { cwd, turns } = codexTurns(file);
		if (cwd && folder && real(cwd) !== real(folder)) continue;
		const started = new Date(Math.max(since, statSync(file).birthtimeMs || since));
		if (saveConversation(ref.box.id, "Codex", file, started, turns)) saved++;
	}
	return saved;
}

// server/codex-import.ts
const [box, since] = process.argv.slice(2);
try {
	if (box) {
		if (importCodex(box, Number(since) || Date.now() - 6e4)) process.stdout.write(`Primer saved this conversation to the box.\n`);
	}
} catch (e) {
	process.stderr.write(`Primer: couldn't save the conversation: ${e instanceof Error ? e.message : String(e)}\n`);
}

export {  };