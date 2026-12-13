'use strict';
const vscode = require('vscode');
const { DocView, sameDoc, isLocal, localRoots, deliverHash } = require('./docview');

const VIEW_TYPE = 'mdStudio.preview';
// Documents the side panel follows when the active editor changes (excludes git diff sides, output panes, ...).
const FOLLOW_SCHEMES = new Set(['file', 'untitled', 'vscode-remote', 'vscode-vfs']);

const isMarkdown = (doc) => doc.languageId === 'markdown';

/**
 * The optional side panel ("MD Studio: Open Preview to the Side"): one panel that follows the active Markdown *text*
 * editor and re-renders while you type. (Markdown files themselves open in MD Studio's editor tab by default — see
 * editor.js — this panel is for people who keep the text editor as the main view.)
 */
class PreviewManager {
  /**
   * @param {vscode.Uri} extensionUri
   * @param {(info: object) => void} onRendered
   */
  constructor(extensionUri, onRendered) {
    this.extensionUri = extensionUri;
    this.onRendered = (info) => { this.lastRendered = info; onRendered(info); };
    /** @type {vscode.WebviewPanel | undefined} */ this.panel = undefined;
    /** @type {DocView | undefined} */ this.view = undefined;
    this.roots = new Map(); // uri string → Uri, for webview.localResourceRoots (only ever grows while the panel lives)
    this.panelDisposables = [];
    this.lastRendered = undefined;

    this.disposables = [
      vscode.window.onDidChangeActiveTextEditor((ed) => this.onActiveEditor(ed)),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.contentChanges.length && this.view && sameDoc(e.document, this.view.doc)) this.view.schedulePost();
      }),
    ];
  }

  get ready() { return !!this.view && this.view.ready; }
  get doc() { return this.view && this.view.doc; }
  openLink(href) { return this.view && this.view.openLink(href); }

  /* ---------- Public API ---------- */

  /**
   * @param {vscode.TextDocument} doc
   * @param {vscode.ViewColumn} column
   * @param {boolean} preserveFocus
   */
  open(doc, column, preserveFocus) {
    this.ensureRoot(doc.uri);
    if (this.panel) {
      this.panel.reveal(undefined, preserveFocus);
    } else {
      const panel = vscode.window.createWebviewPanel(
        VIEW_TYPE, 'MD Studio', { viewColumn: column, preserveFocus }, this.webviewOptions(),
      );
      this.attach(panel);
    }
    this.show(doc);
  }

  /** Restores a panel after a window reload (WebviewPanelSerializer). */
  async adopt(panel, state) {
    if (this.panel) { panel.dispose(); return; }
    let doc;
    if (state && typeof state.docKey === 'string') {
      try { doc = await vscode.workspace.openTextDocument(vscode.Uri.parse(state.docKey)); } catch { /* file is gone */ }
    }
    if (doc) this.ensureRoot(doc.uri);
    panel.webview.options = this.webviewOptions();
    this.attach(panel);
    this.view.doc = doc; // rendered once the page reports 'ready'
    this.updateTitle();
  }

  dispose() {
    this.panel?.dispose();
    this.disposables.forEach((d) => d.dispose());
  }

  /* ---------- Panel lifecycle ---------- */

  webviewOptions() {
    return { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'media'), ...this.roots.values()] };
  }

  // Keeps localResourceRoots stable: a root is only added when no existing root already contains the folder.
  // (Changing webview options reloads the page, so this is avoided for ordinary same-workspace navigation.)
  ensureRoot(uri) {
    if (!isLocal(uri)) return;
    for (const f of vscode.workspace.workspaceFolders || []) this.roots.set(f.uri.toString(), f.uri);
    const dir = vscode.Uri.joinPath(uri, '..');
    const covered = [...this.roots.values()].some((r) => `${dir.toString()}/`.startsWith(`${r.toString()}/`));
    if (covered) return;
    this.roots.set(dir.toString(), dir);
    if (this.panel) this.panel.webview.options = this.webviewOptions();
  }

  attach(panel) {
    this.panel = panel;
    panel.iconPath = vscode.Uri.joinPath(this.extensionUri, 'media', 'icon.svg');
    this.view = new DocView({
      extensionUri: this.extensionUri,
      webview: panel.webview,
      mode: 'panel',
      onRendered: this.onRendered,
      openMarkdown: (target, hash) => this.openMarkdown(target, hash),
    });
    this.view.load();
    this.panelDisposables = [
      panel.onDidDispose(() => {
        this.panelDisposables.forEach((d) => d.dispose());
        this.panelDisposables = [];
        this.view?.dispose();
        this.view = undefined;
        this.panel = undefined;
      }),
    ];
  }

  updateTitle() {
    if (!this.panel) return;
    const name = this.doc ? this.doc.uri.path.split('/').pop() : '';
    this.panel.title = name ? `Preview ${name}` : 'MD Studio';
  }

  /* ---------- Following the editor ---------- */

  onActiveEditor(editor) {
    if (!this.panel || !editor) return;
    const doc = editor.document;
    if (isMarkdown(doc) && FOLLOW_SCHEMES.has(doc.uri.scheme) && !sameDoc(doc, this.doc)) this.show(doc);
  }

  show(doc) {
    this.ensureRoot(doc.uri);
    this.view.setDoc(doc);
    this.updateTitle();
  }

  // A relative link to another .md: open it in the text editor and let the preview follow (like the built-in preview).
  async openMarkdown(target, hash) {
    const doc = await vscode.workspace.openTextDocument(target);
    deliverHash(doc.uri, hash);
    await vscode.window.showTextDocument(doc, { viewColumn: this.editorColumn(), preserveFocus: false });
    if (!sameDoc(doc, this.doc)) this.show(doc); // normally the active-editor event already did this
  }

  editorColumn() {
    const editors = vscode.window.visibleTextEditors;
    return (editors.find((e) => sameDoc(e.document, this.doc)) || vscode.window.activeTextEditor || {}).viewColumn
      || vscode.ViewColumn.One;
  }
}

module.exports = { PreviewManager, VIEW_TYPE, isMarkdown };
