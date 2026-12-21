# Pelota

**Sketch, plan, decide. Right next to your code.**

Pelota is a local, open-source canvas for macOS. Sketch an idea, pin a decision, or leave a post-it for the next person or coding agent. Everything stays in your project folder.

[Download the Mac beta](https://www.pelota.dev/docs#install) for Apple Silicon Macs running macOS 14 or later. No account required.

[![The Checkout board in Pelota, with project files in Finder below and two terminal sessions on the right](docs/pelota-board-v6.png)](https://www.pelota.dev/)

**Watch the demos**

- [Branch an idea](https://www.pelota.dev/Pelota-branches-v4.mp4)
- [Build with agents](https://www.pelota.dev/Pelota-terminal-v5.mp4)
- [Move a task forward](https://www.pelota.dev/Pelota-tasks-v6.mp4)
- [See what changed](https://www.pelota.dev/Pelota-changes-v1.mp4)

## Try it

Open the Mac app or run the browser version with Node.js 22 or later on macOS.

```sh
npx pelota
```

Drop a project folder onto the canvas. Double-click inside the board to write a post-it or press **P** to sketch.

To try a handoff, choose **Try a sample board**. Change the suggested tip from 15% to 20%. Choose an [installed agent](https://www.pelota.dev/docs#agents) under **⋯ → Agents**, select the post-it, and ask in Terminal “Build this and run the tests.”

## Work from your editor

Press **⌘P** on a board to open a project file in the side panel. To work in VS Code or Cursor, choose **Open in Editor** from the board menu.

[Connect your editor through MCP](https://www.pelota.dev/docs#editors) so its agent can read and update your boards.

## Yours to keep

Notes, sketches, and boards live alongside your code in `pelota/` as Markdown, SVG, and [JSON Canvas](https://jsoncanvas.org/) files. New boards stay out of Git by default. Uninstall Pelota and every file stays where it is.

Open the project's `pelota/` folder as an [Obsidian](https://obsidian.md) vault and select `board.canvas`. [More in the docs](https://www.pelota.dev/docs#obsidian).

Working with friends? [Share your board through Git](https://www.pelota.dev/docs#sharing) so teammates get the sketches and decisions behind the code.

[Docs](https://www.pelota.dev/docs)&emsp;[Privacy and storage](https://www.pelota.dev/privacy)&emsp;[Changelog](https://www.pelota.dev/changelog)&emsp;[MIT license](LICENSE)&emsp;[Trademarks](TRADEMARKS.md)

## Development

```sh
npm ci
npm run dev
```

Use Node 26 for development. To run the checks in a second terminal, install Chromium once and run the test suites. The smoke suite builds the app first.

```sh
npx playwright install chromium
npm run lint
npm test
npm run smoke
```

Built with [React Flow](https://reactflow.dev/) and [JSON Canvas](https://jsoncanvas.org/).
