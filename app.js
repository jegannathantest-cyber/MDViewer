'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const MD_RE = /\.(md|markdown|mdown|mkd)$/i;
const ASSET_RE = /\.(png|jpe?g|gif|svg|webp|avif|bmp|ico)$/i;
const IGNORE = new Set(['node_modules', '__pycache__']);
const CALLOUTS = { note: 'Note', tip: 'Tip', important: 'Important', warning: 'Warning', caution: 'Caution' };
const HAS_FS = typeof window.showDirectoryPicker === 'function';

const el = {
  sidebar: $('#sidebar'), resizer: $('#resizer'), tree: $('#tree'), stats: $('#stats'), search: $('#search'),
  folderName: $('#folderName'), folderBar: $('#folderBar'), collapseAll: $('#collapseAllBtn'), expandAll: $('#expandAllBtn'),
  openBtn: $('#openFolderBtn'), refreshBtn: $('#refreshBtn'), newBtn: $('#newFileBtn'),
  main: $('#main'), crumbs: $('#crumbs'), docStats: $('#docStats'), modeSeg: $('#modeSeg'), saveBtn: $('#saveBtn'),
  outlineBtn: $('#outlineBtn'), workspace: $('#workspace'), editor: $('#editor'), previewPane: $('#previewPane'),
  preview: $('#preview'), outline: $('#outline'), progress: $('#progress span'), heroOpen: $('#heroOpenBtn'),
  reopen: $('#reopenBtn'), compat: $('#compatHint'), fallback: $('#fallbackInput'), toast: $('#toast'),
  newDlg: $('#newDlg'), newForm: $('#newForm'), newName: $('#newName'), newWhere: $('#newWhere'), newCancel: $('#newCancel'),
};

const state = {
  rootName: '', rootHandle: null, entries: new Map(), dirs: new Map(), assets: new Map(),
  current: null, mode: localStorage.getItem('mds.mode') || 'read',
  collapsed: new Set(),
  filter: '', renderToken: 0, blobUrls: [], outline: [], savedHandle: null,
  outlineOpen: localStorage.getItem('mds.outline') !== 'off',
};

/* ---------- Helpers ---------- */
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a.name, b.name);
const hashIdx = (s, n) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % n;
const slug = (t) => t.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-');

let toastTimer;
function toast(msg, kind = 'info') {
  el.toast.textContent = msg;
  el.toast.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.toast.className = kind), 2600);
}

function resolvePath(baseDir, rel) {
  const parts = rel.startsWith('/') ? [] : baseDir ? baseDir.split('/') : [];
  for (const seg of rel.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return parts.join('/');
}

const idb = {
  open: () => new Promise((res, rej) => {
    const r = indexedDB.open('md-studio', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }),
  async get(key) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const q = db.transaction('kv').objectStore('kv').get(key);
      q.onsuccess = () => res(q.result);
      q.onerror = () => rej(q.error);
    });
  },
  async set(key, val) {
    const db = await this.open();
    return new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  },
};

const isDirty = () => !!state.current && el.editor.value !== state.current.saved;

/* ---------- Folder loading ---------- */
async function scanDir(handle, prefix, out) {
  for await (const [name, h] of handle.entries()) {
    if (name.startsWith('.') || IGNORE.has(name)) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    if (h.kind === 'directory') {
      out.dirs.set(path, h);
      await scanDir(h, path, out);
    } else if (MD_RE.test(name)) {
      out.entries.set(path, { path, name, dirPath: prefix, handle: h, text: null, saved: '' });
    } else if (ASSET_RE.test(name)) {
      out.assets.set(path, { handle: h });
    }
  }
}

async function loadHandle(handle, { refresh = false } = {}) {
  if (!refresh && isDirty() && !confirm('Discard unsaved changes?')) return;
  const out = { entries: new Map(), dirs: new Map([['', handle]]), assets: new Map() };
  try {
    await scanDir(handle, '', out);
  } catch (err) {
    toast(`Could not read folder: ${err.message}`, 'error');
    return;
  }
  state.rootHandle = handle;
  await applyScan(handle.name, out, refresh);
}

