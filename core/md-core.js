/* MD Core — host-independent Markdown rendering for MD Studio.
 *
 * Shared by every host: the browser app (app.js), the VS Code extension, a future JetBrains (JCEF) plugin.
 * A host supplies a few DOM nodes and a handful of callbacks; everything else (parsing, sanitising,
 * syntax highlighting, callouts, Mermaid, outline, reading progress, copy buttons) lives here.
 *
 * Requires (loaded before this file): vendor/marked.min.js, vendor/purify.min.js, vendor/highlight.min.js.
 * Mermaid is loaded lazily from `mermaidSrc` the first time a diagram is rendered.
 *
 * Usage:
 *   MDCore.configure({ mermaidSrc: 'vendor/mermaid.min.js' });
 *   const view = MDCore.createPreview({ pane, article, outline, progress, notify, onOpenLink });
 *   const { words, minutes } = view.render(markdownText, { dirPath, hasDoc, resolveImage });
 */
(function (root) {
  'use strict';

  /* ---------- Constants & pure helpers ---------- */
  const MD_RE = /\.(md|markdown|mdown|mkd)$/i;
  const ASSET_RE = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
  const CALLOUTS = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };
  const OUTLINE_MAX_LEVEL = 4; // headings deeper than this are not listed in the outline

  const slug = (t) => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

  // Resolve a relative path against a base directory; both are '/'-separated and relative to the opened root.
  function resolvePath(baseDir, rel) {
    const parts = rel.startsWith('/') ? [] : baseDir ? baseDir.split('/') : [];
    for (const seg of rel.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    return parts.join('/');
  }

  function splitFront(text) {
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    return m ? { front: m[1], body: text.slice(m[0].length) } : { front: null, body: text };
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Embedded webviews may block the async clipboard API; fall back to a transient textarea.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('copy failed');
    }
  }

  /* ---------- Configuration ---------- */
  const config = { mermaidSrc: 'vendor/mermaid.min.js', nonce: '' };

  /** @param {{ mermaidSrc?: string, nonce?: string }} opts  nonce: CSP nonce for the lazily-added Mermaid <script>. */
  function configure(opts) { Object.assign(config, opts); }

  /* ---------- Mermaid ---------- */
  const mermaidCache = new Map();
  let mermaidReady = null;
  let mermaidSeq = 0;

  function loadMermaid() {
    if (mermaidReady) return mermaidReady;
    mermaidReady = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = config.mermaidSrc;
      if (config.nonce) s.nonce = config.nonce;
      s.onload = () => {
        root.mermaid.initialize({
          startOnLoad: false, theme: 'base', securityLevel: 'strict',
          fontFamily: 'Inter, -apple-system, Segoe UI, sans-serif',
          themeVariables: {
            darkMode: true, background: 'transparent',
            primaryColor: '#2a2150', primaryTextColor: '#eef0ff', primaryBorderColor: '#a78bfa',
            secondaryColor: '#12384a', secondaryTextColor: '#eef0ff', secondaryBorderColor: '#22d3ee',
            tertiaryColor: '#3a1b34', tertiaryTextColor: '#eef0ff', tertiaryBorderColor: '#f472b6',
            lineColor: '#22d3ee', textColor: '#dfe3f5', mainBkg: '#2a2150', nodeBorder: '#a78bfa',
            clusterBkg: '#151932', clusterBorder: '#3b4170', edgeLabelBackground: '#151932',
            noteBkgColor: '#3b2f10', noteTextColor: '#fde68a', noteBorderColor: '#fbbf24',
            actorBkg: '#2a2150', actorBorder: '#a78bfa', actorTextColor: '#eef0ff', actorLineColor: '#5a6196',
            signalColor: '#22d3ee', signalTextColor: '#dfe3f5', labelBoxBkgColor: '#151932', labelBoxBorderColor: '#a78bfa',
            activationBkgColor: '#12384a', activationBorderColor: '#22d3ee', sequenceNumberColor: '#090b14',
          },
        });
        resolve(root.mermaid);
      };
      s.onerror = () => { mermaidReady = null; reject(new Error('Could not load Mermaid')); };
      document.head.append(s);
    });
    return mermaidReady;
  }

  function showMermaidError(box, msg) {
    box.classList.add('error');
    box.replaceChildren();
    const h = document.createElement('div');
    h.className = 'mm-err';
    h.textContent = `Diagram error — ${msg.split('\n')[0]}`;
    const pre = document.createElement('pre');
    pre.textContent = box.dataset.src;
    box.append(h, pre);
  }

  async function renderMermaid(article, isCurrent) {
    const boxes = [...article.querySelectorAll('.mermaid-box')];
    if (!boxes.length) return;
    let mm;
    try { mm = await loadMermaid(); } catch (err) { boxes.forEach((b) => showMermaidError(b, err.message)); return; }
    for (const box of boxes) {
      if (!isCurrent()) return;
      const src = box.dataset.src;
      if (mermaidCache.has(src)) { box.innerHTML = mermaidCache.get(src); continue; }
      const id = `mmd${++mermaidSeq}`;
      try {
        const { svg } = await mm.render(id, src);
        mermaidCache.set(src, svg);
        if (!isCurrent()) return;
        box.innerHTML = svg;
      } catch (err) {
        document.getElementById(`d${id}`)?.remove();
        showMermaidError(box, (err && err.message) || 'Invalid diagram syntax');
      }
    }
  }

  /* ---------- Markdown → decorated DOM ---------- */
  // Post-processes sanitised HTML: heading ids + outline, code blocks, tables, callouts, links, deferred images.
  function decorate(rootNode, { dirPath, hasDoc }) {
    // headings + outline
    const seen = new Map();
    const outline = [...rootNode.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => {
      const text = h.textContent.trim();
      let id = slug(text) || 'section';
      const n = seen.get(id) || 0;
      seen.set(id, n + 1);
      if (n) id += `-${n}`;
      h.id = id;
      const a = document.createElement('a');
      a.className = 'anchor';
      a.href = `#${id}`;
      a.textContent = '#';
      h.append(a);
      return { id, level: +h.tagName[1], text };
    });

    // code blocks + mermaid
    rootNode.querySelectorAll('pre > code').forEach((code) => {
      const pre = code.parentElement;
      const lang = (code.className.match(/language-([\w+#-]+)/) || [])[1] || '';
      if (lang === 'mermaid') {
        const box = document.createElement('div');
        box.className = 'mermaid-box';
        box.dataset.src = code.textContent;
        pre.replaceWith(box);
        return;
      }
      const wrap = document.createElement('div');
      wrap.className = 'codeblock';
      wrap.innerHTML = '<div class="code-head"><i></i><i></i><i></i><span class="lang"></span><button class="copy-btn" type="button">Copy</button></div>';
      wrap.querySelector('.lang').textContent = lang || 'text';
      pre.replaceWith(wrap);
      wrap.append(pre);
      if (lang && root.hljs?.getLanguage(lang)) root.hljs.highlightElement(code);
    });

    // tables
    rootNode.querySelectorAll('table').forEach((t) => {
      const w = document.createElement('div');
      w.className = 'table-wrap';
      t.replaceWith(w);
      w.append(t);
    });

    // callouts
    rootNode.querySelectorAll('blockquote').forEach((bq) => {
      const p = bq.querySelector(':scope > p');
      if (!p) return;
      const m = p.innerHTML.match(/^\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(<br\s*\/?>)?\s*/i);
      if (!m) return;
      const type = m[1].toLowerCase();
      p.innerHTML = p.innerHTML.slice(m[0].length);
      const title = document.createElement('div');
      title.className = 'callout-title';
      title.textContent = CALLOUTS[type];
      bq.classList.add('callout', `callout-${type}`);
      bq.prepend(title);
      if (!p.textContent.trim() && !p.children.length) p.remove();
    });

    // links
    rootNode.querySelectorAll('a[href]').forEach((a) => {
      const href = a.getAttribute('href');
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        return;
      }
      if (href.startsWith('#') || a.classList.contains('anchor')) return;
      const [p, hash] = href.split('#');
      let target = '';
      try { target = resolvePath(dirPath, decodeURIComponent(p)); } catch { /* malformed URI */ }
      if (hasDoc(target, href)) {
        a.dataset.open = target;
        if (hash) a.dataset.hash = hash;
        a.classList.add('internal');
      } else {
        a.classList.add('dead');
        a.title = 'File not found in the opened folder';
      }
    });

    // images: defer relative sources until attached (template content is inert)
    rootNode.querySelectorAll('img[src]').forEach((img) => {
      const src = img.getAttribute('src');
      if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return;
      img.dataset.local = src;
      img.removeAttribute('src');
    });

    return outline;
  }

  /**
   * Parse, sanitise and decorate Markdown into a detached DocumentFragment.
   * @param {string} text
   * @param {{ dirPath?: string, hasDoc?: (path: string, href: string) => boolean }} [opts]
   *   dirPath — directory of the document, relative to the opened root ('' at the root).
   *   hasDoc  — decides whether a relative link is clickable ("internal") or dimmed ("dead").
   */
  function buildDocument(text, opts = {}) {
    const { dirPath = '', hasDoc = (p) => MD_RE.test(p) } = opts;
    const { front, body } = splitFront(text);
    const html = root.DOMPurify.sanitize(root.marked.parse(body, { gfm: true }));
    const tpl = document.createElement('template');
    tpl.innerHTML = html;
    if (front !== null) {
      const fm = document.createElement('div');
      fm.className = 'frontmatter';
      fm.textContent = front;
      tpl.content.prepend(fm);
    }
    const outline = decorate(tpl.content, { dirPath, hasDoc });
    const words = (body.trim().match(/\S+/g) || []).length;
    return { fragment: tpl.content, outline, words, minutes: Math.max(1, Math.ceil(words / 220)) };
  }

  /* ---------- Preview view (rendering + outline + scroll UI + click handling) ---------- */
  /**
   * @param {object} o
   * @param {HTMLElement} o.pane      scroll container of the preview
   * @param {HTMLElement} o.article   element that receives the rendered document (class "md")
   * @param {HTMLElement} [o.outline] element that receives the "On this page" list
   * @param {HTMLElement} [o.progress] inner bar of the reading-progress indicator
   * @param {(msg: string, kind?: 'info'|'ok'|'error') => void} [o.notify]
   * @param {(link: { path: string, hash?: string, href: string }) => void} [o.onOpenLink]
   *        called when an "internal" relative link is clicked
   * @param {string} [o.deadLinkMessage]
   */
  function createPreview(o) {
    const { pane, article, outline: outlineEl, progress, notify = () => {}, onOpenLink = () => {} } = o;
    const deadLinkMessage = o.deadLinkMessage || 'That file is not in the opened folder';
    let token = 0;
    let outline = [];
    let ctx = { dirPath: '' };
    let scrollQueued = false;

    function updateScrollUi() {
      if (scrollQueued) return;
      scrollQueued = true;
      requestAnimationFrame(() => {
        scrollQueued = false;
        const max = pane.scrollHeight - pane.clientHeight;
        if (progress) progress.style.width = `${max > 0 ? Math.min(100, (pane.scrollTop / max) * 100) : 0}%`;
        if (!outlineEl) return;
        const base = pane.getBoundingClientRect().top;
        let active = null;
        // Only headings that are listed in the outline can be "active"; a deeper heading (h5/h6) keeps its parent highlighted.
        for (const h of outline) {
          if (h.level > OUTLINE_MAX_LEVEL) continue;
          const node = document.getElementById(h.id);
          if (node && node.getBoundingClientRect().top - base <= 90) active = h.id;
        }
        outlineEl.querySelectorAll('.ol-item').forEach((b) => b.classList.toggle('active', b.dataset.id === active));
      });
    }

    function renderOutline() {
      if (!outlineEl) return;
      const frag = document.createDocumentFragment();
      const title = document.createElement('div');
      title.className = 'ol-title';
      title.textContent = 'On this page';
      frag.append(title);
      outline.filter((h) => h.level <= OUTLINE_MAX_LEVEL).forEach((h) => {
        const b = document.createElement('button');
        b.className = `ol-item l${h.level}`;
        b.dataset.id = h.id;
        b.textContent = h.text;
        frag.append(b);
      });
      outlineEl.replaceChildren(frag);
    }

    function scrollToId(id, behavior = 'smooth') {
      const target = article.querySelector(`#${CSS.escape(id)}`);
      if (!target) return;
      const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop - 16;
      pane.scrollTo({ top, behavior });
    }

    async function resolveImages(myToken) {
      for (const img of article.querySelectorAll('img[data-local]')) {
        if (myToken !== token) return;
        const src = img.dataset.local;
        let url = null;
        try {
          const path = resolvePath(ctx.dirPath || '', decodeURIComponent(src.split(/[?#]/)[0]));
          url = ctx.resolveImage ? await ctx.resolveImage(src, path) : null;
        } catch { /* leave broken */ }
        if (myToken !== token) return;
        if (url) {
          // A URL can still 404 (e.g. a file that no longer exists): hide the image like any other broken one.
          img.addEventListener('error', () => img.classList.add('broken'), { once: true });
          img.src = url;
        } else img.classList.add('broken');
      }
    }

    /**
     * Render `text` into the article. Returns word count / read time immediately; images and diagrams
     * finish asynchronously and are abandoned if a newer render starts.
     * @param {string} text
     * @param {{ dirPath?: string,
     *           hasDoc?: (path: string, href: string) => boolean,
     *           resolveImage?: (src: string, path: string) => Promise<string|null>|string|null }} [context]
     *   resolveImage — turn a relative image reference into a loadable URL (null → shown as broken).
     */
    function render(text, context = {}) {
      const myToken = ++token;
      ctx = context;
      const doc = buildDocument(text, context);
      outline = doc.outline;
      const top = pane.scrollTop;
      article.replaceChildren(doc.fragment);
      pane.scrollTop = top;
      renderOutline();
      updateScrollUi();
      resolveImages(myToken);
      renderMermaid(article, () => myToken === token);
      return { words: doc.words, minutes: doc.minutes };
    }

    pane.addEventListener('scroll', updateScrollUi, { passive: true });

    outlineEl?.addEventListener('click', (e) => {
      const b = e.target.closest('.ol-item');
      if (b) scrollToId(b.dataset.id);
    });

    article.addEventListener('click', (e) => {
      const copy = e.target.closest('.copy-btn');
      if (copy) {
        const code = copy.closest('.codeblock').querySelector('pre').innerText;
        copyText(code).then(() => {
          copy.textContent = 'Copied ✓';
          copy.classList.add('done');
          setTimeout(() => { copy.textContent = 'Copy'; copy.classList.remove('done'); }, 1400);
        }, () => notify('Copy failed', 'error'));
        return;
      }
      const a = e.target.closest('a[href]');
      if (!a || a.target === '_blank') return;
      e.preventDefault();
      const href = a.getAttribute('href');
      if (href.startsWith('#')) {
        try { scrollToId(decodeURIComponent(href.slice(1))); } catch { /* ignore */ }
      } else if (a.dataset.open) {
        onOpenLink({ path: a.dataset.open, hash: a.dataset.hash, href });
      } else {
        notify(deadLinkMessage, 'error');
      }
    });

    return { render, scrollToId, updateScrollUi, get outline() { return outline; } };
  }

  root.MDCore = { MD_RE, ASSET_RE, slug, resolvePath, splitFront, configure, buildDocument, createPreview };
})(globalThis);
