/* Runs inside the preview webview. Rendering is delegated to MDCore (media/core/md-core.js); this file only
 * wires it to the VS Code message channel.
 *
 * extension → webview   { type: 'render', docKey, crumbs, text, baseUri, rootUri, docChanged, hash, showOutline }
 *                       { type: 'settings', showOutline }
 *                       { type: 'scrollTo', hash }
 *                       { type: 'empty' }
 * webview → extension   { type: 'ready' } | { type: 'rendered', words, minutes } | { type: 'openLink', href }
 *                       { type: 'notify', kind, message } | { type: 'edit' }   (edit: only when the page has an Edit button)
 */
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const $ = (sel) => document.querySelector(sel);
  const el = {
    app: $('#app'), pane: $('#previewPane'), article: $('#preview'), outline: $('#outline'), progress: $('#progress span'),
    crumbs: $('#crumbs'), stats: $('#docStats'), outlineBtn: $('#outlineBtn'), empty: $('#empty'), toast: $('#toast'),
    workspace: $('#workspace'),
  };

  MDCore.configure({ mermaidSrc: document.body.dataset.mermaidSrc, nonce: document.body.dataset.nonce });

  /* ---------- Persisted view state (survives the webview being hidden/reloaded) ---------- */
  let saved = vscode.getState() || {};
  const persist = (patch) => { saved = { ...saved, ...patch }; vscode.setState(saved); };

  let toastTimer;
  function toast(message, kind = 'info') {
    el.toast.textContent = message;
    el.toast.className = `show ${kind}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.className = kind; }, 2600);
  }

  /* ---------- Outline visibility ---------- */
  let outlineOpen = true;
  function applyOutline() {
    el.outline.classList.toggle('collapsed', !outlineOpen);
    el.outlineBtn.classList.toggle('on', outlineOpen);
    view.updateScrollUi();
  }
  el.outlineBtn.addEventListener('click', () => { outlineOpen = !outlineOpen; applyOutline(); });
  $('#editBtn')?.addEventListener('click', () => vscode.postMessage({ type: 'edit' }));

  /* ---------- Preview ---------- */
  const view = MDCore.createPreview({
    pane: el.pane, article: el.article, outline: el.outline, progress: el.progress,
    notify: toast,
    // Relative links are resolved by the extension host (it knows the document's real location).
    onOpenLink: ({ href }) => vscode.postMessage({ type: 'openLink', href }),
  });

  function renderCrumbs(parts) {
    const frag = document.createDocumentFragment();
    parts.forEach((p, i) => {
      const last = i === parts.length - 1;
      const s = document.createElement('span');
      s.className = last ? 'cur' : 'seg-c';
      s.textContent = p;
      frag.append(s);
      if (!last) {
        const sep = document.createElement('span');
        sep.className = 'sep';
        sep.textContent = '›';
        frag.append(sep);
      }
    });
    el.crumbs.replaceChildren(frag);
  }

  let currentKey = saved.docKey;
  let firstRender = true;

  function onRender(m) {
    el.empty.hidden = true;
    el.workspace.hidden = false;
    outlineOpen = m.showOutline;
    if (m.docChanged || firstRender) applyOutline();

    renderCrumbs(m.crumbs);
    const docChanged = m.docChanged && m.docKey !== currentKey;
    const restoreScroll = firstRender && saved.docKey === m.docKey ? saved.scroll || 0 : null;
    currentKey = m.docKey;

    const { words, minutes } = view.render(m.text, {
      dirPath: '',
      hasDoc: (path) => path !== '',
      resolveImage: (src) => {
        try {
          if (src.startsWith('/')) return m.rootUri ? new URL(src.slice(1), m.rootUri).href : null;
          return m.baseUri ? new URL(src, m.baseUri).href : null;
        } catch { return null; }
      },
    });
    el.stats.textContent = `${words.toLocaleString()} words · ${minutes} min read`;

    if (docChanged) el.pane.scrollTop = 0;
    else if (restoreScroll !== null) el.pane.scrollTop = restoreScroll;
    if (m.hash) { try { view.scrollToId(decodeURIComponent(m.hash), 'auto'); } catch { /* ignore */ } }
    persist({ docKey: m.docKey });
    firstRender = false;
    view.updateScrollUi();
    vscode.postMessage({ type: 'rendered', words, minutes });
  }

  window.addEventListener('message', (event) => {
    const m = event.data;
    switch (m?.type) {
      case 'render': onRender(m); break;
      case 'settings': outlineOpen = m.showOutline; applyOutline(); break;
      case 'scrollTo':
        try { view.scrollToId(decodeURIComponent(m.hash)); } catch { /* ignore */ }
        break;
      case 'empty':
        el.article.replaceChildren();
        el.outline.replaceChildren();
        el.crumbs.replaceChildren();
        el.stats.textContent = '';
        el.workspace.hidden = true;
        el.empty.hidden = false;
        break;
      default: break;
    }
  });

  let scrollTimer;
  el.pane.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => persist({ scroll: el.pane.scrollTop }), 150);
  }, { passive: true });

  vscode.postMessage({ type: 'ready' });
})();