async function loadFileList(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const out = { entries: new Map(), dirs: new Map(), assets: new Map() };
  const rootName = files[0].webkitRelativePath.split('/')[0];
  for (const f of files) {
    const parts = f.webkitRelativePath.split('/').slice(1);
    if (!parts.length || parts.some((p) => p.startsWith('.') || IGNORE.has(p))) continue;
    const path = parts.join('/');
    const name = parts[parts.length - 1];
    const dirPath = parts.slice(0, -1).join('/');
    if (MD_RE.test(name)) out.entries.set(path, { path, name, dirPath, file: f, text: null, saved: '' });
    else if (ASSET_RE.test(name)) out.assets.set(path, { file: f });
  }
  if (isDirty() && !confirm('Discard unsaved changes?')) return;
  state.rootHandle = null;
  await applyScan(rootName, out, false);
}

async function applyScan(rootName, out, refresh) {
  const prev = refresh ? state.current : null;
  const prevDirty = isDirty();
  const prevSaved = prev?.saved;
  state.rootName = rootName;
  state.entries = out.entries;
  state.dirs = out.dirs;
  state.assets = out.assets;
  state.current = null;
  state.collapsed = new Set(JSON.parse(localStorage.getItem(`mds.collapsed:${rootName}`) || '[]'));

  el.folderBar.hidden = false;
  el.folderName.textContent = rootName;
  el.search.disabled = false;
  el.refreshBtn.disabled = !state.rootHandle;
  el.newBtn.disabled = false;
  renderTree();
  preloadTexts();

  if (prev && state.entries.has(prev.path)) {
    if (prevDirty) {
      const e = state.entries.get(prev.path);
      e.saved = prevSaved;
      state.current = e;
      renderTree();
    } else {
      await openEntry(prev.path, { force: true });
    }
    if (refresh) toast('Folder rescanned', 'ok');
    return;
  }
  if (!state.entries.size) {
    setDocState(false);
    el.compat.textContent = `No markdown files found in “${rootName}”.`;
    return;
  }
  const last = localStorage.getItem(`mds.last:${rootName}`);
  const first = last && state.entries.has(last) ? last : orderedFiles()[0]?.path;
  if (first) await openEntry(first, { force: true });
}

async function preloadTexts() {
  const list = [...state.entries.values()];
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const e = list[i++];
      try { if (e.text == null) e.text = await readText(e); } catch { e.text = ''; }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (state.filter) renderTree();
}

async function readText(e) {
  if (e.handle) return (await e.handle.getFile()).text();
  if (e.file) return e.file.text();
  return e.text || '';
}

/* ---------- Tree ---------- */
function buildTree() {
  const root = { name: state.rootName, path: '', dirs: new Map(), files: [] };
  for (const e of state.entries.values()) {
    const parts = e.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const p = parts.slice(0, i + 1).join('/');
      if (!node.dirs.has(parts[i])) node.dirs.set(parts[i], { name: parts[i], path: p, dirs: new Map(), files: [] });
      node = node.dirs.get(parts[i]);
    }
    node.files.push(e);
  }
  return root;
}

function orderedFiles() {
  const out = [];
  (function walk(n) {
    [...n.dirs.values()].sort(byName).forEach(walk);
    out.push(...[...n.files].sort(byName));
  })(buildTree());
  return out;
}

const SVG = {
  chev: '<svg class="chev" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  folderClosed: '<svg class="fo" viewBox="0 0 24 24"><path class="fo-back" d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v1H3z"/><path d="M3 9h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
  folderOpen: '<svg class="fo" viewBox="0 0 24 24"><path class="fo-back" d="M3 6a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v2H3z"/><path d="M5.2 10.5a1.5 1.5 0 0 1 1.45-1.1H22l-2.1 8.2A2 2 0 0 1 17.95 19H5a2 2 0 0 1-1.95-2.45z"/></svg>',
  file: '<svg class="fi" viewBox="0 0 24 24"><path d="M6 2h8l6 6v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm7 1.5V9h5.5z"/></svg>',
};

