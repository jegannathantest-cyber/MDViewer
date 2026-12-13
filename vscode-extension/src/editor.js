'use strict';
const vscode = require('vscode');
const { DocView, EDITOR_VIEW_TYPE, sameDoc, localRoots, deliverHash } = require('./docview');

/**
 * MD Studio as the default editor for Markdown files (package.json → contributes.customEditors, priority "default").
 *
 * It is a *custom text editor*: VS Code owns the TextDocument (undo, save, dirty state, Git, other editors), and this
 * view only renders it — so it always shows the current text, including unsaved edits made in a text editor beside it.
 * The Edit button opens that text editor in the group to the right.
 */
class MdStudioEditorProvider {
  /**
   * @param {vscode.Uri} extensionUri
   * @param {(info: object) => void} onRendered
   */
  constructor(extensionUri, onRendered) {
    this.extensionUri = extensionUri;
    this.onRendered = onRendered;
  }

  /**
   * @param {vscode.TextDocument} document
   * @param {vscode.WebviewPanel} webviewPanel
   */
  resolveCustomTextEditor(document, webviewPanel) {
    const { webview } = webviewPanel;
    webview.options = { enableScripts: true, localResourceRoots: localRoots(this.extensionUri, document.uri) };

    const view = new DocView({
      extensionUri: this.extensionUri,
      webview,
      mode: 'editor',
      onRendered: this.onRendered,
      // Links to other Markdown files open in MD Studio too (the default editor), in a new tab.
      openMarkdown: async (target, hash) => {
        deliverHash(target, hash);
        await vscode.commands.executeCommand('vscode.open', target, { viewColumn: vscode.ViewColumn.Active, preserveFocus: false });
      },
    });
    view.doc = document; // rendered once the page reports 'ready'
    view.load();

    const changes = vscode.workspace.onDidChangeTextDocument((e) => {
      if (e.contentChanges.length && sameDoc(e.document, document)) view.schedulePost();
    });
    webviewPanel.onDidDispose(() => { changes.dispose(); view.dispose(); });
  }
}

module.exports = { MdStudioEditorProvider, EDITOR_VIEW_TYPE };
