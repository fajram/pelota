# Pelota

**Sketch, plan, decide. Right next to your code.**

Pelota is a local, open-source canvas for macOS. Sketch an idea, pin a decision or leave a post-it for the next person or coding agent. Everything stays in your project folder.

[Download the Mac beta](https://www.pelota.dev/docs#install) for Apple Silicon Macs running macOS 14 or later. No account required.

[![A checkout board in Pelota, its files in Finder and two agents working from the same decision](docs/pelota-board-v4.png)](https://www.pelota.dev/)

**Watch**

[Organize your board](https://www.pelota.dev/Pelota-tidy-v2.mp4)&emsp;[Send a note from VS Code](https://www.pelota.dev/Pelota-editor.mp4)&emsp;[Build with agents](https://www.pelota.dev/Pelota-terminal-v5.mp4)&emsp;[Move a task forward](https://www.pelota.dev/Pelota-tasks-v6.mp4)&emsp;[See what changed](https://www.pelota.dev/Pelota-changes-v1.mp4)

## Try it

Open the Mac app or run the browser version with Node.js 22 or later on macOS.

```sh
npx pelota
```

Drop a project folder onto the canvas. Double-click inside the board to write a post-it or press **P** to sketch.

To try a handoff, choose **Try a sample board**. Change the suggested tip from 15% to 20%. Choose an [installed agent](https://www.pelota.dev/docs#agents) under **⋯ → Agents**, select the post-it and ask in Terminal “Build this and run the tests.”

## Work from your editor

[Install the optional extension](https://www.pelota.dev/docs#editors) for VS Code or Grok Build (Cursor). Select code and choose **Send to Pelota** to create a post-it with a link back to that line. No agent needed.

You can also [connect your editor through MCP](https://www.pelota.dev/docs#editors) so its agent can read and update your boards.

## Yours to keep

Your notes and sketches live alongside your code in `pelota/` as Markdown and SVG files. Board layouts use [JSON Canvas](https://jsoncanvas.org/), an open format originally created for Obsidian. New boards stay out of Git by default. Uninstall Pelota and keep your files.

**Using Obsidian** — Open the project's `pelota/` folder as a vault, then open `board.canvas`. For more room to read cards, open **Settings → Appearance → CSS snippets**, refresh the list and enable **pelota-cards** once per vault. It hides inline titles and properties on Markdown cards, including while you edit, and shows simple headings as plain text. Hover to see the filename. Turn it off there anytime.

New nonempty text cards become Markdown post-its. Markdown headings stay headings. Dropping a file that already has a card moves that card and keeps its arrows. If the new spot crosses the board edge, the card moves to the nearest spot inside. Links to a specific section stay separate.

Keep cards inside the board frame when moving them in Obsidian. Pelota accepts size changes for diagrams and proportional resizing for images. For a diagram that opens in both apps, use a fenced `mermaid` block in a Markdown file.

Pelota adds the snippet once Obsidian has opened the vault, and preserves customized copies and Obsidian preferences. A board you never open in Obsidian gets no `.obsidian` folder. The project guide stays outside the vault. Older boards switch to vault-relative paths on the next Pelota save. If you share a board through Git, upgrade together so older versions don't rewrite those paths.

Working with others? [Share your board through Git](https://www.pelota.dev/docs#sharing) so teammates get the sketches and decisions behind the code.

[Docs](https://www.pelota.dev/docs)&emsp;[Privacy and storage](https://www.pelota.dev/privacy)&emsp;[Changelog](https://www.pelota.dev/changelog)&emsp;[MIT license](LICENSE)&emsp;[Trademarks](TRADEMARKS.md)

## Development

```sh
npm install
npm run dev
npm run build
npm run smoke
```

Built with [React Flow](https://reactflow.dev/) and [JSON Canvas](https://jsoncanvas.org/).