function matchSet() {
  const q = state.filter.trim().toLowerCase();
  if (!q) return null;
  const set = new Set();
  for (const e of state.entries.values()) {
    if (e.path.toLowerCase().includes(q) || (e.text && e.text.toLowerCase().includes(q))) set.add(e.path);
  }
  return set;
}

function renderTree() {
  const matches = matchSet();
  const frag = document.createDocumentFragment();
  const root = buildTree();

  const count = (n) => n.files.filter((f) => !matches || matches.has(f.path)).length + [...n.dirs.values()].reduce((s, d) => s + count(d), 0);

  const row = (cls, depth, html, title) => {
    const r = document.createElement('div');
    r.className = `row ${cls}`;
    r.style.paddingLeft = `${8 + depth * 14}px`;
    r.innerHTML = html;
    if (title) r.title = title;
    return r;
  };

  (function walk(node, depth) {
    for (const d of [...node.dirs.values()].sort(byName)) {
      const n = count(d);
      if (matches && !n) continue;
      const open = matches ? true : !state.collapsed.has(d.path);
      const r = row(`folder${open ? ' open' : ''}`, depth, `${SVG.chev}<span class="c${hashIdx(d.name, 7)}">${open ? SVG.folderOpen : SVG.folderClosed}</span><span class="name"></span><span class="count">${n}</span>`, d.path);
      $('.name', r).textContent = d.name;
      r.dataset.dir = d.path;
      frag.append(r);
      if (open) walk(d, depth + 1);
    }
    for (const f of [...node.files].sort(byName)) {
      if (matches && !matches.has(f.path)) continue;
      const active = state.current?.path === f.path;
      const r = row(`file${active ? ' active' : ''}`, depth, `<span style="width:12px;flex:none"></span><span class="c${hashIdx(f.name, 7)}">${SVG.file}</span><span class="name"></span>${active && isDirty() ? '<span class="dot" title="Unsaved changes"></span>' : ''}`, f.path);
      $('.name', r).textContent = f.name.replace(MD_RE, '');
      r.dataset.file = f.path;
      frag.append(r);
    }
  })(root, 0);

  el.tree.replaceChildren(frag);
  if (!el.tree.children.length) {
    el.tree.innerHTML = `<div class="tree-empty">${matches ? 'No files match your search.' : state.entries.size ? '' : 'No markdown files here.'}</div>`;
  }
  const folders = new Set([...state.entries.values()].map((e) => e.dirPath).filter(Boolean)).size;
  el.stats.textContent = state.entries.size ? `${state.entries.size} file${state.entries.size === 1 ? '' : 's'} · ${folders} folder${folders === 1 ? '' : 's'}` : '';
}

function persistCollapsed() {
  localStorage.setItem(`mds.collapsed:${state.rootName}`, JSON.stringify([...state.collapsed]));
}

function ancestorsOf(dirPath) {
  const parts = dirPath.split('/').filter(Boolean);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

function setAllCollapsed(collapse) {
  state.collapsed = new Set(collapse ? [...state.entries.values()].flatMap((e) => ancestorsOf(e.dirPath)) : []);
  persistCollapsed();
  renderTree();
}
el.collapseAll.addEventListener('click', () => setAllCollapsed(true));
el.expandAll.addEventListener('click', () => setAllCollapsed(false));

el.tree.addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  if (!row) return;
  if (row.dataset.dir !== undefined) {
    const p = row.dataset.dir;
    state.collapsed.has(p) ? state.collapsed.delete(p) : state.collapsed.add(p);
    persistCollapsed();
    renderTree();
  } else if (row.dataset.file) {
    openEntry(row.dataset.file);
  }
});

el.search.addEventListener('input', () => { state.filter = el.search.value; renderTree(); });

/* ---------- Opening / saving ---------- */
function setDocState(hasDoc) {
  el.main.dataset.state = hasDoc ? 'doc' : 'welcome';
}

