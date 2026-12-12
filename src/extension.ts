import * as vscode from 'vscode';
import type { Jupyter, Kernel, Output } from '@vscode/jupyter-extension';

const JUPYTER_EXT_ID = 'ms-toolsai.jupyter';

type OutMsg =
    | { kind: 'stream'; stream: 'stdout' | 'stderr'; data: string }
    | { kind: 'error'; data: string }
    | { kind: 'html'; data: string }
    | { kind: 'image'; mime: string; data: string }
    | { kind: 'svg'; data: string }
    | { kind: 'text'; data: string };

let panel: ScratchPanel | undefined;
let log: vscode.OutputChannel;

export function activate(context: vscode.ExtensionContext) {
    log = vscode.window.createOutputChannel('NB Scratch');
    context.subscriptions.push(
        log,
        vscode.commands.registerCommand('nbScratch.runSelection', () => runFromEditor(context, 'selection')),
        vscode.commands.registerCommand('nbScratch.runCell', () => runFromEditor(context, 'cell')),
        vscode.commands.registerCommand('nbScratch.openConsole', async () => {
            const nb = currentNotebook();
            const p = ScratchPanel.show(context);
            if (nb) await p.attach(nb);
        }),
        vscode.commands.registerCommand('nbScratch.clear', () => panel?.clear()),
        vscode.commands.registerCommand('nbScratch.interrupt', () => panel?.interrupt())
    );
}

export function deactivate() {
    panel?.dispose();
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function notebookForDocument(doc: vscode.TextDocument): vscode.NotebookDocument | undefined {
    if (doc.uri.scheme !== 'vscode-notebook-cell') return undefined;
    return vscode.workspace.notebookDocuments.find((nb) => nb.getCells().some((c) => c.document === doc));
}

function currentNotebook(): vscode.NotebookDocument | undefined {
    const ed = vscode.window.activeTextEditor;
    if (ed) {
        const nb = notebookForDocument(ed.document);
        if (nb) return nb;
    }
    return vscode.window.activeNotebookEditor?.notebook;
}

/** Remove common leading indentation (like textwrap.dedent). */
function dedent(text: string): string {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    let min = Infinity;
    for (const l of lines) {
        if (!l.trim()) continue;
        const m = l.match(/^[ \t]*/)![0].length;
        min = Math.min(min, m);
    }
    if (!isFinite(min) || min === 0) return lines.join('\n');
    return lines.map((l) => (l.trim() ? l.slice(min) : '')).join('\n');
}

function getCode(editor: vscode.TextEditor, mode: 'selection' | 'cell'): { code: string; wasLine: boolean } {
    const doc = editor.document;
    if (mode === 'cell') return { code: doc.getText(), wasLine: false };

    const sel = editor.selection;
    if (sel.isEmpty) {
        return { code: doc.lineAt(sel.active.line).text.trim(), wasLine: true };
    }
    let text = doc.getText(sel);
    // If the selection spans several lines and starts after leading whitespace,
    // put that whitespace back so dedent() works correctly.
    if (sel.start.line !== sel.end.line) {
        const prefix = doc.lineAt(sel.start.line).text.slice(0, sel.start.character);
        if (/^[ \t]*$/.test(prefix)) text = prefix + text;
    }
    return { code: dedent(text).replace(/\s+$/, ''), wasLine: false };
}

function advanceCursor(editor: vscode.TextEditor) {
    const doc = editor.document;
    let line = editor.selection.active.line + 1;
    while (line < doc.lineCount && !doc.lineAt(line).text.trim()) line++;
    if (line >= doc.lineCount) line = doc.lineCount - 1;
    const pos = new vscode.Position(line, doc.lineAt(line).firstNonWhitespaceCharacterIndex);
    editor.selection = new vscode.Selection(pos, pos);
    editor.revealRange(new vscode.Range(pos, pos));
}

async function runFromEditor(context: vscode.ExtensionContext, mode: 'selection' | 'cell') {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
        vscode.window.showInformationMessage('NB Scratch: put the cursor in a notebook cell first.');
        return;
    }
    let nb = notebookForDocument(editor.document);
    // Outside a notebook (e.g. a .py file): send to the notebook the console is attached to.
    if (!nb && panel?.notebook && !panel.notebook.isClosed) nb = panel.notebook;
    if (!nb) {
        vscode.window.showInformationMessage(
            'NB Scratch: run this from a notebook cell (or open the Scratch console for a notebook first).'
        );
        return;
    }
    const { code, wasLine } = getCode(editor, mode);
    if (!code.trim()) {
        if (wasLine) advanceCursor(editor);
        return;
    }
    const cfg = vscode.workspace.getConfiguration('nbScratch');
    const p = ScratchPanel.show(context, true);
    const ok = await p.attach(nb);
    if (!ok) return;
    if (wasLine && cfg.get<boolean>('advanceCursorAfterLine', true)) advanceCursor(editor);
    void p.run(code);
}

