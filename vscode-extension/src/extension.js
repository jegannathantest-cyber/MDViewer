'use strict';
const vscode = require('vscode');
const { PreviewManager, VIEW_TYPE, isMarkdown } = require('./preview');
const { MdStudioEditorProvider } = require('./editor');
const { DocView, EDITOR_VIEW_TYPE, liveViews } = require('./docview');

/**
 * @param {vscode.ExtensionContext} context
 */
function activate(context) {
  const renders = new vscode.EventEmitter();
  const onRendered = (info) => renders.fire(info);
  const manager = new PreviewManager(context.extensionUri, onRendered);

  // Side panel commands (for Markdown opened in the plain text editor).
  async function openPreview(uri, column, preserveFocus) {
    const doc = uri instanceof vscode.Uri
      ? await vscode.workspace.openTextDocument(uri)
      : vscode.window.activeTextEditor?.document;
    if (!doc || !isMarkdown(doc)) {
      vscode.window.showInformationMessage('MD Studio: open a Markdown file first.');
      return;
    }
    manager.open(doc, column, preserveFocus);
  }

  // Re-open the current Markdown file in MD Studio (the way back from the text editor).
  async function openInStudio(uri) {
    const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    if (!target) { vscode.window.showInformationMessage('MD Studio: open a Markdown file first.'); return; }
    await vscode.commands.executeCommand('vscode.openWith', target, EDITOR_VIEW_TYPE);
  }

  context.subscriptions.push(
    renders,
    manager,
    vscode.window.registerCustomEditorProvider(
      EDITOR_VIEW_TYPE,
      new MdStudioEditorProvider(context.extensionUri, onRendered),
      { supportsMultipleEditorsPerDocument: true, webviewOptions: { retainContextWhenHidden: false } },
    ),
    vscode.commands.registerCommand('mdStudio.openEditor', openInStudio),
    vscode.commands.registerCommand('mdStudio.openPreview', (uri) => openPreview(uri, vscode.ViewColumn.Active, false)),
    vscode.commands.registerCommand('mdStudio.openPreviewToSide', (uri) => openPreview(uri, vscode.ViewColumn.Beside, true)),
    vscode.window.registerWebviewPanelSerializer(VIEW_TYPE, {
      deserializeWebviewPanel: (panel, state) => manager.adopt(panel, state),
    }),
    vscode.workspace.onDidChangeConfiguration((e) => DocView.applyConfig(e)),
  );

  // Small surface for integration tests; not part of any public contract.
  return {
    getPreviewState: () => ({
      open: !!manager.panel,
      ready: manager.ready,
      doc: manager.doc?.uri.toString(),
      lastRendered: manager.lastRendered,
    }),
    onDidRender: renders.event,
    liveViews: () => liveViews().map((v) => ({ mode: v.mode, doc: v.doc?.uri.toString(), ready: v.ready })),
    _views: liveViews,
    _manager: manager,
  };
}

function deactivate() {}

module.exports = { activate, deactivate };
