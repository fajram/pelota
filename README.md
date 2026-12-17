# Pelota

**The other half of your project.**

Your code lives in Git. The thinking behind it lives in Pelota. It’s a local, open-source canvas for sketches, decisions and what’s next. Work on your own or with Claude Code, Codex or OpenCode. Plain files in your project folder.

```sh
npx pelota
```

Free on macOS with Node.js 22 or later. No Pelota account required.

[![Emily Li’s checkout post-it on a shared board, the files in Finder, and Claude Code handing off to Codex](docs/pelota-board-v3.png)](https://www.pelota.dev/)

## Try it

Drop a project folder onto the canvas. Double-click inside the board to write a post-it or press **P** to sketch. Come back later to see what changed.

To try a handoff with [an agent installed](https://www.pelota.dev/docs#agents), choose **Try a sample board** on an empty canvas.

1. Edit the post-it proposing a **15%** tip. Make it **20%**.
2. Choose Claude Code, Codex or OpenCode from **⋯ → Agents** on the board.
3. Select the post-it and ask **“Build this and run the tests.”**

The agent gets the new percentage from your edit.

## Yours to keep

Your notes and sketches live alongside your code in `pelota/` as Markdown and SVG files. Board layouts use [JSON Canvas](https://jsoncanvas.org/), an open format originally created for Obsidian. New boards stay out of Git by default. Uninstall Pelota and keep your files.

Working with others? [Share your board through Git](https://www.pelota.dev/docs#sharing) so teammates get the sketches and decisions behind the code.

[Docs](https://www.pelota.dev/docs) · [Privacy and storage](https://www.pelota.dev/privacy) · [Changelog](https://www.pelota.dev/changelog) · [MIT license](LICENSE) · [Trademarks](TRADEMARKS.md)

## Development

```sh
npm install
npm run dev
npm run build
npm run smoke
```

Built with [React Flow](https://reactflow.dev/) and [JSON Canvas](https://jsoncanvas.org/).
