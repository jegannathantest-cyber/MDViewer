# MD Studio for VS Code

MD Studio opens your Markdown files in a colourful, always-dark viewer: gradient headings, coloured tables and lists, syntax-highlighted code with a **Copy** button, GitHub-style callouts (`> [!NOTE]`, `[!TIP]`, …), task lists, front matter, themed **Mermaid** diagrams, an "On this page" outline with scroll tracking and a reading-progress bar.

**It is the default viewer for `.md`, `.markdown`, `.mdown` and `.mkd` files** — click a file in the Explorer (or Quick Open it) and it opens in MD Studio instead of VS Code's plain text editor.

## Editing

MD Studio is a viewer on top of the normal VS Code document, so editing stays in the real editor — with saving, undo, search, multi-cursor, Git and your keybindings:

- Click **Edit** (top right of the view): the text editor opens **beside** it, and MD Studio updates live as you type — including unsaved changes.
- Click **Open with MD Studio** (book icon in the title bar of a text editor, or right-click a file in the Explorer) to turn a text editor back into the viewer.
- Saving works from either side.

## Links, images, outline

- A relative link to another Markdown file (for example one that points at `other.md` or `../notes/b.md#section`) opens that file in MD Studio in a new tab and scrolls to the `#section`. Other files open in the editor; folders are revealed in the Explorer.
- Images next to the document, and root-relative `/images/x.png` (resolved against the workspace folder), are shown. `https://` images are shown too unless you turn that off.
- Each tab remembers its scroll position, also across window reloads.

## Prefer the plain text editor as the default?

MD Studio only takes over because it registers itself as the default editor for Markdown. To go back to VS Code's text editor for all Markdown files, add to your settings:

```json
"workbench.editorAssociations": { "*.md": "default" }
```

(or use *Reopen Editor With…* on a single file). You can still use MD Studio from the text editor with a side panel that follows the file you are editing: **MD Studio: Open Preview to the Side** / **Open Preview** in the command palette.

## Commands

| Command | |
|---|---|
| **MD Studio: Open with MD Studio** | Reopen the current Markdown file in the MD Studio viewer |
| **MD Studio: Open Preview to the Side** | Side panel that follows the active Markdown *text* editor |
| **MD Studio: Open Preview** | Same, in the current editor group |

## Settings

| Setting | Default | |
|---|---|---|
| `mdStudio.showOutline` | `true` | Show the outline next to the document (hidden automatically in narrow views; the button in the top bar toggles it). |
| `mdStudio.allowRemoteImages` | `true` | Load `https://` images. When off, the webview's CSP blocks them; local and `data:` images still load. |

## Develop

Everything is plain JavaScript — **no build step, no runtime dependencies**.

```bash
# from the MDViewer repository root, in VS Code:
#   Run ▸ "MD Studio: Run VS Code extension"   (F5)
```

That opens an Extension Development Host on the repository folder. The launch task first runs `node vscode-extension/scripts/sync-core.js`, which copies the repository's `core/` folder into `media/core/` (generated and git-ignored). **After editing anything in `core/`, run the sync again** (or just press F5 / reload the host).

```
vscode-extension/
├── package.json            Manifest: custom editor (default for *.md), commands, menus, settings
├── src/
│   ├── extension.js        activate(): registers the editor, commands and panel serializer
│   ├── editor.js           MdStudioEditorProvider: the custom text editor (one DocView per tab)
│   ├── docview.js          DocView: renders one document into one webview; messages, links, anchors, settings
│   ├── preview.js          PreviewManager: the optional side panel that follows the active text editor
│   └── html.js             Webview HTML + Content-Security-Policy (no `vscode` import, testable in a browser)
├── media/
│   ├── webview.js          Runs in the webview: wires MDCore to the VS Code message channel
│   ├── webview.css         VS Code layout around the core styles
│   ├── icon.svg
│   └── core/               ← generated copy of the repo's core/ (md-core.js, preview.css, vendor/)
└── scripts/sync-core.js
```

How the pieces talk:

```
extension host (docview.js)                       webview (webview.js + core/md-core.js)
  document text, doc/workspace URIs   ── render ─▶  MDCore.view.render() → DOM, outline, Mermaid, images
  anchor of a followed link           ── scrollTo ▶  scroll to heading
  resolves & opens relative links     ◀─ openLink ─  click on a relative link
  opens the text editor beside        ◀─ edit ─────  Edit button
  debounced on every edit (120 ms)    ◀─ rendered ─  word count / read time
```

The editor is a *custom text editor* (`CustomTextEditorProvider`): VS Code owns the `TextDocument`, and the webview only renders it, so there is no separate buffer to keep in sync and nothing to lose. Images are loaded by the webview straight from `webview.asWebviewUri(<doc folder>)`; `localResourceRoots` are `media/`, the workspace folders and — only when needed — the folder of a document outside the workspace.

## Package / install

```bash
cd vscode-extension
npm run package          # runs the sync, then builds md-studio-<version>.vsix
code --install-extension md-studio-0.2.0.vsix
```

Then run **Developer: Reload Window** once. Installing a newer `.vsix` over an older one upgrades it in place.

Before publishing to a marketplace, change `publisher` in `package.json` (currently the placeholder `local-dev`), and add `repository`, a `LICENSE` and a 128×128 PNG `icon`. The ~3 MB Mermaid bundle is the bulk of the package (about 1 MB zipped); `vsce` warns about it — that is expected.

## Not yet done

- Marketplace metadata (publisher, repository, licence, PNG icon) and automated tests in the repository.
- Light-theme variant — the look is always dark, like the browser app.
- Editing inside the viewer itself (the browser app's Read / Split / Edit modes) — currently *Edit* opens the text editor beside it.
- Scroll sync between the text editor and the viewer.