async function openEntry(path, { force = false, hash } = {}) {
  const e = state.entries.get(path);
  if (!e) return;
  if (!force && state.current && state.current !== e && isDirty() && !confirm(`Discard unsaved changes to “${state.current.name}”?`)) return;
  let text;
  try { text = await readText(e); } catch (err) { toast(`Cannot read ${e.name}: ${err.message}`, 'error'); return; }
  e.text = text;
  e.saved = text;
  state.current = e;
  el.editor.value = text;
  localStorage.setItem(`mds.last:${state.rootName}`, path);
  setDocState(true);
  applyMode(state.mode);
  updateChrome();
  const hidden = ancestorsOf(e.dirPath).filter((p) => state.collapsed.delete(p));
  if (hidden.length) persistCollapsed();
  renderTree();
  el.tree.querySelector('.row.active')?.scrollIntoView({ block: 'nearest' });
  await render();
  el.previewPane.scrollTop = 0;
  el.editor.scrollTop = 0;
  if (hash) scrollToId(hash);
}

async function ensureWrite(handle) {
  const opts = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  return (await handle.requestPermission(opts)) === 'granted';
}

function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/markdown' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

async function save() {
  const e = state.current;
  if (!e || !isDirty()) return;
  const text = el.editor.value;
  try {
    if (e.handle && (await ensureWrite(e.handle))) {
      const w = await e.handle.createWritable();
      await w.write(text);
      await w.close();
      toast(`Saved ${e.name}`, 'ok');
    } else {
      download(e.name, text);
      toast(`Downloaded ${e.name} (browser can't write to the folder directly)`, 'info');
    }
    e.saved = text;
    e.text = text;
    updateChrome();
    renderTree();
  } catch (err) {
    toast(`Save failed: ${err.message}`, 'error');
  }
}

/* ---------- New file ---------- */
function openNewDialog() {
  const dir = state.current?.dirPath || '';
  el.newWhere.textContent = `in ${state.rootName}${dir ? '/' + dir : ''}`;
  el.newName.value = '';
  el.newDlg.dataset.dir = dir;
  el.newDlg.showModal();
  el.newName.focus();
}

el.newForm.addEventListener('submit', async () => {
  let name = el.newName.value.trim().replace(/[\\/]/g, '-');
  if (!name) return;
  if (!MD_RE.test(name)) name += '.md';
  const dirPath = el.newDlg.dataset.dir || '';
  const path = dirPath ? `${dirPath}/${name}` : name;
  if (state.entries.has(path)) { toast(`${name} already exists`, 'error'); return; }
  const entry = { path, name, dirPath, text: '', saved: '' };
  try {
    const dirHandle = state.dirs.get(dirPath);
    if (dirHandle && (await ensureWrite(dirHandle))) {
      entry.handle = await dirHandle.getFileHandle(name, { create: true });
    }
  } catch (err) {
    toast(`Could not create file: ${err.message}`, 'error');
    return;
  }
  state.entries.set(path, entry);
  state.mode = 'split';
  localStorage.setItem('mds.mode', 'split');
  await openEntry(path, { force: true });
  el.editor.focus();
  toast(entry.handle ? `Created ${name}` : `${name} is in memory — Save will download it`, entry.handle ? 'ok' : 'info');
});
el.newCancel.addEventListener('click', () => el.newDlg.close());
el.newBtn.addEventListener('click', openNewDialog);

/* ---------- Chrome (topbar) ---------- */
function updateChrome() {
  const e = state.current;
  if (!e) return;
  const dirty = isDirty();
  const parts = [state.rootName, ...e.dirPath.split('/').filter(Boolean)];
  el.crumbs.replaceChildren();
  parts.forEach((p) => {
    const s = document.createElement('span');
    s.className = 'seg-c';
    s.textContent = p;
    const sep = document.createElement('span');
    sep.className = 'sep';
    sep.textContent = '›';
    el.crumbs.append(s, sep);
  });
  const cur = document.createElement('span');
  cur.className = 'cur';
  cur.textContent = e.name;
  el.crumbs.append(cur);
  if (dirty) {
    const u = document.createElement('span');
    u.className = 'unsaved';
    u.textContent = 'Unsaved';
    el.crumbs.append(u);
  }
  el.saveBtn.disabled = !dirty;
  document.title = `${dirty ? '● ' : ''}${e.name} — MD Studio`;
}

