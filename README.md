# MD Studio

A single-page, always-dark Markdown reader and editor. Pick a folder, browse its `.md` files in the left panel, and read or edit them with a colourful, clean preview.

Everything runs locally in your browser. No files are uploaded anywhere and no build step is needed.

## Quick start

**Option 1: double-click** `start.command` (macOS). It starts a local server and opens the page.

**Option 2: terminal**

```bash
cd ~/MDViewer
python3 -m http.server 5173 --bind 127.0.0.1
```

Then open <http://localhost:5173/index.html>.

Click **Open folder**, choose a folder (for example `Working Related Docs`), and pick a file from the tree.

To stop the server, press `Ctrl+C` in the terminal (or close the window that `start.command` opened).

## Features

### Browsing
- Left panel with a collapsible folder tree of all Markdown files (`.md`, `.markdown`, `.mdown`, `.mkd`).
- **Collapse all / Expand all** buttons next to the folder name; folder state is remembered per folder.
- Search by file name **and** file content (`⌘K` / `Ctrl+K`).
- Drag the divider to resize the left panel (160px minimum); the width is remembered.
- Rescan button (Chrome / Edge) to pick up files added or changed on disk; **+** creates a new `.md` file.
- Remembers the last folder and last opened file.
- Drop a folder anywhere on the page to open it (Chrome / Edge).
- Another local page can open one document here: it opens this page with `?import=1&from=<its origin>` (`window.open`) and, after the page posts `{ type: 'mdstudio:ready' }`, replies with `{ type: 'mdstudio:open', name, text }`. Only a `http://127.0.0.1`, `localhost` or `[::1]` origin that is also `window.opener` is accepted. The document is in memory (no folder, **Save** downloads it). The Meeting CRUD test dashboard uses this for `results.md`.

### Reading
- Always dark theme with gradient headings, coloured tables, list markers and code blocks.
- Syntax-highlighted code blocks with a **Copy** button.
- Tables, task lists, blockquotes, images (including images next to the `.md` file), `<details>` blocks and front matter.
- GitHub-style callouts: `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`.
- Mermaid diagrams from ` ```mermaid ` blocks, themed to match the page.
- Relative links between `.md` files open inside the viewer; `#anchor` links scroll to the heading.
- "On this page" outline with scroll tracking, reading-progress bar, word count and read time.

### Writing
- **Read / Split / Edit** modes with live preview and synced scrolling in Split mode.
- Unsaved-changes indicator, plus a warning before switching files or closing the tab.
- `⌘S` / `Ctrl+S` saves back to the file.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌘S` / `Ctrl+S` | Save the current file |
| `⌘K` / `Ctrl+K` | Focus search |
| `⌘E` / `Ctrl+E` | Cycle Read → Split → Edit |
| `⌘B` / `⌘I` | Bold / italic the selection (editor) |
| `Tab` | Insert two spaces (editor) |

## Browser support

| Browser | Open folder | Save |
|---|---|---|
| Chrome, Edge | Yes (File System Access API) | Writes straight back to the file |
| Safari, Firefox | Yes, read-only | **Save** downloads the edited file |

Chrome asks for permission the first time you save to a folder. After a restart it shows a **Reopen “folder”** button instead of opening the folder automatically.

Folders ignored when scanning: names starting with `.`, `node_modules`, `__pycache__`.

## Project structure

```
MDViewer/
├── index.html        Page layout
├── styles.css        Dark theme, colours and Markdown styling
├── app.js            Folder loading, tree, editor, rendering, saving
├── start.command     macOS launcher (local server + open browser)
└── vendor/           Bundled libraries (work offline)
    ├── marked.min.js       Markdown parser (marked 12.0.2)
    ├── purify.min.js       HTML sanitiser (DOMPurify 3.1.6)
    ├── highlight.min.js    Code highlighting (highlight.js 11.10.0)
    └── mermaid.min.js      Diagrams (Mermaid 10.9.1, loaded only when a diagram is present)
```

## Customising

- **Colours and fonts:** edit the CSS variables at the top of `styles.css` (`--violet`, `--pink`, `--cyan`, …).
- **Markdown look:** the `/* ---------- Markdown ---------- */` section of `styles.css`.
- **Diagram colours:** `themeVariables` in `loadMermaid()` in `app.js`.
- **Files to ignore or accepted extensions:** `IGNORE`, `MD_RE` and `ASSET_RE` at the top of `app.js`.

## Privacy and stored data

Content is rendered locally and sanitised with DOMPurify. The browser stores only small preferences: view mode, outline toggle, sidebar width, collapsed folders and last opened file in `localStorage`, and the last folder handle in IndexedDB (Chrome / Edge). Clear site data for `localhost:5173` to reset them.

## Troubleshooting

- **Page looks unstyled or outdated after an update:** hard refresh with `⌘⇧R` / `Ctrl+Shift+R`.
- **Port 5173 is in use:** run the server on another port, for example `python3 -m http.server 8080`, and open that URL.
- **Chrome refuses a folder ("contains system files"):** choose a sub-folder instead of a top-level location such as your home folder.
- **Save downloads a file instead of writing in place:** you are in Safari or Firefox, or write permission was denied. Use Chrome / Edge and allow access when prompted.
- **A relative link shows as dimmed:** the target file is not inside the folder you opened.