async function getJupyter(): Promise<Jupyter | undefined> {
    const ext = vscode.extensions.getExtension<Jupyter>(JUPYTER_EXT_ID);
    if (!ext) {
        vscode.window.showErrorMessage('NB Scratch needs the Jupyter extension (ms-toolsai.jupyter).');
        return undefined;
    }
    if (!ext.isActive) await ext.activate();
    return ext.exports;
}

function decode(data: Uint8Array): string {
    return new TextDecoder('utf-8').decode(data);
}

function toBase64Image(data: Uint8Array): string {
    // VS Code usually hands images over as raw bytes; some paths deliver base64 text.
    const isPng = data.length > 4 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47;
    const isJpg = data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
    const isGif = data.length > 3 && data[0] === 0x47 && data[1] === 0x49 && data[2] === 0x46;
    if (isPng || isJpg || isGif) return Buffer.from(data).toString('base64');
    return decode(data).replace(/\s+/g, '');
}

function convertOutput(out: Output): OutMsg[] {
    const items = out.items;
    const res: OutMsg[] = [];

    const err = items.find((i) => i.mime === 'application/vnd.code.notebook.error');
    if (err) {
        let text = decode(err.data);
        try {
            const e = JSON.parse(text);
            text = e.stack || `${e.name}: ${e.message}`;
        } catch {
            /* keep raw */
        }
        res.push({ kind: 'error', data: text });
        return res;
    }

    const streams = items.filter((i) => /stdout|stderr/.test(i.mime));
    if (streams.length) {
        for (const s of streams) {
            res.push({ kind: 'stream', stream: s.mime.includes('stderr') ? 'stderr' : 'stdout', data: decode(s.data) });
        }
        return res;
    }

    const by = (m: string) => items.find((i) => i.mime === m);
    const png = by('image/png') || by('image/jpeg') || by('image/gif');
    if (png) {
        res.push({ kind: 'image', mime: png.mime, data: toBase64Image(png.data) });
        return res;
    }
    const svg = by('image/svg+xml');
    if (svg) return [{ kind: 'svg', data: decode(svg.data) }];
    const html = by('text/html');
    if (html) return [{ kind: 'html', data: decode(html.data) }];
    const plain = by('text/plain') || by('text/markdown') || by('text/latex');
    if (plain) return [{ kind: 'text', data: decode(plain.data) }];
    const json = by('application/json');
    if (json) {
        let t = decode(json.data);
        try {
            t = JSON.stringify(JSON.parse(t), null, 2);
        } catch {
            /* ignore */
        }
        return [{ kind: 'text', data: t }];
    }
    if (items.some((i) => i.mime.includes('widget'))) {
        return [{ kind: 'text', data: '[ipywidget output is not supported in the scratch console]' }];
    }
    if (items.length) return [{ kind: 'text', data: `[unsupported output: ${items.map((i) => i.mime).join(', ')}]` }];
    return res;
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

class ScratchPanel {
    private static readonly viewType = 'nbScratch.console';
    private readonly webPanel: vscode.WebviewPanel;
    private readonly disposables: vscode.Disposable[] = [];
    notebook: vscode.NotebookDocument | undefined;
    private kernel: Kernel | undefined;
    private kernelSub: vscode.Disposable | undefined;
    private running = new Map<number, vscode.CancellationTokenSource>();
    private nextId = 1;
    private ready: Promise<void>;
    private resolveReady!: () => void;

    static show(context: vscode.ExtensionContext, preserveFocus = false): ScratchPanel {
        const cfg = vscode.workspace.getConfiguration('nbScratch');
        const column =
            cfg.get<string>('panelLocation', 'beside') === 'active' ? vscode.ViewColumn.Active : vscode.ViewColumn.Beside;
        if (panel) {
            if (!panel.webPanel.visible) panel.webPanel.reveal(undefined, preserveFocus);
            return panel;
        }
        panel = new ScratchPanel(context, column, preserveFocus);
        return panel;
    }

    private constructor(private readonly context: vscode.ExtensionContext, column: vscode.ViewColumn, preserveFocus: boolean) {
        this.ready = new Promise((r) => (this.resolveReady = r));
        const media = vscode.Uri.joinPath(context.extensionUri, 'media');
        this.webPanel = vscode.window.createWebviewPanel(
            ScratchPanel.viewType,
            'Scratch',
            { viewColumn: column, preserveFocus },
            { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] }
        );
        this.webPanel.webview.html = this.html(media);
        this.webPanel.onDidDispose(() => this.dispose(), null, this.disposables);
        this.webPanel.webview.onDidReceiveMessage((m) => this.onMessage(m), null, this.disposables);
        vscode.workspace.onDidCloseNotebookDocument(
            (nb) => {
                if (nb === this.notebook) {
                    this.notebook = undefined;
                    this.setKernel(undefined);
                    void vscode.commands.executeCommand('setContext', 'nbScratch.attached', false);
                    this.post({ type: 'attach', name: null, status: 'detached' });
                }
            },
            null,
            this.disposables
        );
    }

    private post(msg: unknown) {
        void this.ready.then(() => this.webPanel.webview.postMessage(msg));
    }

    private setKernel(k: Kernel | undefined) {
        this.kernelSub?.dispose();
        this.kernel = k;
        if (k) {
            this.kernelSub = k.onDidChangeStatus((s) => this.post({ type: 'status', status: s }));
            this.post({ type: 'status', status: k.status });
        }
    }

    /** Bind the console to a notebook's running kernel. Returns false if no kernel is available. */
    async attach(nb: vscode.NotebookDocument): Promise<boolean> {
        const name = nb.uri.path.split('/').pop() || nb.uri.toString();
        const jupyter = await getJupyter();
        if (!jupyter) return false;
        let k: Kernel | undefined;
        try {
            k = await jupyter.kernels.getKernel(nb.uri);
        } catch (e) {
            log.appendLine(`getKernel failed: ${e}`);
        }
        this.notebook = nb;
        if (!k) {
            this.setKernel(undefined);
            this.post({ type: 'attach', name, status: 'no kernel' });
            vscode.window.showWarningMessage(
                `NB Scratch: no running kernel for ${name}. Run any cell in the notebook first ` +
                    `(and click "Allow" if VS Code asks whether NB Scratch may access Jupyter kernels).`
            );
            return false;
        }
        if (k !== this.kernel) this.setKernel(k);
        void vscode.commands.executeCommand('setContext', 'nbScratch.attached', true);
        this.post({ type: 'attach', name, status: k.status, language: k.language });
        return true;
    }

    async run(code: string) {
        if (!this.notebook) {
            this.post({ type: 'notice', text: 'Not attached to a notebook. Run a selection from a notebook cell first.' });
            return;
        }
        // Re-resolve the kernel each time: it may have been restarted or switched.
        const ok = await this.attach(this.notebook);
        if (!ok || !this.kernel) return;
        const id = this.nextId++;
        const cts = new vscode.CancellationTokenSource();
        this.running.set(id, cts);
        this.post({ type: 'begin', id, code });
        let status: 'ok' | 'error' | 'cancelled' = 'ok';
        try {
            for await (const out of this.kernel.executeCode(code, cts.token)) {
                for (const m of convertOutput(out)) {
                    if (m.kind === 'error') status = 'error';
                    this.post({ type: 'output', id, ...m });
                }
            }
            if (cts.token.isCancellationRequested) status = 'cancelled';
        } catch (e: any) {
            if (cts.token.isCancellationRequested || e?.name === 'Canceled') {
                status = 'cancelled';
            } else {
                status = 'error';
                this.post({ type: 'output', id, kind: 'error', data: String(e?.message ?? e) });
                log.appendLine(`executeCode failed: ${e?.stack ?? e}`);
            }
        } finally {
            this.running.delete(id);
            cts.dispose();
            this.post({ type: 'end', id, status });
        }
    }

    interrupt() {
        for (const cts of this.running.values()) cts.cancel();
    }

    clear() {
        this.post({ type: 'clear' });
    }

    private onMessage(m: any) {
        switch (m?.type) {
            case 'ready':
                this.resolveReady();
                break;
            case 'run':
                if (typeof m.code === 'string' && m.code.trim()) void this.run(m.code);
                break;
            case 'interrupt':
                this.interrupt();
                break;
            case 'reattach': {
                const nb = this.notebook ?? currentNotebook();
                if (nb) void this.attach(nb);
                break;
            }
        }
    }

    private html(media: vscode.Uri): string {
        const w = this.webPanel.webview;
        const nonce = Array.from({ length: 32 }, () => Math.floor(Math.random() * 36).toString(36)).join('');
        const css = w.asWebviewUri(vscode.Uri.joinPath(media, 'panel.css'));
        const js = w.asWebviewUri(vscode.Uri.joinPath(media, 'panel.js'));
        const cfg = vscode.workspace.getConfiguration('nbScratch');
        const maxEntries = cfg.get<number>('maxHistoryEntries', 200);
        return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${w.cspSource} data: https:; style-src ${w.cspSource} 'unsafe-inline'; font-src ${w.cspSource} data:; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${css}">
<title>Scratch</title>
</head>
<body data-max-entries="${maxEntries}">
<header id="bar">
  <span id="dot" class="dot"></span>
  <span id="nbname">not attached</span>
  <span id="status"></span>
  <span class="spacer"></span>
  <button id="btn-stop" title="Interrupt running scratch code">■ Stop</button>
  <button id="btn-clear" title="Clear console">Clear</button>
</header>
<main id="log"><div class="hint">Select code in a notebook cell and press <kbd>${process.platform === 'darwin' ? '⇧⌥↩' : 'Shift+Alt+Enter'}</kbd> (no selection = current line). Output appears here and is never written into the notebook. You can also type below.</div></main>
<footer id="inputbar">
  <span class="prompt">›</span>
  <textarea id="input" rows="1" spellcheck="false" placeholder="Run code in the notebook's kernel — Enter to run, Shift+Enter for newline"></textarea>
</footer>
<script nonce="${nonce}" src="${js}"></script>
</body>
</html>`;
    }

    private disposed = false;
    dispose() {
        if (this.disposed) return;
        this.disposed = true;
        this.interrupt();
        this.webPanel.dispose();
        this.kernelSub?.dispose();
        while (this.disposables.length) this.disposables.pop()?.dispose();
        if (panel === this) panel = undefined;
        void vscode.commands.executeCommand('setContext', 'nbScratch.attached', false);
    }
}