function applyMode(mode) {
  state.mode = mode;
  localStorage.setItem('mds.mode', mode);
  el.workspace.className = `mode-${mode}`;
  el.modeSeg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.mode === mode));
  el.outline.classList.toggle('collapsed', !state.outlineOpen);
  el.outlineBtn.classList.toggle('on', state.outlineOpen);
  if (mode !== 'read') el.editor.focus({ preventScroll: true });
}

el.modeSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]');
  if (b) applyMode(b.dataset.mode);
});
el.outlineBtn.addEventListener('click', () => {
  state.outlineOpen = !state.outlineOpen;
  localStorage.setItem('mds.outline', state.outlineOpen ? 'on' : 'off');
  applyMode(state.mode);
});
el.saveBtn.addEventListener('click', save);

/* ---------- Rendering ---------- */
function splitFront(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  return m ? { front: m[1], body: text.slice(m[0].length) } : { front: null, body: text };
}

const mermaidCache = new Map();
let mermaidReady = null;
let mermaidSeq = 0;

function loadMermaid() {
  if (mermaidReady) return mermaidReady;
  mermaidReady = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'vendor/mermaid.min.js';
    s.onload = () => {
      window.mermaid.initialize({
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
      resolve(window.mermaid);
    };
    s.onerror = () => { mermaidReady = null; reject(new Error('Could not load Mermaid')); };
    document.head.append(s);
  });
  return mermaidReady;
}

