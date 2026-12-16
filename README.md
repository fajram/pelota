# Pelota

**The other half of your project.**

Your code lives in Git. The thinking behind it lives in Pelota. It’s a local, open-source canvas for sketches, decisions and what’s next. Work on your own or with Claude Code and Codex. Plain files in your project folder.

```sh
npx pelota
```

Free on macOS with Node.js 22 or later. No Pelota account required.

[![A Pelota checkout board with sketches and post-its, the same notes in Finder, and Claude Code handing off to Codex](docs/pelota-board.png?v=01ad410)](https://www.pelota.dev/)

## Try it

Drop a project folder onto the canvas. Double-click inside the board to write a post-it or press **P** to sketch. Come back later to see what changed.

To try a handoff, choose **Try a sample board** on an empty canvas.

1. Edit the post-it proposing a **15%** tip. Make it **20%**.
2. Drag Claude Code or Codex onto the board.
3. Select the post-it and ask **“Build this and run the tests.”**

The agent gets the new percentage from your edit.

## Yours to keep

Your notes and sketches live alongside your code in `pelota/` as Markdown and SVG files. Board layouts use [JSON Canvas](https://jsoncanvas.org/), an open format originally created for Obsidian. New boards stay out of Git by default. Uninstall Pelota and keep your files.

[Docs](https://www.pelota.dev/docs) · [Privacy and storage](https://www.pelota.dev/privacy) · [Changelog](https://www.pelota.dev/changelog) · [MIT license](LICENSE) · [Trademarks](TRADEMARKS.md)

## Development

```sh
npm install
npm run dev
npm run build
npm run smoke
```

Built with [React Flow](https://reactflow.dev/) and [JSON Canvas](https://jsoncanvas.org/).
