/*
 * D-Harness agent UI: pure helpers (unit-tested with `node --test app/src/test/js/*.test.js`),
 * the chip stylesheet, and the status bar with Stop / Resume controls.
 * All text from the model or from tools is written with textContent, never as HTML.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.__DH_UI__ = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DETAIL_MAX = 4000;

  /**
   * True when meaningful text follows the last tool call. A real call ends the reply (the model then
   * waits for the result); a call followed by prose is usually an example, so it must not auto-run.
   */
  function hasTrailingProse(raw) {
    var text = String(raw == null ? '' : raw);
    var close = /<\s*\/\s*(?:[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*)?(?:antml:)?(?:function_calls|tool_calls|calls|invoke)\s*>/gi;
    var end = -1, m;
    while ((m = close.exec(text)) !== null) end = m.index + m[0].length;
    if (end === -1) {
      if (!/"tool"\s*:/.test(text)) return false;
      end = text.lastIndexOf('}') + 1;
      if (end === 0) return false;
    }
    var rest = text.slice(end)
      .replace(/end_tool_call/gi, '')
      .replace(/[`~\]\s.]+/g, '');
    return rest.length > 0;
  }

  /**
   * Turn a native envelope into what the model needs: one copy of the data, the error object
   * (code, hint, didYouMean) and hints. Bridge bookkeeping (requestId, tool, meta) is dropped.
   */
  function unwrapResult(value) {
    var v = value;
    if (typeof v === 'string') {
      var s = v.trim();
      if ((s.charAt(0) === '{' && s.slice(-1) === '}') || (s.charAt(0) === '[' && s.slice(-1) === ']')) {
        try { v = JSON.parse(s); } catch (_) { /* plain text */ }
      }
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { data: v, error: null, hints: [] };
    var body = {};
    for (var k in v) {
      if (k === 'requestId' || k === 'tool' || k === 'meta' || k === 'hints') continue;
      body[k] = v[k];
    }
    var hints = Array.isArray(v.hints) ? v.hints.slice() : [];
    var error = body.error != null ? body.error : null;
    if (typeof error === 'string') error = { message: error };
    delete body.error;
    delete body.ok;
    var keys = Object.keys(body);
    var data = keys.length === 0 ? null : (keys.length === 1 && keys[0] === 'data' ? body.data : body);
    return { data: data, error: error, hints: hints };
  }

  /** Readable, bounded text for the expanded view of a step. */
  function formatDetail(value, max) {
    var limit = max || DETAIL_MAX;
    var out;
    if (value == null) out = '';
    else if (typeof value === 'string') out = value;
    else if (typeof value.stdout === 'string' || typeof value.stderr === 'string') {
      out = (value.stdout || '') + (value.stderr ? (value.stdout ? '\n' : '') + value.stderr : '');
    } else {
      try { out = JSON.stringify(value, null, 2); } catch (_) { out = String(value); }
    }
    return out.length > limit ? out.slice(0, limit) + '\n… ' + (out.length - limit) + ' more characters' : out;
  }

  function formatElapsed(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    return s < 60 ? s + 's' : Math.floor(s / 60) + 'm ' + (s % 60) + 's';
  }

  var CSS = [
    'body{--dh-s:#f3f1ec;--dh-s2:#fff;--dh-t:#1f1915;--dh-m:#6e6862;--dh-b:rgba(31,25,21,.12);--dh-a:#c4623f;--dh-ok:#4c7a45;--dh-er:#b3403a}',
    'body.dark{--dh-s:#262523;--dh-s2:#1b1a19;--dh-t:#f0ede7;--dh-m:#a8a49c;--dh-b:rgba(255,255,255,.11);--dh-a:#e08a68;--dh-ok:#93bb89;--dh-er:#f0928b}',
    '[data-ds-shim-hidden="1"],[data-dh-call="1"]{display:none!important}',
    '[data-dh-live="1"]{position:relative;height:36px;overflow:hidden;border-radius:12px;margin:6px 0}[data-dh-live="1"]>*{visibility:hidden}',
    '[data-dh-live="1"]::before{content:attr(data-dh-label);position:absolute;inset:0;display:flex;align-items:center;padding:0 12px;box-sizing:border-box;border:1px solid var(--dh-b);border-radius:12px;background:var(--dh-s);color:var(--dh-t);font:13px/1.4 system-ui,-apple-system,sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;animation:dh-breathe 1.4s ease-in-out infinite}',
    '[data-dh-think="1"]{color:var(--dh-m)!important;font-size:13px!important;line-height:1.5!important;font-style:italic;border-left:2px solid var(--dh-b);padding-left:10px;margin:2px 0 6px!important}',
    '[data-dh-think="1"] *{color:inherit!important;font-size:inherit!important}',
    '[data-ds-shim-tagline="1"]{display:flex;flex-direction:column;box-sizing:border-box;width:fit-content;max-width:100%;min-width:200px;margin:6px 0;',
    'border:1px solid var(--dh-b);border-radius:12px;background:var(--dh-s);color:var(--dh-t);font:13px/1.45 system-ui,-apple-system,sans-serif;overflow:hidden;-webkit-tap-highlight-color:transparent}',
    '[data-ds-shim-tagline="1"][data-ds-shim-expanded="1"]{width:100%}',
    '.ds-shim-inner{display:flex;align-items:center;gap:8px;min-height:40px;padding:0 12px;cursor:pointer;user-select:none}',
    '.ds-shim-ico{display:inline-flex;width:16px;height:16px;flex:none;color:var(--dh-m)}.ds-shim-ico svg{width:100%;height:100%}',
    '[data-ds-shim-running] .ds-shim-ico{color:var(--dh-a);animation:dh-breathe 1.2s ease-in-out infinite}',
    '@keyframes dh-breathe{50%{opacity:.35}}@keyframes dh-spin{to{transform:rotate(360deg)}}',
    '.ds-shim-txt{flex:1;min-width:0;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '[data-ds-shim-err] .ds-shim-txt{color:var(--dh-er)}',
    '.ds-shim-sub{flex:none;font-size:12px;color:var(--dh-m);font-variant-numeric:tabular-nums}',
    '.ds-shim-chev{display:inline-flex;flex:none;color:var(--dh-m);transition:transform .18s ease}',
    '[data-ds-shim-expanded="1"] .ds-shim-chev{transform:rotate(180deg)}',
    '.ds-shim-panel{display:none;border-top:1px solid var(--dh-b)}[data-ds-shim-expanded="1"] .ds-shim-panel{display:block}',
    '.ds-shim-step{border-bottom:1px solid var(--dh-b)}.ds-shim-step:last-child{border-bottom:0}',
    '.ds-shim-step-head{display:flex;align-items:center;gap:9px;width:100%;min-height:36px;padding:4px 12px;border:0;background:none;color:inherit;font:inherit;text-align:left;cursor:pointer}',
    '.ds-shim-step-ico{width:7px;height:7px;flex:none;border-radius:50%;background:var(--dh-ok)}',
    '.ds-shim-step-ico[data-state="run"]{background:var(--dh-a);animation:dh-breathe 1.2s ease-in-out infinite}',
    '.ds-shim-step-ico[data-state="err"]{background:var(--dh-er)}',
    '.ds-shim-step-name{flex:1;min-width:0;overflow-wrap:anywhere}.ds-shim-step.err .ds-shim-step-name{color:var(--dh-er)}',
    '.ds-shim-step-time{flex:none;font-size:11.5px;color:var(--dh-m)}',
    '.ds-shim-detail{display:none;padding:0 12px 10px}.ds-shim-step[data-open="1"] .ds-shim-detail{display:block}',
    '.ds-shim-detail-label{display:flex;justify-content:space-between;align-items:center;margin:6px 0 3px;font-size:11px;color:var(--dh-m)}',
    '.ds-shim-detail pre{margin:0!important;padding:8px 10px!important;max-height:220px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;',
    'border:1px solid var(--dh-b)!important;border-radius:8px!important;background:var(--dh-s2)!important;color:var(--dh-t)!important;font:11.5px/1.5 "JetBrains Mono",ui-monospace,monospace!important}',
    '.ds-shim-copy{border:0;background:none;color:var(--dh-a);font:600 11.5px system-ui,sans-serif;padding:4px 2px;cursor:pointer}',
    '#dh-bar{position:fixed;left:50%;transform:translateX(-50%);z-index:2147483600;display:flex;align-items:center;gap:10px;box-sizing:border-box;',
    'width:max-content;max-width:calc(100vw - 24px);min-height:44px;padding:4px 6px 4px 14px;border-radius:999px;border:1px solid var(--dh-b);',
    'background:var(--dh-s);color:var(--dh-t);font:13px/1.35 system-ui,-apple-system,sans-serif;box-shadow:0 6px 24px rgba(0,0,0,.22);animation:dh-in .18s ease}',
    '#dh-bar[hidden]{display:none}@keyframes dh-in{from{opacity:0;margin-bottom:-8px}}',
    '#dh-bar .dh-dot{width:12px;height:12px;flex:none;border-radius:50%;box-sizing:border-box;background:var(--dh-m)}',
    '#dh-bar[data-busy="1"] .dh-dot{background:none;border:2px solid var(--dh-b);border-top-color:var(--dh-a);animation:dh-spin .8s linear infinite}',
    '#dh-bar .dh-label{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '#dh-bar .dh-time{color:var(--dh-m);font-size:12px;font-variant-numeric:tabular-nums}',
    '#dh-bar button{flex:none;min-height:34px;padding:0 14px;border-radius:999px;border:1px solid var(--dh-b);background:var(--dh-s2);color:var(--dh-t);font:600 12.5px system-ui,sans-serif;cursor:pointer}',
    '#dh-bar button.primary{border-color:var(--dh-a);background:var(--dh-a);color:#fff}',
    '[data-ds-shim-tagline="1"] button:focus-visible,#dh-bar button:focus-visible{outline:2px solid var(--dh-a);outline-offset:-2px}',
    '@media (prefers-reduced-motion:reduce){[data-ds-shim-tagline="1"] *,#dh-bar,#dh-bar *{animation:none!important;transition:none!important}}'
  ].join('\n');

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function copyText(text, button) {
    var done = function () {
      button.textContent = 'Copied';
      setTimeout(function () { button.textContent = 'Copy'; }, 1200);
    };
    try {
      if (window.DHarness && window.DHarness.clipboardWrite) { window.DHarness.clipboardWrite(text); done(); return; }
      navigator.clipboard.writeText(text).then(done, function () { button.textContent = 'Copy failed'; });
    } catch (_) { button.textContent = 'Copy failed'; }
  }

  function detailBlock(label, text) {
    var wrap = el('div');
    var head = el('div', 'ds-shim-detail-label');
    head.appendChild(el('span', null, label));
    var copy = el('button', 'ds-shim-copy', 'Copy');
    copy.type = 'button';
    copy.onclick = function (ev) { ev.stopPropagation(); copyText(text, copy); };
    head.appendChild(copy);
    wrap.appendChild(head);
    wrap.appendChild(el('pre', null, text));
    return wrap;
  }

  /** Render chain steps. Open/closed state lives on the step object so re-renders keep it. */
  function renderSteps(box, steps) {
    box.textContent = '';
    steps.forEach(function (s) {
      var row = el('div', 'ds-shim-step' + (s.err ? ' err' : ''));
      var head = el('button', 'ds-shim-step-head');
      head.type = 'button';
      var dot = el('span', 'ds-shim-step-ico');
      dot.setAttribute('data-state', s.running ? 'run' : (s.err ? 'err' : 'ok'));
      dot.setAttribute('aria-label', s.running ? 'running' : (s.err ? 'failed' : 'done'));
      head.appendChild(dot);
      head.appendChild(el('span', 'ds-shim-step-name', s.title || s.tool || 'step'));
      if (s.ms != null) head.appendChild(el('span', 'ds-shim-step-time', s.ms < 1000 ? s.ms + 'ms' : (s.ms / 1000).toFixed(1) + 's'));
      row.appendChild(head);
      var hasDetail = !!(s.input || s.output);
      if (hasDetail) {
        var detail = el('div', 'ds-shim-detail');
        if (s.input) detail.appendChild(detailBlock('Input', s.input));
        if (s.output) detail.appendChild(detailBlock(s.err ? 'Error' : 'Output', s.output));
        row.appendChild(detail);
        if (s.open) row.setAttribute('data-open', '1');
        head.setAttribute('aria-expanded', s.open ? 'true' : 'false');
      }
      head.onclick = function (ev) {
        ev.stopPropagation();
        if (!hasDetail) return;
        s.open = !s.open;
        if (s.open) row.setAttribute('data-open', '1'); else row.removeAttribute('data-open');
        head.setAttribute('aria-expanded', s.open ? 'true' : 'false');
      };
      row.onclick = function (ev) { ev.stopPropagation(); };
      box.appendChild(row);
    });
  }

  /**
   * Floating status bar above the composer.
   * show({key, label, busy, since, actions:[{label, primary, run}]}) / hide()
   */
  function createBar() {
    var bar = el('div');
    bar.id = 'dh-bar';
    bar.hidden = true;
    bar.setAttribute('role', 'status');
    var current = null, timer = null, time = null;

    function place() {
      var input = document.querySelector('textarea');
      var top = input ? input.getBoundingClientRect().top : window.innerHeight - 120;
      bar.style.bottom = Math.max(12, window.innerHeight - top + 18) + 'px';
    }
    function tick() {
      if (time && current && current.since) time.textContent = formatElapsed(Date.now() - current.since);
      place();
    }
    return {
      show: function (state) {
        if (!bar.isConnected) document.body.appendChild(bar);
        var same = current && current.key === state.key && !bar.hidden;
        current = state;
        if (same) { tick(); return; }
        bar.textContent = '';
        bar.setAttribute('data-busy', state.busy ? '1' : '0');
        bar.appendChild(el('span', 'dh-dot'));
        bar.appendChild(el('span', 'dh-label', state.label));
        time = state.since ? el('span', 'dh-time') : null;
        if (time) bar.appendChild(time);
        (state.actions || []).forEach(function (a) {
          var b = el('button', a.primary ? 'primary' : '', a.label);
          b.type = 'button';
          b.onclick = function (ev) { ev.preventDefault(); ev.stopPropagation(); a.run(); };
          bar.appendChild(b);
        });
        bar.hidden = false;
        clearInterval(timer);
        timer = setInterval(tick, 500);
        tick();
      },
      hide: function () {
        current = null;
        clearInterval(timer);
        bar.hidden = true;
      },
      remove: function () { this.hide(); bar.remove(); }
    };
  }

  /* ── Hiding only the tool call, keeping the model's prose ──────────────────────────────────────
     Real DeepSeek DOM (recorded): a fenced call is <div.md-code-block> (banner with Copy/Download + <pre>);
     an unfenced call is ONE <p> whose children are <span>/<br> (tags in span.ds-markdown-html), with any
     prose in the same paragraph. So: hide the whole .md-code-block, or the run of paragraph children from
     the opening tag to the closing tag. Anything we cannot isolate safely returns null (caller hides all). */
  var OPEN = /<\s*(?:[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*)?(?:antml:)?(?:function_calls|tool_calls|invoke)\b/i;
  var CLOSE = /<\s*\/\s*(?:[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*)?(?:antml:)?(?:function_calls|tool_calls|calls)\s*>/i;
  var JSONCALL = /"tool"\s*:/;
  /* ── Write blocks: a fenced block whose first line is "@@ write <path>" (or "@@ append <path>").
     Everything after that line is the file, verbatim: no JSON, no escaping, no tool XML. ───────── */
  var WHDR = /^\s*@@\s+(write|append)\s+([^\n]+)\n?/i;
  function blockNode(b) { return b.tagName === 'PRE' ? (b.closest('div.md-code-block') || b) : b; }
  function writeInfo(b) {
    var pre = b.tagName === 'PRE' ? b : b.querySelector('pre');
    if (!pre) return null;
    var t = pre.textContent || '', m = WHDR.exec(t);
    if (!m) return null;
    var path = m[2].trim().replace(/^[`'"]+|[`'"]+$/g, '');
    if (!path) return null;
    var body = t.slice(m[0].length);
    return { mode: m[1].toLowerCase(), path: path, content: body.replace(/\n+$/, '') ? body.replace(/\n+$/, '') + '\n' : '', node: blockNode(b), lines: body ? body.split('\n').length - (/\n$/.test(body) ? 1 : 0) : 0 };
  }
  function writeBlocks(msg) {
    var main = msg && msg.querySelector && msg.querySelector('div.ds-markdown.ds-assistant-message-main-content');
    if (!main) return [];
    var out = [], seen = [], bl = main.querySelectorAll('div.md-code-block, pre');
    for (var i = 0; i < bl.length; i++) {
      var b = bl[i];
      if (b.closest('blockquote, li')) continue;
      var wi = writeInfo(b);
      if (!wi || seen.indexOf(wi.node) >= 0) continue;
      seen.push(wi.node); out.push(wi);
    }
    return out;
  }
  function extractWrites(msg) {
    return writeBlocks(msg).map(function (w) {
      var tool = w.mode === 'append' ? 'workspace.append' : 'workspace.write';
      return { obj: { tool: tool, description: '', args: { path: w.path, content: w.content } },
        full: '@@ ' + w.mode + ' ' + w.path + '\n' + w.content, raw: ('@@ ' + w.mode + ' ' + w.path + '\n' + w.content).slice(0, 400), format: 'write-block' };
    });
  }
  /** The reply's text with write blocks removed, so file contents are never parsed as tool calls. */
  function textWithoutWrites(msg) {
    var main = msg.querySelector('div.ds-markdown.ds-assistant-message-main-content');
    if (!main) return '';
    var clone = main.cloneNode(true), bl = clone.querySelectorAll('div.md-code-block, pre'), i;
    for (i = 0; i < bl.length; i++) { if (writeInfo(bl[i])) { var n = blockNode(bl[i]); if (n.parentNode) n.parentNode.removeChild(n); } }
    return (clone.textContent || '').trim();
  }
  /** True when there is real text after the last write block (then it is an example, not a command). */
  function proseAfterWrites(msg) {
    var ws = writeBlocks(msg), main = msg.querySelector('div.ds-markdown.ds-assistant-message-main-content');
    if (!ws.length || !main) return false;
    var last = ws[ws.length - 1].node, rest = '', n = last;
    while (n && n !== main) { var s = n.nextSibling; while (s) { rest += s.textContent || ''; s = s.nextSibling; } n = n.parentNode; }
    return squash(rest).replace(/[`~]+/g, '').length > 0;
  }
  function squash(t) { return String(t || '').replace(/\s+/g, ''); }
  function findCallParts(msg) {
    var main = msg && msg.querySelector && msg.querySelector('div.ds-markdown.ds-assistant-message-main-content');
    if (!main) return null;
    var nodes = [], chars = 0, i, j;
    function covered(el) { for (var k = 0; k < nodes.length; k++) if (nodes[k] === el || nodes[k].contains(el)) return true; return false; }
    var blocks = main.querySelectorAll('div.md-code-block, pre');
    for (i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (covered(b) || b.closest('blockquote, li')) continue;
      var bt = b.textContent || '';
      if (OPEN.test(bt) || JSONCALL.test(bt) || writeInfo(b)) { nodes.push(blockNode(b)); chars += squash(bt).length; }
    }
    var paras = main.querySelectorAll(':scope > p');
    for (i = 0; i < paras.length; i++) {
      var p = paras[i], pt = p.textContent || '';
      if (covered(p)) continue;
      if (!OPEN.test(pt)) { if (JSONCALL.test(pt)) return null; continue; }
      var kids = p.childNodes, start = -1, end = -1;
      for (j = 0; j < kids.length; j++) { if (OPEN.test(kids[j].textContent || '')) { start = j; break; } }
      for (j = kids.length - 1; j >= start && start >= 0; j--) { if (CLOSE.test(kids[j].textContent || '')) { end = j; break; } }
      if (start < 0) return null;
      if (end < 0) end = kids.length - 1;
      var run = [];
      if (start > 0 && kids[start - 1].nodeName === 'BR') start--;
      if (end + 1 < kids.length && kids[end + 1].nodeName === 'BR') end++;
      for (j = start; j <= end; j++) { if (kids[j].nodeType !== 1) { if (kids[j].nodeType === 3 && !kids[j].nodeValue.trim()) continue; return null; } run.push(kids[j]); }
      for (j = 0; j < run.length; j++) { nodes.push(run[j]); chars += squash(run[j].textContent).length; }
    }
    if (!nodes.length) return null;
    return { nodes: nodes, prose: squash(main.textContent).length - chars };
  }
  /** Hide only the call. Returns true when the message keeps visible prose (so the caller must not hide it). */
  function hideCalls(msg) {
    var parts = findCallParts(msg);
    if (!parts || parts.prose <= 0) return false;
    for (var i = 0; i < parts.nodes.length; i++) parts.nodes[i].setAttribute('data-dh-call', '1');
    /* words that came with the call read as the model's thinking: muted, small, not part of the answer */
    var main = msg.querySelector('div.ds-markdown.ds-assistant-message-main-content');
    if (main) main.setAttribute('data-dh-think', '1');
    return true;
  }
  /** While streaming: hide a fenced call block that is the last thing in the reply; show it again if prose follows it. */
  function syncStreamingCall(msg) {
    var main = msg && msg.querySelector && msg.querySelector('div.ds-markdown.ds-assistant-message-main-content');
    if (!main) return;
    var blocks = main.querySelectorAll(':scope > div.md-code-block'), last = main.lastElementChild;
    var collapsed = msg.parentElement && msg.parentElement.getAttribute('data-ds-shim-wrapper') === '1';
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i], t = b.textContent || '', wi = writeInfo(b), isCall = OPEN.test(t) || JSONCALL.test(t);
      if (wi) {
        /* a file being written: collapse it to one live line instead of streaming hundreds of lines at the reader */
        if (b === last || collapsed) {
          b.setAttribute('data-dh-live', '1');
          b.setAttribute('data-dh-label', (wi.mode === 'append' ? 'Appending to ' : 'Writing ') + wi.path + (wi.lines ? ' · ' + wi.lines + (wi.lines === 1 ? ' line' : ' lines') : ''));
        } else if (!collapsed) { b.removeAttribute('data-dh-live'); b.removeAttribute('data-dh-label'); }
        continue;
      }
      if (!isCall) continue;
      if (b === last) b.setAttribute('data-dh-call', '1');
      else if (!collapsed) b.removeAttribute('data-dh-call');
    }
  }

  return {
    findCallParts: findCallParts,
    extractWrites: extractWrites,
    textWithoutWrites: textWithoutWrites,
    proseAfterWrites: proseAfterWrites,
    hideCalls: hideCalls,
    syncStreamingCall: syncStreamingCall,
    CSS: CSS,
    hasTrailingProse: hasTrailingProse,
    unwrapResult: unwrapResult,
    formatDetail: formatDetail,
    formatElapsed: formatElapsed,
    renderSteps: renderSteps,
    createBar: createBar
  };
});