async function renderMermaid(token) {
  const boxes = [...el.preview.querySelectorAll('.mermaid-box')];
  if (!boxes.length) return;
  let mm;
  try { mm = await loadMermaid(); } catch (err) { boxes.forEach((b) => showMermaidError(b, err.message)); return; }
  for (const box of boxes) {
    if (token !== state.renderToken) return;
    const src = box.dataset.src;
    if (mermaidCache.has(src)) { box.innerHTML = mermaidCache.get(src); continue; }
    const id = `mmd${++mermaidSeq}`;
    try {
      const { svg } = await mm.render(id, src);
      mermaidCache.set(src, svg);
      if (token !== state.renderToken) return;
      box.innerHTML = svg;
    } catch (err) {
      document.getElementById(`d${id}`)?.remove();
      showMermaidError(box, (err && err.message) || 'Invalid diagram syntax');
    }
  }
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

function decorate(root) {
  const cur = state.current;

  // headings + outline
  const seen = new Map();
  state.outline = [...root.querySelectorAll('h1,h2,h3,h4,h5,h6')].map((h) => {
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
  root.querySelectorAll('pre > code').forEach((code) => {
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
    wrap.innerHTML = `<div class="code-head"><i></i><i></i><i></i><span class="lang"></span><button class="copy-btn" type="button">Copy</button></div>`;
    $('.lang', wrap).textContent = lang || 'text';
    pre.replaceWith(wrap);
    wrap.append(pre);
    if (lang && window.hljs?.getLanguage(lang)) window.hljs.highlightElement(code);
  });

  // tables
  root.querySelectorAll('table').forEach((t) => {
    const w = document.createElement('div');
    w.className = 'table-wrap';
    t.replaceWith(w);
    w.append(t);
  });

  // callouts
  root.querySelectorAll('blockquote').forEach((bq) => {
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
  root.querySelectorAll('a[href]').forEach((a) => {
    const href = a.getAttribute('href');
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//')) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      return;
    }
    if (href.startsWith('#') || a.classList.contains('anchor')) return;
    const [p, hash] = href.split('#');
    let target = '';
    try { target = resolvePath(cur?.dirPath || '', decodeURIComponent(p)); } catch { /* malformed URI */ }
    if (state.entries.has(target)) {
      a.dataset.open = target;
      if (hash) a.dataset.hash = hash;
      a.classList.add('internal');
    } else {
      a.classList.add('dead');
      a.title = 'File not found in the opened folder';
    }
  });

  // images: defer relative sources until attached (template content is inert)
  root.querySelectorAll('img[src]').forEach((img) => {
    const src = img.getAttribute('src');
    if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(src)) return;
    img.dataset.local = src;
    img.removeAttribute('src');
  });
}

async function resolveImages(token) {
  for (const img of el.preview.querySelectorAll('img[data-local]')) {
    if (token !== state.renderToken) return;
    let path = '';
    try { path = resolvePath(state.current?.dirPath || '', decodeURIComponent(img.dataset.local.split(/[?#]/)[0])); } catch { /* ignore */ }
    const asset = state.assets.get(path);
    if (!asset) { img.classList.add('broken'); continue; }
    try {
      const file = asset.handle ? await asset.handle.getFile() : asset.file;
      const url = URL.createObjectURL(file);
      state.blobUrls.push(url);
      img.src = url;
    } catch { img.classList.add('broken'); }
  }
}

async function render() {
  const token = ++state.renderToken;
  const text = el.editor.value;
  const { front, body } = splitFront(text);
  const html = DOMPurify.sanitize(marked.parse(body, { gfm: true }));
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  if (front !== null) {
    const fm = document.createElement('div');
    fm.className = 'frontmatter';
    fm.textContent = front;
    tpl.content.prepend(fm);
  }
  decorate(tpl.content);

  state.blobUrls.forEach((u) => URL.revokeObjectURL(u));
  state.blobUrls = [];
  const top = el.previewPane.scrollTop;
  el.preview.replaceChildren(tpl.content);
  el.previewPane.scrollTop = top;

  renderOutline();
  const words = (body.trim().match(/\S+/g) || []).length;
  el.docStats.textContent = `${words.toLocaleString()} words · ${Math.max(1, Math.ceil(words / 220))} min read`;
  updateScrollUi();
  resolveImages(token);
  renderMermaid(token);
}

/* ---------- Outline / scrolling ---------- */
function renderOutline() {
  const frag = document.createDocumentFragment();
  const title = document.createElement('div');
  title.className = 'ol-title';
  title.textContent = 'On this page';
  frag.append(title);
  state.outline.filter((h) => h.level <= 4).forEach((h) => {
    const b = document.createElement('button');
    b.className = `ol-item l${h.level}`;
    b.dataset.id = h.id;
    b.textContent = h.text;
    frag.append(b);
  });
  el.outline.replaceChildren(frag);
  updateScrollUi();
}

function scrollToId(id) {
  const target = el.preview.querySelector(`#${CSS.escape(id)}`);
  if (!target) return;
  const top = target.getBoundingClientRect().top - el.previewPane.getBoundingClientRect().top + el.previewPane.scrollTop - 16;
  el.previewPane.scrollTo({ top, behavior: 'smooth' });
}

el.outline.addEventListener('click', (e) => {
  const b = e.target.closest('.ol-item');
  if (b) scrollToId(b.dataset.id);
});

let scrollQueued = false;
function updateScrollUi() {
  if (scrollQueued) return;
  scrollQueued = true;
  requestAnimationFrame(() => {
    scrollQueued = false;
    const p = el.previewPane;
    const max = p.scrollHeight - p.clientHeight;
    el.progress.style.width = `${max > 0 ? Math.min(100, (p.scrollTop / max) * 100) : 0}%`;
    const base = p.getBoundingClientRect().top;
    let active = null;
    for (const h of state.outline) {
      const node = document.getElementById(h.id);
      if (node && node.getBoundingClientRect().top - base <= 90) active = h.id;
    }
    el.outline.querySelectorAll('.ol-item').forEach((b) => b.classList.toggle('active', b.dataset.id === active));
  });
}
el.previewPane.addEventListener('scroll', updateScrollUi, { passive: true });

el.preview.addEventListener('click', (e) => {
  const copy = e.target.closest('.copy-btn');
  if (copy) {
    const code = copy.closest('.codeblock').querySelector('pre').innerText;
    navigator.clipboard.writeText(code).then(() => {
      copy.textContent = 'Copied ✓';
      copy.classList.add('done');
      setTimeout(() => { copy.textContent = 'Copy'; copy.classList.remove('done'); }, 1400);
    }, () => toast('Copy failed', 'error'));
    return;
  }
  const a = e.target.closest('a[href]');
  if (!a || a.target === '_blank') return;
  e.preventDefault();
  const href = a.getAttribute('href');
  if (href.startsWith('#')) {
    try { scrollToId(decodeURIComponent(href.slice(1))); } catch { /* ignore */ }
  } else if (a.dataset.open) {
    openEntry(a.dataset.open, { hash: a.dataset.hash });
  } else {
    toast('That file is not in the opened folder', 'error');
  }
});

/* ---------- Editor ---------- */
let renderTimer;
el.editor.addEventListener('input', () => {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 180);
  const wasDirty = el.saveBtn.disabled === false;
  const nowDirty = isDirty();
  updateChrome();
  if (wasDirty !== nowDirty) renderTree();
});

el.editor.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (e.key === 'Tab' && !mod) {
    e.preventDefault();
    document.execCommand('insertText', false, '  ');
  } else if (mod && (e.key === 'b' || e.key === 'i')) {
    e.preventDefault();
    const m = e.key === 'b' ? '**' : '*';
    const { selectionStart: s, selectionEnd: en, value } = el.editor;
    document.execCommand('insertText', false, `${m}${value.slice(s, en)}${m}`);
    if (s === en) el.editor.setSelectionRange(s + m.length, s + m.length);
  }
});

// Keep editor and preview aligned in split mode
let syncOwner = null;
let syncUntil = 0;
function syncScroll(from, to, owner) {
  return () => {
    if (state.mode !== 'split') return;
    const now = performance.now();
    if (syncOwner && syncOwner !== owner && now < syncUntil) return;
    syncOwner = owner;
    syncUntil = now + 120;
    const ratio = from.scrollTop / (from.scrollHeight - from.clientHeight || 1);
    to.scrollTop = ratio * (to.scrollHeight - to.clientHeight);
  };
}
el.editor.addEventListener('scroll', syncScroll(el.editor, el.previewPane, 'e'), { passive: true });
el.previewPane.addEventListener('scroll', syncScroll(el.previewPane, el.editor, 'p'), { passive: true });

/* ---------- Opening folders ---------- */
async function pickFolder() {
  if (!HAS_FS) { el.fallback.click(); return; }
  try {
    const h = await window.showDirectoryPicker({ id: 'md-studio', mode: 'readwrite' });
    idb.set('root', h).catch(() => {});
    await loadHandle(h);
  } catch (err) {
    if (err.name !== 'AbortError') toast(`${err.message} — try choosing a sub-folder`, 'error');
  }
}
el.openBtn.addEventListener('click', pickFolder);
el.heroOpen.addEventListener('click', pickFolder);
el.fallback.addEventListener('change', () => { loadFileList(el.fallback.files); el.fallback.value = ''; });

el.refreshBtn.addEventListener('click', () => state.rootHandle && loadHandle(state.rootHandle, { refresh: true }));

el.reopen.addEventListener('click', async () => {
  const h = state.savedHandle;
  if (!h) return;
  try {
    let perm = await h.requestPermission({ mode: 'readwrite' });
    if (perm !== 'granted') perm = await h.requestPermission({ mode: 'read' });
    if (perm === 'granted') await loadHandle(h);
    else toast('Permission denied for that folder', 'error');
  } catch (err) { toast(err.message, 'error'); }
});

// Drag & drop a folder (Chromium)
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; document.body.classList.add('dragging'); });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  dragDepth = 0;
  document.body.classList.remove('dragging');
  const pending = [...(e.dataTransfer?.items || [])].map((i) => i.getAsFileSystemHandle?.());
  for (const p of pending) {
    const h = await p;
    if (h?.kind === 'directory') { idb.set('root', h).catch(() => {}); await loadHandle(h); return; }
  }
  toast('Drop a folder (Chrome / Edge) to open it', 'info');
});

/* ---------- Open a document sent by the page that opened this tab (e.g. the local test dashboard) ---------- */
// Only a loopback http origin named in ?from= that is also window.opener may send a document; it is rendered like any other file.
const IMPORT_FROM = (() => {
  const q = new URLSearchParams(location.search);
  if (!window.opener || !q.has('import')) return null;
  try {
    const u = new URL(q.get('from'));
    return u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) ? u.origin : null;
  } catch { return null; }
})();

