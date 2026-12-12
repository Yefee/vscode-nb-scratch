// @ts-check
(function () {
    // eslint-disable-next-line no-undef
    const vscode = acquireVsCodeApi();
    const logEl = /** @type {HTMLElement} */ (document.getElementById('log'));
    const input = /** @type {HTMLTextAreaElement} */ (document.getElementById('input'));
    const nbname = /** @type {HTMLElement} */ (document.getElementById('nbname'));
    const statusEl = /** @type {HTMLElement} */ (document.getElementById('status'));
    const dot = /** @type {HTMLElement} */ (document.getElementById('dot'));
    const maxEntries = parseInt(document.body.dataset.maxEntries || '200', 10);

    /** @type {Map<number, {el: HTMLElement, out: HTMLElement, stream: null | {name: string, el: HTMLElement, raw: string}}>} */
    const entries = new Map();

    const state = vscode.getState() || { history: [] };
    /** @type {string[]} */
    let history = Array.isArray(state.history) ? state.history : [];
    let histPos = history.length;
    let draft = '';

    /* ---------------- utilities ---------------- */

    function esc(s) {
        return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    }

    const ANSI_COLORS = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'];

    /** Convert text with ANSI SGR escapes into HTML spans. */
    function ansiToHtml(text) {
        let html = '';
        let fg = null, bg = null, bold = false, italic = false, underline = false;
        let open = false;
        const re = /\x1b\[([0-9;]*)m/g;
        let last = 0, m;
        const openSpan = () => {
            const cls = [];
            if (fg) cls.push('ansi-fg-' + fg);
            if (bg) cls.push('ansi-bg-' + bg);
            if (bold) cls.push('ansi-bold');
            if (italic) cls.push('ansi-italic');
            if (underline) cls.push('ansi-underline');
            if (cls.length) { html += '<span class="' + cls.join(' ') + '">'; open = true; }
        };
        const closeSpan = () => { if (open) { html += '</span>'; open = false; } };
        while ((m = re.exec(text))) {
            html += esc(text.slice(last, m.index));
            last = re.lastIndex;
            const codes = m[1] === '' ? [0] : m[1].split(';').map(Number);
            for (let i = 0; i < codes.length; i++) {
                const c = codes[i];
                if (c === 0) { fg = bg = null; bold = italic = underline = false; }
                else if (c === 1) bold = true;
                else if (c === 3) italic = true;
                else if (c === 4) underline = true;
                else if (c === 22) bold = false;
                else if (c === 23) italic = false;
                else if (c === 24) underline = false;
                else if (c >= 30 && c <= 37) fg = ANSI_COLORS[c - 30];
                else if (c >= 90 && c <= 97) fg = 'bright-' + ANSI_COLORS[c - 90];
                else if (c === 39) fg = null;
                else if (c >= 40 && c <= 47) bg = ANSI_COLORS[c - 40];
                else if (c >= 100 && c <= 107) bg = 'bright-' + ANSI_COLORS[c - 100];
                else if (c === 49) bg = null;
                else if ((c === 38 || c === 48) && codes[i + 1] === 5) i += 2; // 256-colour: ignore
                else if ((c === 38 || c === 48) && codes[i + 1] === 2) i += 4; // truecolour: ignore
            }
            closeSpan();
            openSpan();
        }
        html += esc(text.slice(last));
        closeSpan();
        // strip any other escape sequences (cursor movement etc.)
        return html.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    }

    /** Apply carriage returns the way a terminal would (for tqdm-style progress bars). */
    function applyCR(text) {
        return text
            .split('\n')
            .map((line) => {
                if (line.indexOf('\r') < 0) return line;
                const parts = line.split('\r');
                // keep the last non-empty segment
                for (let i = parts.length - 1; i >= 0; i--) if (parts[i] !== '') return parts[i];
                return '';
            })
            .join('\n');
    }

    function nearBottom() {
        return logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 60;
    }

    function scrollIfNeeded(was) {
        if (was) logEl.scrollTop = logEl.scrollHeight;
    }

    function removeHint() {
        const h = logEl.querySelector('.hint');
        if (h) h.remove();
    }

    function trim() {
        const all = logEl.querySelectorAll('.entry, .notice');
        const extra = all.length - maxEntries;
        for (let i = 0; i < extra; i++) {
            const el = /** @type {HTMLElement} */ (all[i]);
            const id = Number(el.dataset.id);
            if (id) entries.delete(id);
            el.remove();
        }
    }

    /* ---------------- rendering ---------------- */

    function begin(id, code) {
        removeHint();
        const el = document.createElement('div');
        el.className = 'entry running';
        el.dataset.id = String(id);
        const codeEl = document.createElement('pre');
        codeEl.className = 'code';
        codeEl.textContent = code;
        codeEl.title = 'Click to copy into the input box';
        codeEl.addEventListener('click', () => {
            input.value = code;
            autosize();
            input.focus();
        });
        const out = document.createElement('div');
        out.className = 'out';
        el.appendChild(codeEl);
        el.appendChild(out);
        logEl.appendChild(el);
        entries.set(id, { el, out, stream: null });
        trim();
        logEl.scrollTop = logEl.scrollHeight;
    }

    function output(msg) {
        const e = entries.get(msg.id);
        if (!e) return;
        const was = nearBottom();
        if (msg.kind === 'stream') {
            if (e.stream && e.stream.name === msg.stream) {
                e.stream.raw += msg.data;
            } else {
                const pre = document.createElement('pre');
                pre.className = 'stream ' + msg.stream;
                e.out.appendChild(pre);
                e.stream = { name: msg.stream, el: pre, raw: msg.data };
            }
            e.stream.el.innerHTML = ansiToHtml(applyCR(e.stream.raw));
            scrollIfNeeded(was);
            return;
        }
        e.stream = null;
        let node;
        switch (msg.kind) {
            case 'error': {
                node = document.createElement('pre');
                node.className = 'error';
                node.innerHTML = ansiToHtml(msg.data);
                break;
            }
            case 'image': {
                node = document.createElement('div');
                node.className = 'image';
                const img = document.createElement('img');
                img.src = 'data:' + msg.mime + ';base64,' + msg.data;
                node.appendChild(img);
                break;
            }
            case 'svg': {
                node = document.createElement('div');
                node.className = 'image svg';
                const img = document.createElement('img');
                img.src = 'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(msg.data)));
                node.appendChild(img);
                break;
            }
            case 'html': {
                node = document.createElement('div');
                node.className = 'html';
                node.innerHTML = msg.data;
                break;
            }
            default: {
                node = document.createElement('pre');
                node.className = 'text';
                node.innerHTML = ansiToHtml(msg.data);
            }
        }
        e.out.appendChild(node);
        scrollIfNeeded(was);
    }

    function end(id, status) {
        const e = entries.get(id);
        if (!e) return;
        e.el.classList.remove('running');
        e.el.classList.add(status);
        if (status === 'cancelled') {
            const n = document.createElement('div');
            n.className = 'cancelled-note';
            n.textContent = 'interrupted';
            e.out.appendChild(n);
        }
    }

    function notice(text) {
        removeHint();
        const n = document.createElement('div');
        n.className = 'notice';
        n.textContent = text;
        logEl.appendChild(n);
        logEl.scrollTop = logEl.scrollHeight;
    }

    function setStatus(s) {
        statusEl.textContent = s ? s : '';
        dot.className = 'dot ' + (s || '').replace(/\s+/g, '-');
    }

    /* ---------------- input box ---------------- */

    function autosize() {
        input.style.height = 'auto';
        input.style.height = Math.min(input.scrollHeight, 240) + 'px';
    }

    /** IPython-ish: does the code look unfinished? */
    function incomplete(code) {
        const lines = code.split('\n');
        const lastLine = lines[lines.length - 1];
        if (/[:\\,]\s*$/.test(lastLine) && !/^\s*#/.test(lastLine)) return true;
        let depth = 0, q = null;
        for (let i = 0; i < code.length; i++) {
            const ch = code[i];
            if (q) {
                if (ch === '\\') { i++; continue; }
                if (ch === q) q = null;
                continue;
            }
            if (ch === '#') { while (i < code.length && code[i] !== '\n') i++; continue; }
            if (ch === '"' || ch === "'") { q = ch; continue; }
            if ('([{'.includes(ch)) depth++;
            else if (')]}'.includes(ch)) depth--;
        }
        if (depth > 0) return true;
        // multi-line block typed in: require an empty final line to run
        if (lines.length > 1 && /^\s+\S/.test(lastLine)) return true;
        return false;
    }

    function submit() {
        const code = input.value.replace(/\s+$/, '');
        if (!code.trim()) return;
        if (history[history.length - 1] !== code) history.push(code);
        if (history.length > 500) history = history.slice(-500);
        histPos = history.length;
        draft = '';
        vscode.setState({ history });
        vscode.postMessage({ type: 'run', code });
        input.value = '';
        autosize();
    }

    input.addEventListener('input', autosize);
    input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
            if (ev.ctrlKey || ev.metaKey) { ev.preventDefault(); submit(); return; }
            if (ev.shiftKey) return; // newline
            const atEnd = input.selectionStart === input.value.length;
            if (atEnd && incomplete(input.value)) {
                // newline with auto-indent
                ev.preventDefault();
                const lines = input.value.split('\n');
                const lastLine = lines[lines.length - 1];
                let indent = (lastLine.match(/^\s*/) || [''])[0];
                if (/:\s*$/.test(lastLine)) indent += '    ';
                input.value += '\n' + indent;
                autosize();
                return;
            }
            ev.preventDefault();
            submit();
            return;
        }
        if (ev.key === 'ArrowUp' && !input.value.slice(0, input.selectionStart).includes('\n')) {
            if (histPos > 0) {
                if (histPos === history.length) draft = input.value;
                histPos--;
                input.value = history[histPos];
                autosize();
                ev.preventDefault();
            }
            return;
        }
        if (ev.key === 'ArrowDown' && !input.value.slice(input.selectionEnd).includes('\n')) {
            if (histPos < history.length) {
                histPos++;
                input.value = histPos === history.length ? draft : history[histPos];
                autosize();
                ev.preventDefault();
            }
            return;
        }
        if (ev.key === 'c' && ev.ctrlKey && input.selectionStart === input.selectionEnd) {
            vscode.postMessage({ type: 'interrupt' });
        }
        if (ev.key === 'l' && ev.ctrlKey) {
            ev.preventDefault();
            clearLog();
        }
    });

    function clearLog() {
        logEl.innerHTML = '';
        entries.clear();
    }

    document.getElementById('btn-clear')?.addEventListener('click', clearLog);
    document.getElementById('btn-stop')?.addEventListener('click', () => vscode.postMessage({ type: 'interrupt' }));
    nbname.addEventListener('click', () => vscode.postMessage({ type: 'reattach' }));

    window.addEventListener('message', (event) => {
        const msg = event.data;
        switch (msg.type) {
            case 'attach':
                nbname.textContent = msg.name || 'not attached';
                nbname.title = msg.name ? 'Kernel of ' + msg.name + ' (click to refresh)' : '';
                setStatus(msg.status);
                break;
            case 'status':
                setStatus(msg.status);
                break;
            case 'begin':
                begin(msg.id, msg.code);
                break;
            case 'output':
                output(msg);
                break;
            case 'end':
                end(msg.id, msg.status);
                break;
            case 'notice':
                notice(msg.text);
                break;
            case 'clear':
                clearLog();
                break;
        }
    });

    autosize();
    vscode.postMessage({ type: 'ready' });
})();
