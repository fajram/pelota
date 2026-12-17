# Send to Pelota

Select code in VS Code or Grok Build (Cursor), right-click **Send to Pelota**, type a note and press Enter. Escape cancels.

The post-it includes a reference to the first selected line, such as `src/checkout.ts:42`. Only your note and the reference are saved. The selected code stays in the editor.

Open a local project that already has a [Pelota](https://www.pelota.dev/) board. The nearest parent board receives a new Markdown file in `pelota/notes/`. Pelota picks it up immediately or the next time you open the app. If you share that folder through Git, the note can be committed with it.

On macOS, install Pelota 0.1.31 or later in Applications. Click the Pelota mark in the editor toolbar to open the board for that file. The mark appears only for local files with a board. Right-click without a selection and choose **Open in Pelota** to return to your last viewed card or the board. You can also use the Command Palette.

No account, agent or MCP setup is required.
