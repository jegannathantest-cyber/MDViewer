'use strict';
const crypto = require('crypto');
const vscode = require('vscode');
const { buildHtml } = require('./html');

const EDITOR_VIEW_TYPE = 'mdStudio.editor';
const MD_FILE_RE = /\.(md|markdown|mdown|mkd)$/i;
// Schemes whose documents live in a real folder (so relative images/links can be resolved).
const LOCAL_SCHEMES = new Set(['file', 'vscode-remote', 'vscode-vfs']);
const UPDATE_DELAY_MS = 120;
const HASH_TTL_MS = 5000;

const sameDoc = (a, b) => !!a && !!b && a.uri.toString() === b.uri.toString();
const config = () => vscode.workspace.getConfiguration('mdStudio');
const isLocal = (uri) => LOCAL_SCHEMES.has(uri.scheme);

/** Every DocView that currently exists (panel + editors), so settings changes and anchors can reach all of them. */
const live = new Set();

// "#anchor" of a link whose target document is about to be shown: uri string → { hash, at }.
const pendingHashes = new Map();

function takeHash(uri) {
  const key = uri.toString();
  const entry = pendingHashes.get(key);
  pendingHashes.delete(key);
  return entry && Date.now() - entry.at < HASH_TTL_MS ? entry.hash : undefined;
}

/** Scroll an already-visible view of `uri` to `hash`, or remember it for the view that is about to open. */
function deliverHash(uri, hash) {
  if (!hash) return;
  const key = uri.toString();
  let delivered = false;
  for (const v of live) if (v.doc && v.doc.uri.toString() === key && v.postScroll(hash)) delivered = true;
  if (!delivered) pendingHashes.set(key, { hash, at: Date.now() });
}

/** webview.localResourceRoots: extension media + workspace folders (+ the document's own folder when outside them). */
function localRoots(extensionUri, uri) {
  const roots = [vscode.Uri.joinPath(extensionUri, 'media'), ...(vscode.workspace.workspaceFolders || []).map((f) => f.uri)];
  if (uri && isLocal(uri)) {
    const dir = vscode.Uri.joinPath(uri, '..');
    const covered = roots.slice(1).some((r) => `${dir.toString()}/`.startsWith(`${r.toString()}/`));
    if (!covered) roots.push(dir);
  }
  return roots;
}

/**
 * Renders one document into one webview and handles everything that webview sends back.
 * Used for the editor tab ('editor' mode, has an Edit button) and for the side panel that follows the active text
 * editor ('panel' mode). All Markdown rendering happens in the webview (media/webview.js → core/md-core.js).
 */
class DocView {
  /**
   * @param {object} o
   * @param {vscode.Uri} o.extensionUri
   * @param {vscode.Webview} o.webview
   * @param {'editor'|'panel'} o.mode
   * @param {(info: {uri?: string, words: number, minutes: number}) => void} [o.onRendered]
   * @param {(target: vscode.Uri, hash?: string) => Thenable<void>|void} o.openMarkdown  how a link to another .md opens
   */
  constructor(o) {
    this.extensionUri = o.extensionUri;
    this.webview = o.webview;
    this.mode = o.mode;
    this.onRendered = o.onRendered || (() => {});
    this.openMarkdown = o.openMarkdown;
    /** @type {vscode.TextDocument | undefined} */ this.doc = undefined;
    this.ready = false;
    this.timer = undefined;
    this.subscription = this.webview.onDidReceiveMessage((m) => this.onMessage(m));
    live.add(this);
  }

  /** (Re)loads the webview page; the page announces itself with 'ready', which triggers the first render. */
  load() {
    this.ready = false;
    this.webview.html = buildHtml({
      cspSource: this.webview.cspSource,
      nonce: crypto.randomBytes(16).toString('hex'),
      asset: (...p) => this.webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', ...p)).toString(),
      allowRemoteImages: config().get('allowRemoteImages', true),
      mode: this.mode,
    });
  }

  setDoc(doc) {
    const changed = !sameDoc(doc, this.doc);
    this.doc = doc;
    this.post(changed);
  }