async function importDocument({ name, text }) {
  let fileName = String(name || 'document.md').replace(/[\\/]/g, '-').slice(0, 120);
  if (!MD_RE.test(fileName)) fileName += '.md';
  if (isDirty() && !confirm('Discard unsaved changes?')) return;
  const out = { entries: new Map([[fileName, { path: fileName, name: fileName, dirPath: '', text, saved: text }]]), dirs: new Map(), assets: new Map() };
  state.rootHandle = null;
  await applyScan('Opened from dashboard', out, false);
}

if (IMPORT_FROM) {
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.origin !== IMPORT_FROM || ev.source !== window.opener || d?.type !== 'mdstudio:open' || typeof d.text !== 'string') return;
    importDocument(d);
  });
  window.opener.postMessage({ type: 'mdstudio:ready' }, IMPORT_FROM);
}

/* ---------- Sidebar resize ---------- */
(function initResizer() {
  const saved = localStorage.getItem('mds.sidebar');
  if (saved) document.documentElement.style.setProperty('--sidebar-w', `${saved}px`);
  el.resizer.addEventListener('pointerdown', (e) => {
    el.resizer.setPointerCapture(e.pointerId);
    el.resizer.classList.add('drag');
    const move = (ev) => {
      const w = Math.max(160, Math.min(window.innerWidth * 0.6, ev.clientX));
      document.documentElement.style.setProperty('--sidebar-w', `${w}px`);
    };
    const up = () => {
      el.resizer.classList.remove('drag');
      el.resizer.removeEventListener('pointermove', move);
      el.resizer.removeEventListener('pointerup', up);
      localStorage.setItem('mds.sidebar', String(Math.round(el.sidebar.getBoundingClientRect().width)));
    };
    el.resizer.addEventListener('pointermove', move);
    el.resizer.addEventListener('pointerup', up);
  });
})();

