'use strict';

/**
 * Builds the HTML of the preview webview. Pure (no `vscode` import) so it can be loaded in a plain browser for tests.
 *
 * @param {object} o
 * @param {string} o.cspSource           webview.cspSource
 * @param {string} o.nonce               per-load CSP nonce for scripts
 * @param {(...segments: string[]) => string} o.asset   maps a path inside media/ to a webview-loadable URL
 * @param {boolean} [o.allowRemoteImages]
 * @param {'editor'|'panel'} [o.mode]    'editor' (MD Studio as the file's editor tab) adds an Edit button
 */
function buildHtml({ cspSource, nonce, asset, allowRemoteImages = true, mode = 'panel' }) {
  const csp = [
    "default-src 'none'",
    `img-src ${cspSource} data: ${allowRemoteImages ? 'https:' : ''}`.trim(),
    // Mermaid and highlight.js emit inline style attributes / <style> elements.
    `style-src ${cspSource} 'unsafe-inline'`,
    `font-src ${cspSource}`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  const script = (...p) => `<script nonce="${nonce}" src="${asset(...p)}"></script>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${csp}">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>MD Studio</title>
  <link rel="stylesheet" href="${asset('core', 'preview.css')}">
  <link rel="stylesheet" href="${asset('webview.css')}">
</head>
<body data-nonce="${nonce}" data-mermaid-src="${asset('core', 'vendor', 'mermaid.min.js')}">
  <div class="bg-glow" aria-hidden="true"></div>
  <div id="app">
    <div id="progress"><span></span></div>
    <header id="topbar">
      <div id="crumbs" class="crumbs"></div>
      <span id="docStats" class="doc-stats"></span>
      ${mode === 'editor' ? `<button id="editBtn" class="edit-btn" type="button" title="Open the text editor beside this view">
        <svg viewBox="0 0 24 24" class="ico"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>Edit
      </button>` : ''}
      <button id="outlineBtn" class="icon-btn" type="button" title="Toggle outline" aria-label="Toggle outline">
        <svg viewBox="0 0 24 24" class="ico"><path d="M4 6h16M4 12h10M4 18h13"/></svg>
      </button>
    </header>
    <section id="workspace">
      <div id="previewPane">
        <article id="preview" class="md"></article>
      </div>
      <aside id="outline" aria-label="Outline"></aside>
    </section>
    <div id="empty" hidden>
      <div class="logo">M↓</div>
      <p>Open a Markdown file to see it here.</p>
    </div>
    <div id="toast" role="status" aria-live="polite"></div>
  </div>
  ${script('core', 'vendor', 'marked.min.js')}
  ${script('core', 'vendor', 'purify.min.js')}
  ${script('core', 'vendor', 'highlight.min.js')}
  ${script('core', 'md-core.js')}
  ${script('webview.js')}
</body>
</html>`;
}

module.exports = { buildHtml };