  schedulePost() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.post(false), UPDATE_DELAY_MS);
  }

  crumbs(doc) {
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    if (!folder) return [doc.uri.path.split('/').pop()];
    return [folder.name, ...doc.uri.path.slice(folder.uri.path.length).split('/').filter(Boolean)];
  }

  post(docChanged) {
    if (!this.ready) return;
    if (!this.doc) { this.webview.postMessage({ type: 'empty' }); return; }
    const doc = this.doc;
    const asDir = (u) => `${this.webview.asWebviewUri(u).toString().replace(/\/+$/, '')}/`;
    const dir = vscode.Uri.joinPath(doc.uri, '..');
    const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
    this.webview.postMessage({
      type: 'render',
      docKey: doc.uri.toString(),
      crumbs: this.crumbs(doc),
      text: doc.getText(),
      baseUri: isLocal(doc.uri) ? asDir(dir) : undefined,
      rootUri: isLocal(doc.uri) ? asDir(folder ? folder.uri : dir) : undefined,
      docChanged,
      hash: takeHash(doc.uri),
      showOutline: config().get('showOutline', true),
    });
  }

  postScroll(hash) {
    if (!this.ready) return false;
    this.webview.postMessage({ type: 'scrollTo', hash });
    return true;
  }

  /* ---------- Messages from the webview ---------- */

  onMessage(m) {
    switch (m && m.type) {
      case 'ready':
        this.ready = true;
        this.post(true);
        break;
      case 'rendered':
        this.onRendered({ uri: this.doc?.uri.toString(), words: m.words, minutes: m.minutes });
        break;
      case 'openLink':
        if (typeof m.href === 'string') this.openLink(m.href);
        break;
      case 'edit':
        if (this.mode === 'editor') this.openSource();
        break;
      case 'notify':
        if (typeof m.message === 'string') {
          (m.kind === 'error' ? vscode.window.showErrorMessage : vscode.window.showInformationMessage)(`MD Studio: ${m.message}`);
        }
        break;
      default: break;
    }
  }

  /** "Edit": the normal VS Code text editor opens beside this view; edits show up here live (it's the same document). */
  openSource() {
    if (!this.doc) return;
    return vscode.commands.executeCommand('vscode.openWith', this.doc.uri, 'default', {
      viewColumn: vscode.ViewColumn.Beside, preserveFocus: false,
    });
  }

  async openLink(href) {
    if (!this.doc) return;
    const at = href.indexOf('#');
    const hash = at >= 0 ? href.slice(at + 1) : undefined;
    let rel = (at >= 0 ? href.slice(0, at) : href).split('?')[0];
    try { rel = decodeURIComponent(rel); } catch { /* keep raw */ }
    if (!rel) return;

    const dir = vscode.Uri.joinPath(this.doc.uri, '..');
    const folder = vscode.workspace.getWorkspaceFolder(this.doc.uri);
    const target = vscode.Uri.joinPath(rel.startsWith('/') ? (folder ? folder.uri : dir) : dir, rel);

    let stat;
    try { stat = await vscode.workspace.fs.stat(target); } catch {
      vscode.window.showWarningMessage(`MD Studio: file not found — ${rel}`);
      return;
    }
    if (stat.type & vscode.FileType.Directory) {
      vscode.commands.executeCommand('revealInExplorer', target);
    } else if (MD_FILE_RE.test(target.path)) {
      await this.openMarkdown(target, hash);
    } else {
      vscode.commands.executeCommand('vscode.open', target);
    }
  }

  dispose() {
    clearTimeout(this.timer);
    this.subscription.dispose();
    live.delete(this);
  }

  /** Settings that affect every open view. */
  static applyConfig(e) {
    for (const v of live) {
      if (e.affectsConfiguration('mdStudio.allowRemoteImages')) v.load(); // CSP changes → reload; 'ready' re-renders
      else if (e.affectsConfiguration('mdStudio.showOutline')) {
        v.webview.postMessage({ type: 'settings', showOutline: config().get('showOutline', true) });
      }
    }
  }
}

module.exports = {
  DocView, EDITOR_VIEW_TYPE, MD_FILE_RE, LOCAL_SCHEMES, sameDoc, isLocal, localRoots, deliverHash, liveViews: () => [...live],
  UPDATE_DELAY_MS,
};