/* ---------- Shortcuts ---------- */
document.addEventListener('keydown', (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (k === 's') { e.preventDefault(); save(); }
  else if (k === 'k') { e.preventDefault(); if (!el.search.disabled) { el.search.focus(); el.search.select(); } }
  else if (k === 'e' && state.current) {
    e.preventDefault();
    const order = ['read', 'split', 'edit'];
    applyMode(order[(order.indexOf(state.mode) + 1) % order.length]);
  }
});

window.addEventListener('beforeunload', (e) => {
  if (isDirty()) { e.preventDefault(); e.returnValue = ''; }
});

/* ---------- Init ---------- */
(async function init() {
  if (!['read', 'split', 'edit'].includes(state.mode)) state.mode = 'read';
  applyMode(state.mode);
  el.compat.textContent = HAS_FS
    ? 'Tip: changes you save are written straight back to your files.'
    : 'This browser can open folders read-only; “Save” downloads the edited file. Use Chrome or Edge to save in place.';
  if (!HAS_FS) return;
  // an opener is about to send a document: only fall back to the last folder when none arrives
  if (IMPORT_FROM) { setTimeout(() => { if (!state.entries.size) restoreSavedFolder(); }, 4000); return; }
  await restoreSavedFolder();
})();

async function restoreSavedFolder() {
  try {
    const h = await idb.get('root');
    if (!h) return;
    state.savedHandle = h;
    const perm = await h.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') { await loadHandle(h); return; }
    el.reopen.textContent = `Reopen “${h.name}”`;
    el.reopen.hidden = false;
  } catch { /* no saved folder */ }
}
