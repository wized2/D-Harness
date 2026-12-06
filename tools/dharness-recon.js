/*
 * D-Harness Recon 1.0
 * Paste into the browser console of chat.deepseek.com (or run it inside the app's WebView) and press Enter.
 * It records how the page is built and how it behaves, until you press "Stop & download".
 *
 * PRIVACY
 *   By default it records STRUCTURE only: element shapes, class names, timings, network shapes, stream formats.
 *   Message text, typed text, request/response values, cookies, tokens and storage values are NOT recorded
 *   (text becomes a length like ‹42›). Open the ⋯ panel to switch "Include text" on if you want more detail.
 *   Nothing is sent anywhere: the file is built in the page and saved by your browser.
 *
 * Console control:  __DH_RECON__.mark('label')   __DH_RECON__.snapshot()   __DH_RECON__.stop()
 */
(function () {
  'use strict';
  var W = window, DOC = document;
  if (W.__DH_RECON__ && W.__DH_RECON__.active) { try { W.__DH_RECON__.expand(); } catch (e) {} return; }

  var VERSION = '1.0.0';
  var T0 = performance.now();
  var STARTED = new Date();
  var CFG = {
    includeText: false,       // message / typed / console text
    includeBodies: false,     // request and response values (shapes are always recorded)
    maxSnapshots: 14,
    maxNodesPerSnapshot: 2600,
    maxDepth: 14,
    checkpointMs: 30000,
    gzipOverBytes: 24 * 1024 * 1024
  };
  var QUOTA = {
    click: 1200, key: 1500, input: 800, scroll: 800, pointer: 800, focus: 600, clipboard: 200, route: 300,
    mut: 4000, mark: 500, console: 1500, error: 600, state: 1500, vv: 400, lifecycle: 300, timer: 300,
    message: 600, storage: 600, post: 400, ws: 1500, worker: 50, media: 100, vitals: 2500, stream: 4000
  };

  /* ───────────── state ───────────── */
  var S = {
    events: [], dropped: {}, counts: {},
    net: [], netSeq: 0,
    snapshots: [], probes: [], layouts: [], cssByTheme: {}, themeSigs: {},
    classCensus: {}, attrCensus: {}, attrTransitions: {}, novel: {}, svgIcons: {},
    msgTemplates: {}, msgItems: {}, msgOrder: [], streamSeries: [],
    composer: { states: {}, transitions: [] }, composerLast: null,
    listeners: {}, timers: { intervals: [], timeoutDelays: {}, rafHz: null },
    consoleMap: {}, errors: [], perf: { vitals: [], longtasks: 0, longtaskMs: 0, layoutShift: 0, frames: { n: 0, over50: 0, over100: 0, worst: 0 } },
    storageWrites: {}, wsList: [], workers: [], postMsgs: {},
    env: null, harness: null, globals: null, scripts: null, storage: null,
    mutBucket: null, lastSnapshotSig: '', lastProbeSig: '', findings: [], notes: []
  };
  var unhook = [];
  var active = true, stopped = false, paused = false;
  var host = null, ui = null;
  var intervals = [];

  /* ───────────── utils ───────────── */
  function now() { return Math.round(performance.now() - T0); }
  function trunc(s, n) { s = String(s); return s.length > n ? s.slice(0, n) + '…(+' + (s.length - n) + ')' : s; }
  function safe(fn, fallback) { try { return fn(); } catch (e) { return fallback === undefined ? null : fallback; } }
  var SECRETS = [
    /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/g, /Bearer\s+[\w.~+\/-]{12,}/gi, /\bsk-[\w-]{16,}/g,
    /\b[A-Fa-f0-9]{32,}\b/g, /\b[A-Za-z0-9+\/_-]{40,}={0,2}/g, /[\w.+-]+@[\w-]+\.[\w.-]+/g
  ];
  function scrub(s) { s = String(s); for (var i = 0; i < SECRETS.length; i++) s = s.replace(SECRETS[i], '‹secret›'); return s; }
  function txt(s, n) { s = String(s == null ? '' : s); return CFG.includeText ? scrub(trunc(s, n || 200)) : '‹' + s.length + '›'; }
  var SENS = /device|token|key|sig|auth|secret|session|passw|cookie|jwt|bearer|credential|csrf|xsrf|signature/i;
  function idish(seg) { return /^[0-9a-f-]{16,}$/i.test(seg) || (seg.length >= 22 && /\d/.test(seg) && /^[\w-]+$/.test(seg)); }
  function redactUrl(u) {
    try {
      var x = new URL(u, location.href), q = [];
      x.searchParams.forEach(function (v, k) { q.push(k + '=' + ((SENS.test(k) || !/^[\w.:-]{1,16}$/.test(v)) ? '‹r›' : v)); });
      var p = x.pathname.split('/').map(function (g) { return idish(g) ? '‹id›' : g; }).join('/');
      return x.origin + p + (q.length ? '?' + q.join('&') : '');
    } catch (e) { return trunc(scrub(String(u)), 120); }
  }
  function attrVal(v) { v = String(v); if (/[0-9a-f-]{20,}/i.test(v)) v = v.replace(/[0-9a-f-]{20,}/gi, '‹id›'); return trunc(scrub(v), 80); }
  function hdrs(h) {
    var o = {};
    try {
      var each = function (v, k) { k = String(k).toLowerCase(); v = String(v); o[k] = (SENS.test(k) || v.length > 100 || scrub(v) !== v) ? '‹r›' : v; };
      if (!h) return o;
      if (typeof h.forEach === 'function' && !Array.isArray(h)) h.forEach(each);
      else if (Array.isArray(h)) h.forEach(function (p) { each(p[1], p[0]); });
      else Object.keys(h).forEach(function (k) { each(h[k], k); });
    } catch (e) {}
    return o;
  }
  function hash(s) { var h = 5381; for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); }
  function inc(map, key, by) { map[key] = (map[key] || 0) + (by || 1); }

  function push(kind, data) {
    if (stopped) return;
    S.counts[kind] = (S.counts[kind] || 0) + 1;
    if (S.counts[kind] > (QUOTA[kind] || 1000)) { inc(S.dropped, kind); return; }
    S.events.push({ t: now(), k: kind, d: data });
    if (ui) ui.touch();
  }

  /* element signatures */
  function classes(el, n) {
    var c = el.getAttribute && el.getAttribute('class');
    if (!c) return '';
    if (typeof c !== 'string') c = String(c.baseVal || '');
    return c.trim().split(/\s+/).slice(0, n || 4).join('.');
  }
  function sig(el) {
    if (!el || el.nodeType !== 1) return el === W ? 'window' : el === DOC ? 'document' : String(el && el.nodeName || el);
    var s = el.tagName.toLowerCase();
    var c = classes(el, 3); if (c) s += '.' + c;
    var r = el.getAttribute('role'); if (r) s += '[role=' + r + ']';
    return s;
  }
  function path(el, up) {
    var out = [];
    for (var i = 0; el && el.nodeType === 1 && i < (up || 5); i++, el = el.parentElement) out.push(sig(el));
    return out.join(' < ');
  }
  function inHost(n) { return host && (n === host || (n && n.nodeType && host.contains(n))); }
  function svgPath(el) {
    var p = el && el.querySelector && el.querySelector('svg path');
    return p ? (p.getAttribute('d') || '') : '';
  }

  /* value shapes (never values, unless includeBodies) */
  var ENUMKEY = /^p$|^o$|^path$|type|role|status|event|kind|mode|phase|model|reason|code|name|state|stage|format|lang/i;
  function schema(v, d, key) {
    d = d || 0;
    if (v === null) return 'null';
    var t = typeof v;
    if (t === 'string') {
      if (CFG.includeBodies) return 'str:' + txt(v, 120);
      if (v.length <= 24 && /^[\w.:\- ]+$/.test(v) && ENUMKEY.test(key || '')) return 'str=' + JSON.stringify(v);
      return 'str(' + v.length + ')';
    }
    if (t === 'number') return CFG.includeBodies ? v : 'num';
    if (t === 'boolean') return CFG.includeBodies ? v : 'bool';
    if (t !== 'object') return t;
    if (d >= 6) return Array.isArray(v) ? 'arr(' + v.length + ')' : 'obj';
    if (Array.isArray(v)) return { '[]': v.length, item: v.length ? schema(v[0], d + 1, key) : null };
    var o = {}, ks = Object.keys(v), i;
    for (i = 0; i < ks.length && i < 40; i++) o[ks[i]] = schema(v[ks[i]], d + 1, ks[i]);
    if (ks.length > 40) o['…'] = ks.length - 40;
    return o;
  }
  function flat(v, p, out, key, depth) {
    depth = depth || 0;
    if (Object.keys(out).length > 300) return;
    var t = v === null ? 'null' : Array.isArray(v) ? 'arr' : typeof v;
    if (t === 'object' && depth < 8) { Object.keys(v).slice(0, 60).forEach(function (k) { flat(v[k], p ? p + '.' + k : k, out, k, depth + 1); }); return; }
    if (t === 'arr' && depth < 8) { flat(v[0], p + '[]', out, key, depth + 1); if (!v.length) { var e0 = out[p + '[]'] = out[p + '[]'] || { t: 'empty', n: 0 }; e0.n++; } return; }
    var e = out[p] = out[p] || { t: t, n: 0 };
    e.n++;
    if (t === 'string') {
      e.maxLen = Math.max(e.maxLen || 0, v.length);
      if (v.length <= 24 && /^[\w.:\- ]+$/.test(v) && ENUMKEY.test(key || '')) { e.vals = e.vals || []; if (e.vals.indexOf(v) < 0 && e.vals.length < 10) e.vals.push(v); }
    } else if (t === 'number' && ENUMKEY.test(key || '')) { e.vals = e.vals || []; if (e.vals.indexOf(v) < 0 && e.vals.length < 10) e.vals.push(v); }
  }

  /* ───────────── DOM skeletons ───────────── */
  function attrs(el) {
    var o = {}, a = el.attributes, i, n, v;
    for (i = 0; i < a.length; i++) {
      n = a[i].name; v = a[i].value;
      if (n === 'class' || n === 'id') continue;
      if (n === 'style') { o.style = v.split(';').map(function (x) { return x.split(':')[0].trim(); }).filter(Boolean).join(','); continue; }
      if (n === 'href' || n === 'src' || n === 'action' || n === 'poster') { o[n] = redactUrl(v); continue; }
      if (n === 'd' && el.tagName.toLowerCase() === 'path') { o.d = trunc(v, 24); continue; }
      if (n === 'value' || n === 'alt') { o[n] = txt(v, 40); continue; }
      if (n === 'aria-label' || n === 'placeholder' || n === 'title') { o[n] = trunc(scrub(v), 60); continue; }
      if (/^(role|type|name|for|tabindex|disabled|contenteditable|rows|autocomplete|spellcheck|hidden|open|selected|checked|draggable|target|rel|lang|dir|inputmode|enterkeyhint)$/.test(n) || /^aria-|^data-/.test(n)) o[n] = attrVal(v);
    }
    return o;
  }
  function ownText(el) { var n = 0, c = el.firstChild; while (c) { if (c.nodeType === 3) n += c.nodeValue.length; c = c.nextSibling; } return n; }
  function skeleton(root, maxDepth, budget) {
    budget = budget || { n: CFG.maxNodesPerSnapshot, cut: false };
    function go(el, d) {
      if (budget.n <= 0) { budget.cut = true; return null; }
      budget.n--;
      var o = { t: el.tagName.toLowerCase() };
      if (el.id) o.id = attrVal(el.id);
      var c = classes(el, 8); if (c) o.c = c;
      var a = attrs(el); for (var k in a) { o.a = a; break; }
      var tl = ownText(el); if (tl) { o.tx = tl; if (CFG.includeText && el.children.length === 0) o.s = txt(el.textContent, 60); }
      if (el.shadowRoot) o.shadow = true;
      if (d < maxDepth && el.children.length) {
        var kids = [], prev = null, prevKey = '';
        for (var i = 0; i < el.children.length; i++) {
          var ch = el.children[i];
          if (inHost(ch) || ch.tagName === 'SCRIPT' || ch.tagName === 'STYLE' || ch.tagName === 'NOSCRIPT') continue;
          var s = go(ch, d + 1);
          if (!s) break;
          var key = JSON.stringify(s, function (k2, v2) { return (k2 === 'tx' || k2 === 's' || k2 === 'x') ? undefined : v2; });
          if (prev && key === prevKey) { prev.x = (prev.x || 1) + 1; } else { kids.push(s); prev = s; prevKey = key; }
        }
        if (kids.length) o.k = kids;
      } else if (el.children.length) { o.more = el.children.length; }
      return o;
    }
    var tree = go(root, 0);
    return { tree: tree, truncated: budget.cut };
  }
  function skelSig(node) { return hash(JSON.stringify(node, function (k, v) { return (k === 'tx' || k === 's' || k === 'x' || k === 'more') ? undefined : v; })); }

  /* ───────────── selector probes ───────────── */
  var SELECTORS = {
    message: 'div.ds-message', markdown: 'div.ds-markdown', assistantMain: 'div.ds-markdown.ds-assistant-message-main-content',
    textarea: 'textarea', sendButton: 'div[role="button"].ds-button--primary.ds-button--circle.ds-button--filled',
    pre: 'pre', preCode: 'pre code', virtualListItem: '[data-virtual-list-item-key]', virtualList: '.ds-virtual-list-visible-items',
    anyMessageLike: '[class*="message" i]', contentEditable: '[contenteditable="true"]', textbox: '[role="textbox"]',
    form: 'form', nav: 'nav', aside: 'aside', details: 'details', katex: '.katex', table: 'table', img: 'img',
    codeBlock: '[class*="code-block" i], [class*="md-code" i]', thinking: '[class*="think" i], [class*="reason" i]',
    toolbarButtons: '[role="button"], button', iframes: 'iframe', shadowHosts: '*'
  };
  function probe(label) {
    var counts = {};
    Object.keys(SELECTORS).forEach(function (k) {
      if (k === 'shadowHosts') { counts[k] = safe(function () { var n = 0, all = DOC.querySelectorAll('*'); for (var i = 0; i < all.length && i < 8000; i++) if (all[i].shadowRoot) n++; return n; }, -1); return; }
      counts[k] = safe(function () { return DOC.querySelectorAll(SELECTORS[k]).length; }, -1);
    });
    counts.harnessMarkers = safe(function () { return DOC.querySelectorAll('[data-ds-shim-tagline],[data-ds-shim-wrapper],[data-ds-shim-hidden]').length; }, 0);
    var sg = JSON.stringify(counts);
    if (sg === S.lastProbeSig && label !== 'start' && label !== 'stop' && label.indexOf('mark') !== 0) return;
    S.lastProbeSig = sg;
    S.probes.push({ t: now(), label: label, counts: counts });
    if (S.probes.length > 400) S.probes.splice(1, 1);
  }

  /* ───────────── DOM census / snapshots ───────────── */
  function census() {
    var all = DOC.getElementsByTagName('*'), i, el, c, n, a, j;
    var cc = {}, ac = {}, custom = {};
    for (i = 0; i < all.length && i < 12000; i++) {
      el = all[i];
      if (inHost(el)) continue;
      c = el.getAttribute('class');
      if (c && typeof c === 'string') { var toks = c.split(/\s+/); for (j = 0; j < toks.length; j++) if (toks[j]) inc(cc, toks[j]); }
      a = el.attributes;
      for (j = 0; j < a.length; j++) { n = a[j].name; if (/^(data-|aria-|role$)/.test(n)) inc(ac, n); }
      if (el.tagName.indexOf('-') > 0) inc(custom, el.tagName.toLowerCase());
    }
    function top(m, k) { return Object.keys(m).sort(function (x, y) { return m[y] - m[x]; }).slice(0, k).reduce(function (o, key) { o[key] = m[key]; return o; }, {}); }
    S.classCensus = top(cc, 350);
    S.attrCensus = top(ac, 120);
    S.customElements = custom;
    S.domStats = { nodes: all.length, depthMax: safe(function () { var d = 0, e = DOC.querySelector('#root, #app, body'); var stack = [[e, 1]]; var seen = 0; while (stack.length && seen++ < 6000) { var p = stack.pop(); d = Math.max(d, p[1]); for (var q = 0; q < p[0].children.length; q++) stack.push([p[0].children[q], p[1] + 1]); } return d; }, -1) };
    /* icons: every button-like with an svg path → what the icon is called, so states can be recognised */
    var btns = DOC.querySelectorAll('[role="button"], button, a, [class*="icon" i]'), icons = {};
    for (i = 0; i < btns.length && i < 600; i++) {
      var b = btns[i]; if (inHost(b)) continue;
      var d = svgPath(b); if (!d) continue;
      var key = d.slice(0, 16);
      var rec = icons[key] = icons[key] || { n: 0, example: path(b, 3), aria: b.getAttribute('aria-label') || '', len: d.length };
      rec.n++;
    }
    S.svgIcons = icons;
  }
  function snapshot(label) {
    if (S.snapshots.length >= CFG.maxSnapshots && label !== 'stop' && label !== 'start') return;
    var root = DOC.body; if (!root) return;
    var sk = skeleton(root, CFG.maxDepth);
    var s = skelSig(sk.tree);
    if (s === S.lastSnapshotSig && label !== 'stop' && label !== 'start' && label.indexOf('mark') !== 0) return;
    S.lastSnapshotSig = s;
    S.snapshots.push({ t: now(), label: label, sig: s, truncated: sk.truncated, tree: sk.tree });
  }

  /* ───────────── messages ───────────── */
  function isMsgNode(el) { return el.matches && el.matches('div.ds-message'); }
  function messageEls() {
    var l = DOC.querySelectorAll('div.ds-message');
    if (l.length) return Array.prototype.slice.call(l);
    var alt = DOC.querySelectorAll('[class*="message" i]');
    return Array.prototype.slice.call(alt).filter(function (e) { return !inHost(e) && e.children.length; }).slice(-60);
  }
  var TOOLRE = /invoke\b|function_calls|DSML|tool_call|"tool"\s*:|TOOL_RESULT/;
  function anatomy(el, idx) {
    var md = el.querySelector('div.ds-markdown');
    var main = el.querySelector('div.ds-markdown.ds-assistant-message-main-content') || md || el;
    var text = main.textContent || '';
    var pres = Array.prototype.slice.call(main.querySelectorAll('pre'));
    var info = {
      role: md ? 'assistant' : 'user',
      virtualKey: safe(function () { var w = el.closest('[data-virtual-list-item-key]'); return w ? w.getAttribute('data-virtual-list-item-key') : null; }),
      ancestors: path(el.parentElement, 5),
      directChildren: Array.prototype.map.call(el.children, sig),
      textLen: text.length,
      toolMarkupInText: TOOLRE.test(text),
      toolMarkupInHtml: TOOLRE.test(main.innerHTML.slice(0, 200000)),
      fencesVisibleInText: /```/.test(text),
      codeBlocks: pres.length,
      codeLangs: pres.map(function (p) { var c = p.querySelector('code'); var m = ((c && c.className) || p.className || '').match(/language-([\w-]+)/); return m ? m[1] : null; }),
      thinkingBlocks: el.querySelectorAll('[class*="think" i], [class*="reason" i], details').length,
      tables: main.querySelectorAll('table').length, math: main.querySelectorAll('.katex').length, images: main.querySelectorAll('img').length
    };
    info.codeBlockDetail = pres.slice(0, 4).map(function (p) {
      var wrap = p.parentElement, header = p.previousElementSibling, next = p.nextElementSibling;
      var label = header && header.textContent && header.textContent.length <= 24 ? header.textContent.trim() : null;
      return {
        wrapper: wrap ? sig(wrap) : null, wrapperChain: path(wrap, 4),
        header: header ? skeleton(header, 3, { n: 40, cut: false }).tree : null, headerLabel: label,
        next: next ? sig(next) : null, preChars: (p.textContent || '').length,
        preStartsWith: CFG.includeText ? scrub((p.textContent || '').slice(0, 80)) : '‹hidden›',
        visible: p.offsetParent !== null
      };
    });
    if (pres.length) {
      var last = pres[pres.length - 1];
      var r = safe(function () { var rg = DOC.createRange(); rg.setStartAfter(last); rg.setEndAfter(main.lastChild || last); return rg.toString().length; }, -1);
      info.charsAfterLastCodeBlock = r;
    }
    info.actions = Array.prototype.slice.call(el.parentElement ? el.parentElement.querySelectorAll('[role="button"], button') : []).slice(0, 12).map(function (b) { return { sig: sig(b), aria: b.getAttribute('aria-label') || '', icon: svgPath(b).slice(0, 14) }; });
    return info;
  }
  function scanMessages(reason) {
    var els = messageEls(), i;
    for (i = 0; i < els.length; i++) {
      var el = els[i];
      var tl = (el.textContent || '').length;
      var rec = el.__dhRecon;
      if (rec && rec.tl === tl) continue;
      var first = !rec;
      if (!rec) { rec = el.__dhRecon = { id: ++S.msgSeq, firstT: now(), tl: 0 }; }
      rec.tl = tl; rec.lastT = now();
      var key = 'm' + rec.id;
      var it = S.msgItems[key];
      if (!it) { it = S.msgItems[key] = { id: rec.id, index: i, firstSeen: rec.firstT, changes: 0 }; S.msgOrder.push(key); }
      it.changes++; it.lastChange = rec.lastT; it.finalTextLen = tl;
      it.streamedMs = it.lastChange - it.firstSeen;
      if (first || it.changes <= 3 || it.changes % 20 === 0 || reason === 'settle') {
        var an = anatomy(el, i);
        Object.keys(an).forEach(function (k) { it[k] = an[k]; });
        var sk = skeleton(el, 12, { n: 400, cut: false });
        var tsig = skelSig(sk.tree);
        it.templateSig = tsig;
        if (!S.msgTemplates[tsig] && Object.keys(S.msgTemplates).length < 30) S.msgTemplates[tsig] = { role: an.role, example: sk.tree, truncated: sk.truncated };
        S.msgTemplatesUse = S.msgTemplatesUse || {}; S.msgTemplatesUse[tsig] = (S.msgTemplatesUse[tsig] || 0) + (first ? 1 : 0);
      }
      if (S.msgOrder.length > 250) { delete S.msgItems[S.msgOrder.shift()]; }
    }
  }
  S.msgSeq = 0;

  /* ───────────── composer ───────────── */
  var ICON_NAMES = { 'M8.3125': 'send', 'M2 4.88': 'stop', 'M34,18': 'spinner' };
  function composerState() {
    var b = DOC.querySelector(SELECTORS.sendButton);
    var ta = DOC.querySelector('textarea');
    var d = b ? svgPath(b) : '';
    var name = 'none';
    if (b) { name = 'unknown'; Object.keys(ICON_NAMES).forEach(function (p) { if (d.indexOf(p) === 0) name = ICON_NAMES[p]; }); }
    return {
      icon: name, iconPrefix: d.slice(0, 16),
      disabled: b ? (b.getAttribute('aria-disabled') === 'true' || /disabled/.test(b.className || '')) : null,
      textareaEmpty: ta ? !ta.value : null, textareaFocused: !!ta && DOC.activeElement === ta
    };
  }
  function tickComposer() {
    var st = composerState();
    var k = st.icon + '|' + st.disabled;
    var last = S.composerLast;
    if (!last || last.k !== k) {
      var b = DOC.querySelector(SELECTORS.sendButton);
      if (!S.composer.states[k] && b) {
        S.composer.states[k] = { firstSeen: now(), button: skeleton(b, 5, { n: 60, cut: false }).tree, iconPathFull: trunc(svgPath(b), 160),
          wrapper: path(b.parentElement, 4), css: pick(b, ['background-color', 'color', 'width', 'height', 'border-radius', 'opacity', 'cursor']) };
        var ta = DOC.querySelector('textarea');
        if (ta && !S.composer.textarea) S.composer.textarea = { attrs: attrs(ta), chain: path(ta, 8), css: pick(ta, ['font-size', 'line-height', 'padding', 'min-height', 'max-height', 'height', 'resize', 'overflow-y']) };
      }
      S.composer.transitions.push({ t: now(), from: last ? last.k : null, to: k, state: st });
      if (S.composer.transitions.length > 600) S.composer.transitions.splice(1, 1);
      push('state', { composer: k, textareaEmpty: st.textareaEmpty });
      if (last) { snapshotSoon('composer ' + k); layoutSnap('composer ' + k); }
    }
    S.composerLast = { k: k, st: st };
    var generating = st.icon === 'stop' || st.icon === 'spinner';
    if (generating) {
      var ms = messageEls(), lastEl = ms[ms.length - 1];
      if (lastEl && S.streamSeries.length < 5000) S.streamSeries.push({ t: now(), len: (lastEl.textContent || '').length, kids: lastEl.getElementsByTagName('*').length, state: st.icon });
    }
  }

  /* ───────────── styles, layout, theme ───────────── */
  function pick(el, props) {
    var cs = getComputedStyle(el), o = {};
    props.forEach(function (p) { o[p] = cs.getPropertyValue(p); });
    return o;
  }
  var CSS_PROPS = ['color', 'background-color', 'background-image', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'padding', 'margin', 'border', 'border-radius', 'width', 'max-width', 'display', 'position', 'z-index', 'box-shadow', 'backdrop-filter', 'opacity', 'overflow'];
  function themeSig() {
    return [DOC.documentElement.className, DOC.body && DOC.body.className, DOC.documentElement.getAttribute('data-theme'), DOC.documentElement.getAttribute('data-color-mode'),
      safe(function () { return matchMedia('(prefers-color-scheme: dark)').matches; })].join('|');
  }
  function captureCss(label) {
    var ts = themeSig();
    if (S.cssByTheme[ts]) return;
    if (Object.keys(S.cssByTheme).length >= 4) return;
    var names = {}, sheets = [];
    safe(function () {
      for (var i = 0; i < DOC.styleSheets.length; i++) {
        var sh = DOC.styleSheets[i], info = { href: sh.href ? redactUrl(sh.href) : 'inline', rules: null };
        try {
          var rules = sh.cssRules; info.rules = rules.length;
          for (var j = 0; j < rules.length; j++) {
            var r = rules[j];
            if (r.type === 1 && /(:root|^html|^body|\.dark|\.light|\[data-theme|\[data-color)/.test(r.selectorText || '')) {
              for (var k = 0; k < r.style.length; k++) { var p = r.style[k]; if (p.indexOf('--') === 0) names[p] = 1; }
            }
          }
        } catch (e) { info.blocked = true; }
        if (sheets.length < 40) sheets.push(info);
      }
    });
    var rootCs = getComputedStyle(DOC.documentElement), bodyCs = DOC.body ? getComputedStyle(DOC.body) : rootCs, vars = {};
    Object.keys(names).slice(0, 400).forEach(function (n) { var v = rootCs.getPropertyValue(n).trim() || bodyCs.getPropertyValue(n).trim(); vars[n] = trunc(v, 90); });
    var comp = {}, targets = {
      body: DOC.body, message: DOC.querySelector('div.ds-message'), assistantMarkdown: DOC.querySelector('div.ds-markdown'), textarea: DOC.querySelector('textarea'),
      sendButton: DOC.querySelector(SELECTORS.sendButton), pre: DOC.querySelector('pre'), inlineCode: DOC.querySelector('p code, li code'), link: DOC.querySelector('a[href]'),
      table: DOC.querySelector('table'), h1: DOC.querySelector('h1'), h2: DOC.querySelector('h2'), blockquote: DOC.querySelector('blockquote')
    };
    Object.keys(targets).forEach(function (k) { if (targets[k]) comp[k] = pick(targets[k], CSS_PROPS); });
    var fixed = [], all = DOC.getElementsByTagName('*');
    for (var i = 0; i < all.length && i < 5000; i++) {
      var e = all[i]; if (inHost(e)) continue;
      var cs = getComputedStyle(e);
      if (cs.position === 'fixed' || cs.position === 'sticky') {
        var rc = e.getBoundingClientRect();
        if (rc.width && rc.height) fixed.push({ sig: path(e, 3), position: cs.position, z: cs.zIndex, rect: [Math.round(rc.left), Math.round(rc.top), Math.round(rc.width), Math.round(rc.height)] });
      }
    }
    fixed.sort(function (a, b) { return (parseInt(b.z, 10) || 0) - (parseInt(a.z, 10) || 0); });
    var fonts = []; safe(function () { DOC.fonts.forEach(function (f) { if (fonts.length < 30) fonts.push({ family: f.family, weight: f.weight, style: f.style, status: f.status }); }); });
    S.cssByTheme[ts] = { label: label, t: now(), themeSig: ts, colorScheme: rootCs.getPropertyValue('color-scheme'), themeColorMeta: safe(function () { var m = DOC.querySelector('meta[name="theme-color"]'); return m && m.content; }),
      customProperties: vars, computed: comp, fixedOrSticky: fixed.slice(0, 30), maxZ: fixed.length ? fixed[0].z : null, fonts: fonts, stylesheets: sheets };
  }
  function layoutSnap(label) {
    var vv = W.visualViewport;
    var sa = safe(function () {
      var p = DOC.createElement('div');
      p.style.cssText = 'position:fixed;left:0;top:0;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
      DOC.body.appendChild(p); var cs = getComputedStyle(p); var r = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft]; p.remove(); return r;
    });
    function rect(el) { if (!el) return null; var r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }
    var ta = DOC.querySelector('textarea'), btn = DOC.querySelector(SELECTORS.sendButton), ms = messageEls(), last = ms[ms.length - 1];
    var scroller = null;
    for (var e = last && last.parentElement; e && e !== DOC.body; e = e.parentElement) {
      var cs = getComputedStyle(e);
      if (/(auto|scroll)/.test(cs.overflowY) && e.scrollHeight > e.clientHeight + 4) { scroller = e; break; }
    }
    var composer = null;
    for (var c = ta; c && c !== DOC.body; c = c.parentElement) { var pos = getComputedStyle(c).position; if (pos === 'fixed' || pos === 'sticky' || pos === 'absolute') { composer = c; break; } }
    S.layouts.push({
      t: now(), label: label,
      viewport: { w: W.innerWidth, h: W.innerHeight, dpr: W.devicePixelRatio, orientation: safe(function () { return screen.orientation.type; }) },
      visualViewport: vv ? { w: Math.round(vv.width), h: Math.round(vv.height), offsetTop: Math.round(vv.offsetTop), scale: vv.scale } : null,
      safeAreaInsets: sa, doc: { scrollHeight: DOC.documentElement.scrollHeight, clientHeight: DOC.documentElement.clientHeight },
      rects: { textarea: rect(ta), sendButton: rect(btn), composerContainer: rect(composer), lastMessage: rect(last), scroller: rect(scroller) },
      composerContainer: composer ? sig(composer) : null, scroller: scroller ? { sig: path(scroller, 3), scrollTop: Math.round(scroller.scrollTop), scrollHeight: scroller.scrollHeight, clientHeight: scroller.clientHeight, nearBottom: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80 } : null,
      keyboardOpenGuess: vv ? (W.innerHeight - vv.height) > 120 : null
    });
    if (S.layouts.length > 120) S.layouts.splice(2, 1);
  }

  /* ───────────── environment, logic, storage ───────────── */
  function collectEnv() {
    var nav = navigator, conn = nav.connection || {};
    S.env = {
      url: redactUrl(location.href), referrer: DOC.referrer ? redactUrl(DOC.referrer) : '', title: trunc(scrub(DOC.title), 80),
      userAgent: nav.userAgent, uaData: safe(function () { return nav.userAgentData ? { brands: nav.userAgentData.brands, mobile: nav.userAgentData.mobile, platform: nav.userAgentData.platform } : null; }),
      webview: /; wv\)|Version\/[\d.]+ Chrome/.test(nav.userAgent), language: nav.language, languages: nav.languages, timezone: safe(function () { return Intl.DateTimeFormat().resolvedOptions().timeZone; }),
      screen: { w: screen.width, h: screen.height, availW: screen.availWidth, availH: screen.availHeight, dpr: W.devicePixelRatio, colorDepth: screen.colorDepth },
      viewport: { w: W.innerWidth, h: W.innerHeight },
      touchPoints: nav.maxTouchPoints, hardwareConcurrency: nav.hardwareConcurrency, deviceMemory: nav.deviceMemory,
      connection: { type: conn.effectiveType, downlink: conn.downlink, rtt: conn.rtt, saveData: conn.saveData },
      prefers: { dark: safe(function () { return matchMedia('(prefers-color-scheme: dark)').matches; }), reducedMotion: safe(function () { return matchMedia('(prefers-reduced-motion: reduce)').matches; }), hover: safe(function () { return matchMedia('(hover: hover)').matches; }), coarsePointer: safe(function () { return matchMedia('(pointer: coarse)').matches; }) },
      documentMode: DOC.compatMode, readyState: DOC.readyState, visibility: DOC.visibilityState, charset: DOC.characterSet,
      features: ['fetch', 'ReadableStream', 'CompressionStream', 'TextDecoderStream', 'EventSource', 'WebSocket', 'IntersectionObserver', 'ResizeObserver', 'PerformanceObserver', 'visualViewport', 'requestIdleCallback', 'Notification', 'ServiceWorker' in nav ? 'serviceWorker' : 'no-sw', 'clipboard' in nav ? 'clipboard' : 'no-clipboard', 'showSaveFilePicker', 'indexedDB', 'BroadcastChannel', 'Worker'].reduce(function (o, k) { o[k] = safe(function () { return (k in W) || (k in nav); }, false); return o; }, {}),
      cookieNames: safe(function () { return DOC.cookie ? DOC.cookie.split(';').map(function (c) { return c.split('=')[0].trim(); }).filter(Boolean).map(function (n) { return SENS.test(n) ? n : n; }) : []; }, [])
    };
  }
  function collectHarness() {
    var keys = Object.keys(W).filter(function (k) { return /^(__)?(ds|dh|DH|D?Harness)/i.test(k) || /harness/i.test(k); });
    var dh = W.DHarness, names = [];
    if (dh) { safe(function () { for (var k in dh) names.push(k); }); safe(function () { Object.getOwnPropertyNames(Object.getPrototypeOf(dh) || {}).forEach(function (n) { if (names.indexOf(n) < 0) names.push(n); }); }); }
    S.harness = { present: !!dh, bridgeMethods: names.sort(), windowKeys: keys, shimVersion: safe(function () { return W.__DS_SHIM_VERSION__ || W.__DH_VERSION__ || null; }),
      uiModule: !!W.__DH_UI__, markers: { tagline: DOC.querySelectorAll('[data-ds-shim-tagline]').length, hidden: DOC.querySelectorAll('[data-ds-shim-hidden]').length, style: !!DOC.getElementById('__ds_shim_style__'), fab: !!DOC.getElementById('__ds_shim_fab') } };
  }
  function collectGlobals() {
    var fr = null, base = {};
    try { fr = DOC.createElement('iframe'); fr.style.display = 'none'; DOC.body.appendChild(fr); Object.getOwnPropertyNames(fr.contentWindow).forEach(function (k) { base[k] = 1; }); } catch (e) {} finally { if (fr) fr.remove(); }
    var extra = [];
    Object.getOwnPropertyNames(W).forEach(function (k) {
      if (base[k] || /^(webkit|on[a-z]+$|__dhRecon|__DH_RECON__)/.test(k)) return;
      var v = safe(function () { return W[k]; });
      extra.push({ name: k, type: typeof v, len: typeof v === 'function' ? v.length : undefined });
    });
    var fw = {};
    safe(function () {
      var roots = [DOC.getElementById('root'), DOC.getElementById('app'), DOC.getElementById('__next'), DOC.body && DOC.body.firstElementChild];
      roots.forEach(function (r) { if (!r) return; Object.keys(r).forEach(function (k) { if (/^__react|_reactRootContainer/.test(k)) fw.react = true; if (/^__vue/.test(k)) fw.vue = true; }); });
      if (W.__NEXT_DATA__ || W.next) fw.next = true; if (W.__NUXT__) fw.nuxt = true; if (W.angular || DOC.querySelector('[ng-version]')) fw.angular = true; if (W.__SVELTE__ || DOC.querySelector('[class*="svelte-"]')) fw.svelte = true;
      if (W.Sentry || W.__SENTRY__) fw.sentry = true; if (W.dataLayer) fw.googleTagManager = true; if (W.Intercom) fw.intercom = true; if (W.mixpanel || W.amplitude || W.posthog) fw.analytics = true;
      fw.webpackChunks = Object.keys(W).filter(function (k) { return /^webpack(Chunk|Jsonp)/.test(k); });
    });
    S.globals = { extraCount: extra.length, extra: extra.slice(0, 250), frameworks: fw };
  }
  function collectScripts() {
    S.scripts = {
      scripts: Array.prototype.slice.call(DOC.scripts).slice(0, 80).map(function (s) { return { src: s.src ? redactUrl(s.src) : 'inline(' + s.text.length + ')', type: s.type || '', async: s.async, defer: s.defer, module: s.type === 'module' }; }),
      links: Array.prototype.slice.call(DOC.querySelectorAll('link[rel]')).slice(0, 60).map(function (l) { return { rel: l.rel, href: l.href ? redactUrl(l.href) : '', as: l.as || '' }; }),
      meta: Array.prototype.slice.call(DOC.querySelectorAll('meta')).slice(0, 40).map(function (m) { return { name: m.name || m.getAttribute('property') || m.httpEquiv || '', content: trunc(scrub(m.content || ''), 100) }; }),
      iframes: Array.prototype.slice.call(DOC.querySelectorAll('iframe')).slice(0, 20).map(function (f) { return { src: f.src ? redactUrl(f.src) : '', sandbox: f.getAttribute('sandbox'), allow: f.getAttribute('allow') }; })
    };
  }
  function storageKind(v) { if (v == null) return 'null'; if (/^-?\d+(\.\d+)?$/.test(v)) return 'number'; if (/^(true|false)$/.test(v)) return 'bool'; var c = v.charAt(0); if (c === '{' || c === '[') { try { JSON.parse(v); return 'json'; } catch (e) { return 'jsonish'; } } return 'string'; }
  function collectStorage() {
    function list(st) { var out = []; safe(function () { for (var i = 0; i < st.length && i < 200; i++) { var k = st.key(i), v = st.getItem(k); out.push({ key: idish(k) ? '‹id›' : trunc(k, 60), bytes: (v || '').length, kind: storageKind(v) }); } }); return out; }
    S.storage = { local: list(W.localStorage), session: list(W.sessionStorage), indexedDB: [], caches: [], serviceWorkers: [], permissions: {}, estimate: null };
    if (indexedDB && indexedDB.databases) indexedDB.databases().then(function (dbs) {
      dbs.slice(0, 12).forEach(function (d) {
        var rec = { name: d.name, version: d.version, stores: [] }; S.storage.indexedDB.push(rec);
        try { var rq = indexedDB.open(d.name); rq.onsuccess = function () { try { rec.stores = Array.prototype.slice.call(rq.result.objectStoreNames); rq.result.close(); } catch (e) {} }; } catch (e) {}
      });
    }).catch(function () {});
    if (W.caches && caches.keys) caches.keys().then(function (k) { S.storage.caches = k.slice(0, 20); }).catch(function () {});
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) navigator.serviceWorker.getRegistrations().then(function (r) { S.storage.serviceWorkers = r.map(function (x) { return { scope: redactUrl(x.scope), state: x.active ? x.active.state : null }; }); }).catch(function () {});
    if (navigator.storage && navigator.storage.estimate) navigator.storage.estimate().then(function (e) { S.storage.estimate = { usageMB: Math.round(e.usage / 1048576), quotaMB: Math.round(e.quota / 1048576) }; }).catch(function () {});
    if (navigator.permissions) ['camera', 'microphone', 'geolocation', 'notifications', 'clipboard-read', 'clipboard-write'].forEach(function (n) { navigator.permissions.query({ name: n }).then(function (r) { S.storage.permissions[n] = r.state; }).catch(function () {}); });
  }

  /* ───────────── network ───────────── */
  function netEntry(kind, method, url) {
    var e = { id: ++S.netSeq, kind: kind, method: method, url: redactUrl(url), t0: now(), reqHeaders: null, reqBody: null, status: null };
    if (S.net.length < 1200) S.net.push(e); else inc(S.dropped, 'net');
    if (ui) ui.touch();
    return e;
  }
  function bodyShape(body, entry) {
    try {
      if (body == null) return null;
      if (typeof body === 'string') {
        var t = body.trim();
        if (t.charAt(0) === '{' || t.charAt(0) === '[') { try { var j = JSON.parse(t); return { kind: 'json', bytes: body.length, schema: schema(j), values: CFG.includeBodies ? scrubDeep(j) : undefined }; } catch (e) {} }
        if (/^[\w%.+~-]+=/.test(t)) return { kind: 'urlencoded', bytes: body.length, keys: t.split('&').map(function (p) { return p.split('=')[0]; }).slice(0, 30) };
        return { kind: 'text', bytes: body.length, text: txt(body, 120) };
      }
      if (body instanceof FormData) { var ks = []; body.forEach(function (v, k) { ks.push(k + ':' + (typeof v === 'string' ? 'str' : 'file')); }); return { kind: 'formdata', fields: ks.slice(0, 30) }; }
      if (body instanceof URLSearchParams) return { kind: 'urlsearchparams', keys: Array.from(body.keys()).slice(0, 30) };
      if (body instanceof Blob) return { kind: 'blob', bytes: body.size, type: body.type };
      if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return { kind: 'binary', bytes: body.byteLength };
      return { kind: typeof body };
    } catch (e) { return { kind: 'unreadable' }; }
  }
  function scrubDeep(v, d) { d = d || 0; if (d > 5) return '…'; if (typeof v === 'string') return scrub(trunc(v, 200)); if (Array.isArray(v)) return v.slice(0, 5).map(function (x) { return scrubDeep(x, d + 1); }); if (v && typeof v === 'object') { var o = {}; Object.keys(v).slice(0, 30).forEach(function (k) { o[k] = SENS.test(k) ? '‹r›' : scrubDeep(v[k], d + 1); }); return o; } return v; }

  function readResponse(resp, entry) {
    var ct = (resp.headers.get('content-type') || '').toLowerCase();
    entry.contentType = ct; entry.respHeaders = hdrs(resp.headers); entry.status = resp.status; entry.ttfbMs = now() - entry.t0; entry.redirected = resp.redirected; entry.type = resp.type;
    var isStream = /event-stream|ndjson|x-ndjson|stream/.test(ct);
    var isJson = /json/.test(ct) && !isStream;
    if (!resp.body || !(isStream || isJson || /^text\//.test(ct))) { try { entry.bytes = +resp.headers.get('content-length') || undefined; } catch (e) {} return; }
    var rd; try { rd = resp.clone().body.getReader(); } catch (e) { return; }
    var dec = new TextDecoder(), buf = '', total = 0, text = '', ev = (entry.stream = { chunks: 0, bytes: 0, events: {}, paths: {}, samples: [], firstEventMs: null, gapsMs: null, done: false, raw: {} }), gaps = [], lastAt = performance.now(), cur = null, nEv = 0;
    function onEvent(name, dataStr) {
      nEv++;
      if (ev.firstEventMs == null) ev.firstEventMs = now() - entry.t0;
      var nm = name || 'message';
      inc(ev.events, nm);
      if (/^\s*\[DONE\]\s*$/.test(dataStr)) { inc(ev.raw, '[DONE]'); return; }
      var obj = null; try { obj = JSON.parse(dataStr); } catch (e) { inc(ev.raw, 'non-json(' + Math.min(dataStr.length, 60) + ')'); return; }
      flat(obj, nm + ':', ev.paths, '');
      if (ev.samples.length < 4 || (ev.samples.length < 12 && !ev.samples.some(function (s) { return s.event === nm && ev.samples.filter(function (x) { return x.event === nm; }).length >= 2; })))
        ev.samples.push({ event: nm, atMs: now() - entry.t0, schema: schema(obj), value: CFG.includeBodies ? scrubDeep(obj) : undefined });
      if (nEv <= 60) push('stream', { net: entry.id, event: nm, n: nEv, bytes: dataStr.length });
    }
    function feed(chunk) {
      buf += chunk;
      var lines = buf.split(/\r?\n/); buf = lines.pop();
      for (var i = 0; i < lines.length; i++) {
        var ln = lines[i];
        if (/ndjson/.test(ct)) { if (ln) onEvent('line', ln); continue; }
        if (ln === '') { if (cur && cur.data.length) onEvent(cur.event, cur.data.join('\n')); cur = null; continue; }
        if (ln.charAt(0) === ':') { inc(ev.raw, 'comment'); continue; }
        var m = /^(\w+):\s?(.*)$/.exec(ln); if (!m) continue;
        cur = cur || { event: null, data: [] };
        if (m[1] === 'event') cur.event = m[2]; else if (m[1] === 'data') cur.data.push(m[2]); else inc(ev.raw, m[1] + ':');
      }
    }
    (function pump() {
      rd.read().then(function (x) {
        if (x.done) {
          if (isStream && cur && cur.data.length) onEvent(cur.event, cur.data.join('\n'));
          if (isJson && text) { try { var j = JSON.parse(text); entry.respBody = { schema: schema(j), values: CFG.includeBodies ? scrubDeep(j) : undefined }; } catch (e) { entry.respBody = { unparsable: true, bytes: total }; } }
          ev.done = true; entry.durationMs = now() - entry.t0; entry.bytes = total; ev.bytes = total; finishGaps(); return;
        }
        var now2 = performance.now(); ev.chunks++; total += x.value.length; ev.bytes = total;
        if (gaps.length < 3000) gaps.push(Math.round(now2 - lastAt)); lastAt = now2;
        var s = dec.decode(x.value, { stream: true });
        if (isStream) feed(s); else if (total < 2 * 1048576) text += s;
        pump();
      }).catch(function (e) { ev.error = String(e && e.message || e); entry.durationMs = now() - entry.t0; finishGaps(); });
    })();
    function finishGaps() {
      if (!gaps.length) return; var g = gaps.slice(1).sort(function (a, b) { return a - b; });
      ev.gapsMs = g.length ? { n: g.length, p50: g[Math.floor(g.length * 0.5)], p95: g[Math.floor(g.length * 0.95)], max: g[g.length - 1] } : null;
    }
  }
  function sseParse(entry, ev, ct) {
    var buf = '', cur = null, nEv = 0;
    function onEvent(name, dataStr) {
      nEv++; if (ev.firstEventMs == null) ev.firstEventMs = now() - entry.t0;
      var nm = name || 'message'; inc(ev.events, nm);
      if (/^\s*\[DONE\]\s*$/.test(dataStr)) { inc(ev.raw, '[DONE]'); return; }
      var obj = null; try { obj = JSON.parse(dataStr); } catch (e) { inc(ev.raw, 'non-json(' + Math.min(dataStr.length, 60) + ')'); return; }
      flat(obj, nm + ':', ev.paths, '');
      var same = ev.samples.filter(function (x) { return x.event === nm; }).length;
      if (ev.samples.length < 6 || same < 3 || nEv % 40 === 0) { if (ev.samples.length < 40) ev.samples.push({ event: nm, n: nEv, atMs: now() - entry.t0, schema: schema(obj), value: CFG.includeBodies ? scrubDeep(obj) : undefined }); }
      if (nEv <= 60) push('stream', { net: entry.id, event: nm, n: nEv, bytes: dataStr.length });
    }
    return {
      feed: function (chunk) {
        buf += chunk; var lines = buf.split(/\r?\n/); buf = lines.pop();
        for (var i = 0; i < lines.length; i++) {
          var ln = lines[i];
          if (/ndjson/.test(ct)) { if (ln) onEvent('line', ln); continue; }
          if (ln === '') { if (cur && cur.data.length) onEvent(cur.event, cur.data.join('\n')); cur = null; continue; }
          if (ln.charAt(0) === ':') { inc(ev.raw, 'comment'); continue; }
          var m = /^(\w+):\s?(.*)$/.exec(ln); if (!m) continue;
          cur = cur || { event: null, data: [] };
          if (m[1] === 'event') cur.event = m[2]; else if (m[1] === 'data') cur.data.push(m[2]); else inc(ev.raw, m[1] + ':');
        }
      },
      end: function () { if (cur && cur.data.length) onEvent(cur.event, cur.data.join('\n')); cur = null; }
    };
  }
  function hookNetwork() {
    var of = W.fetch;
    if (of) {
      W.fetch = function (input, init) {
        var entry;
        try {
          var isReq = typeof Request !== 'undefined' && input instanceof Request;
          entry = netEntry('fetch', ((init && init.method) || (isReq && input.method) || 'GET').toUpperCase(), isReq ? input.url : String(input));
          entry.reqHeaders = hdrs((init && init.headers) || (isReq && input.headers));
          entry.reqBody = bodyShape(init && init.body);
          if (init && init.signal) entry.hasAbortSignal = true;
          entry.credentials = (init && init.credentials) || (isReq && input.credentials) || undefined;
        } catch (e) {}
        var p = of.apply(this, arguments);
        if (entry) p.then(function (resp) { safe(function () { readResponse(resp, entry); }); }, function (err) { entry.error = String(err && err.name || err); entry.aborted = err && err.name === 'AbortError'; entry.durationMs = now() - entry.t0; });
        return p;
      };
      unhook.push(function () { W.fetch = of; });
    }
    var XO = XMLHttpRequest.prototype, oo = XO.open, os = XO.send, oh = XO.setRequestHeader;
    XO.open = function (m, u) { try { this.__dhR = netEntry('xhr', String(m).toUpperCase(), String(u)); this.__dhR.reqHeaders = {}; } catch (e) {} return oo.apply(this, arguments); };
    XO.setRequestHeader = function (k, v) { try { if (this.__dhR) this.__dhR.reqHeaders[String(k).toLowerCase()] = (SENS.test(k) || scrub(v) !== String(v)) ? '‹r›' : trunc(String(v), 100); } catch (e) {} return oh.apply(this, arguments); };
    XO.send = function (body) {
      var x = this, e = x.__dhR;
      if (e) {
        e.reqBody = bodyShape(body);
        x.addEventListener('readystatechange', function () { if (x.readyState === 2) { e.ttfbMs = now() - e.t0; e.status = x.status; e.contentType = x.getResponseHeader('content-type'); } });
        x.addEventListener('loadend', function () { e.durationMs = now() - e.t0; e.status = x.status; e.xhrType = x.responseType;
          try { if ((x.responseType === '' || x.responseType === 'text') && /json/.test(x.getResponseHeader('content-type') || '') && x.responseText.length < 2097152) e.respBody = { schema: schema(JSON.parse(x.responseText)) }; e.bytes = (x.responseText || '').length; } catch (er) {} });
        var fed = 0, xs = null;
        function xfeed() {
          if (x.responseType !== '' && x.responseType !== 'text') return;
          var ct = (x.getResponseHeader('content-type') || '').toLowerCase(); if (!/event-stream|ndjson/.test(ct)) return;
          if (!xs) { e.contentType = ct; xs = e.stream = { chunks: 0, bytes: 0, events: {}, paths: {}, samples: [], firstEventMs: null, done: false, raw: {} }; xs.__p = sseParse(e, xs, ct); }
          var t = x.responseText; if (t.length > fed) { var nowT = performance.now(); xs.chunks++; (xs.__g = xs.__g || []).push(Math.round(nowT - (xs.__l || nowT))); xs.__l = nowT; xs.__p.feed(t.slice(fed)); fed = t.length; xs.bytes = fed; }
        }
        x.addEventListener('progress', xfeed);
        x.addEventListener('loadend', function () { try { xfeed(); if (xs) { xs.__p.end(); xs.done = true; var g = (xs.__g || []).slice(1).sort(function (a, b) { return a - b; }); if (g.length) xs.gapsMs = { n: g.length, p50: g[Math.floor(g.length * .5)], p95: g[Math.floor(g.length * .95)], max: g[g.length - 1] }; delete xs.__g; delete xs.__l; delete xs.__p; } } catch (er) {} });
        x.addEventListener('error', function () { e.error = 'xhr-error'; }); x.addEventListener('abort', function () { e.aborted = true; });
      }
      return os.apply(this, arguments);
    };
    unhook.push(function () { XO.open = oo; XO.send = os; XO.setRequestHeader = oh; });
    if (W.WebSocket) {
      var OW = W.WebSocket;
      var PW = function (url, protocols) {
        var ws = protocols === undefined ? new OW(url) : new OW(url, protocols);
        var rec = { id: ++S.netSeq, url: redactUrl(url), protocols: protocols || null, t0: now(), events: [], sent: 0, recv: 0, shapes: {} };
        if (S.wsList.length < 20) S.wsList.push(rec);
        ws.addEventListener('open', function () { rec.openMs = now() - rec.t0; rec.protocol = ws.protocol; rec.extensions = ws.extensions; });
        ws.addEventListener('close', function (e) { rec.closed = { code: e.code, reason: trunc(e.reason, 60), clean: e.wasClean, atMs: now() - rec.t0 }; });
        ws.addEventListener('error', function () { rec.error = true; });
        ws.addEventListener('message', function (e) { rec.recv++; shapeOf(rec, 'in', e.data); });
        var os2 = ws.send; ws.send = function (d) { rec.sent++; shapeOf(rec, 'out', d); return os2.apply(this, arguments); };
        return ws;
      };
      function shapeOf(rec, dir, d) {
        try {
          var key = dir + ':' + (typeof d === 'string' ? 'text' : 'binary'); rec.shapes[key] = rec.shapes[key] || { n: 0, bytes: 0, samples: [] };
          var sh = rec.shapes[key]; sh.n++; sh.bytes += (d.length || d.byteLength || d.size || 0);
          if (typeof d === 'string' && sh.samples.length < 3) { try { sh.samples.push(schema(JSON.parse(d))); } catch (e) { sh.samples.push('text(' + d.length + ')'); } }
          push('ws', { id: rec.id, dir: dir, size: d.length || d.byteLength || d.size || 0 });
        } catch (e) {}
      }
      PW.prototype = OW.prototype; ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) { PW[k] = OW[k]; });
      W.WebSocket = PW; unhook.push(function () { W.WebSocket = OW; });
    }
    if (W.EventSource) {
      var OE = W.EventSource;
      var PE = function (url, cfg) {
        var es = new OE(url, cfg), e = netEntry('eventsource', 'GET', url); e.stream = { events: {}, paths: {}, samples: [] };
        es.addEventListener('open', function () { e.status = 200; e.ttfbMs = now() - e.t0; }); es.addEventListener('error', function () { e.error = 'es-error'; });
        var oae = es.addEventListener;
        es.addEventListener('message', function (m) { inc(e.stream.events, 'message'); try { flat(JSON.parse(m.data), 'message:', e.stream.paths, ''); } catch (x) {} });
        return es;
      };
      PE.prototype = OE.prototype; W.EventSource = PE; unhook.push(function () { W.EventSource = OE; });
    }
    if (navigator.sendBeacon) { var ob = navigator.sendBeacon; navigator.sendBeacon = function (u, d) { var e = netEntry('beacon', 'POST', u); e.reqBody = bodyShape(typeof d === 'string' ? d : d); return ob.apply(navigator, arguments); }; unhook.push(function () { navigator.sendBeacon = ob; }); }
    safe(function () {
      new PerformanceObserver(function (list) {
        list.getEntries().forEach(function (r) {
          if (r.initiatorType === 'fetch' || r.initiatorType === 'xmlhttprequest') return;
          S.resources = S.resources || {};
          var k = r.initiatorType + ' ' + redactUrl(r.name).replace(/\?.*$/, '');
          if (Object.keys(S.resources).length < 300) S.resources[k] = { t: Math.round(r.startTime - 0), durationMs: Math.round(r.duration), transferBytes: r.transferSize, encodedBytes: r.encodedBodySize, protocol: r.nextHopProtocol };
        });
      }).observe({ type: 'resource', buffered: true });
    });
  }

  /* ───────────── events, logic hooks ───────────── */
  function sigFull(el) { if (!el || el.nodeType !== 1) return sig(el); var s = path(el, 4); var al = el.getAttribute('aria-label'); if (al) s += ' {' + trunc(al, 30) + '}'; var d = svgPath(el); if (d) s += ' <svg ' + d.slice(0, 12) + '>'; return s; }
  function hookEvents() {
    function on(target, type, fn, opts) { target.addEventListener(type, fn, opts || true); unhook.push(function () { target.removeEventListener(type, fn, opts || true); }); }
    on(DOC, 'click', function (e) {
      var tgt = e.target, ev = { target: sigFull(tgt), button: e.button, trusted: e.isTrusted, x: Math.round(e.clientX), y: Math.round(e.clientY), label: txt(tgt && tgt.textContent && tgt.textContent.length < 60 ? tgt.textContent : '', 40) };
      var send = safe(function () { return tgt.closest(SELECTORS.sendButton); }); if (send) ev.sendButtonState = composerState().icon;
      push('click', ev); setTimeout(function () { ev.defaultPrevented = e.defaultPrevented; }, 0);
    });
    on(DOC, 'keydown', function (e) {
      var ev = { key: e.key.length > 1 ? e.key : 'char', mods: (e.ctrlKey ? 'C' : '') + (e.shiftKey ? 'S' : '') + (e.altKey ? 'A' : '') + (e.metaKey ? 'M' : ''), composing: e.isComposing, target: sig(e.target), trusted: e.isTrusted };
      if (e.key.length > 1 || e.ctrlKey || e.metaKey) { push('key', ev); if (e.key === 'Enter') setTimeout(function () { ev.defaultPrevented = e.defaultPrevented; ev.textareaEmptyAfter = safe(function () { return !DOC.querySelector('textarea').value; }); }, 60); }
    });
    on(DOC, 'beforeinput', function (e) { push('input', { type: e.inputType, len: (e.data || '').length, target: sig(e.target), composing: e.isComposing }); });
    ['paste', 'copy', 'cut'].forEach(function (t) { on(DOC, t, function (e) { push('clipboard', { type: t, target: sig(e.target), types: safe(function () { return Array.prototype.slice.call(e.clipboardData.types); }), size: safe(function () { return (e.clipboardData.getData('text') || '').length; }) }); }); });
    on(DOC, 'focusin', function (e) { push('focus', { in: sig(e.target) }); });
    on(DOC, 'submit', function (e) { push('click', { submit: sig(e.target) }); });
    on(DOC, 'pointerdown', function (e) { push('pointer', { type: e.pointerType, target: path(e.target, 2) }); });
    var lastScroll = 0;
    on(W, 'scroll', function (e) { var t = now(); if (t - lastScroll < 300) return; lastScroll = t; var el = e.target; push('scroll', { target: el === DOC ? 'document' : sig(el), top: Math.round(el === DOC ? W.scrollY : el.scrollTop), h: el === DOC ? DOC.documentElement.scrollHeight : el.scrollHeight }); });
    on(DOC, 'visibilitychange', function () { push('lifecycle', { visibility: DOC.visibilityState }); });
    ['resize', 'orientationchange', 'online', 'offline', 'popstate', 'hashchange', 'pagehide', 'pageshow', 'freeze', 'resume', 'beforeunload'].forEach(function (t) {
      on(W, t, function () { push('lifecycle', { type: t, w: W.innerWidth, h: W.innerHeight, url: t === 'popstate' || t === 'hashchange' ? redactUrl(location.href) : undefined }); if (t === 'resize' || t === 'orientationchange') layoutSnapSoon('resize'); if (t === 'pagehide' || t === 'beforeunload') checkpoint(true); });
    });
    if (W.visualViewport) on(W.visualViewport, 'resize', function () { var v = W.visualViewport; push('vv', { h: Math.round(v.height), w: Math.round(v.width), top: Math.round(v.offsetTop), scale: v.scale, keyboardGuess: (W.innerHeight - v.height) > 120 }); layoutSnapSoon('visualViewport'); });
    on(W, 'securitypolicyviolation', function (e) { push('error', { csp: e.violatedDirective, blocked: redactUrl(e.blockedURI || ''), sample: trunc(e.sample || '', 60) }); });
    on(W, 'message', function (e) { var k = redactOrigin(e.origin) + ' ' + (typeof e.data === 'string' ? 'str' : JSON.stringify(Object.keys(e.data || {}).slice(0, 8))); var rec = S.postMsgs[k] = S.postMsgs[k] || { n: 0, sample: schema(safe(function () { return typeof e.data === 'string' ? JSON.parse(e.data) : e.data; }, 'unparsable')) }; rec.n++; });
    function redactOrigin(o) { return String(o || ''); }
    var ps = history.pushState, rs = history.replaceState;
    history.pushState = function (st, t, u) { push('route', { type: 'pushState', url: u != null ? redactUrl(u) : null }); setTimeout(function () { snapshotSoon('route'); probe('route'); }, 600); return ps.apply(this, arguments); };
    history.replaceState = function (st, t, u) { push('route', { type: 'replaceState', url: u != null ? redactUrl(u) : null }); return rs.apply(this, arguments); };
    unhook.push(function () { history.pushState = ps; history.replaceState = rs; });
    /* errors and console */
    on(W, 'error', function (e) {
      if (e.target && e.target !== W && e.target.tagName) { push('error', { resource: e.target.tagName.toLowerCase(), src: redactUrl(e.target.src || e.target.href || '') }); return; }
      var rec = { msg: trunc(scrub(e.message || ''), 200), file: redactUrl(e.filename || ''), line: e.lineno, col: e.colno, stack: trunc(scrub(String(e.error && e.error.stack || '')), 600) };
      if (S.errors.length < 200) S.errors.push({ t: now(), type: 'error', rec: rec }); push('error', { msg: rec.msg });
    });
    on(W, 'unhandledrejection', function (e) { var r = e.reason; var rec = { msg: trunc(scrub(String(r && r.message || r)), 200), stack: trunc(scrub(String(r && r.stack || '')), 600) }; if (S.errors.length < 200) S.errors.push({ t: now(), type: 'unhandledrejection', rec: rec }); push('error', { rejection: rec.msg }); });
    ['log', 'info', 'warn', 'error', 'debug'].forEach(function (lv) {
      var o = console[lv]; if (!o) return;
      console[lv] = function () {
        try {
          var msg = Array.prototype.map.call(arguments, function (a) { return typeof a === 'string' ? a : (a instanceof Error ? a.message : safe(function () { return typeof a === 'object' ? '{' + Object.keys(a).slice(0, 6).join(',') + '}' : String(a); }, '?')); }).join(' ');
          var key = lv + ' ' + msg.slice(0, 70).replace(/\d+/g, '#');
          var rec = S.consoleMap[key];
          if (!rec) { if (Object.keys(S.consoleMap).length < 300) rec = S.consoleMap[key] = { level: lv, n: 0, firstT: now(), sample: CFG.includeText ? trunc(scrub(msg), 240) : trunc(scrub(msg).replace(/"[^"]{12,}"/g, '"…"'), 120) }; }
          if (rec) { rec.n++; rec.lastT = now(); } push('console', { level: lv });
        } catch (e) {}
        return o.apply(console, arguments);
      };
      unhook.push(function () { console[lv] = o; });
    });
    /* page logic: which listeners get registered where */
    var oal = EventTarget.prototype.addEventListener;
    EventTarget.prototype.addEventListener = function (type, fn, opts) {
      try {
        if (!inHost(this) && !paused) {
          var tg = sig(this), rec = S.listeners[tg];
          if (!rec && Object.keys(S.listeners).length < 220) rec = S.listeners[tg] = { types: {}, samples: {} };
          if (rec) {
            inc(rec.types, type);
            if (/^(keydown|keypress|beforeinput|paste|submit|compositionend)$/.test(type) && !rec.samples[type] && typeof fn === 'function' && Object.keys(rec.samples).length < 3)
              rec.samples[type] = { len: fn.toString().length, head: trunc(fn.toString().replace(/\s+/g, ' '), 320), passive: !!(opts && opts.passive), capture: !!(opts === true || (opts && opts.capture)) };
          }
        }
      } catch (e) {}
      return oal.apply(this, arguments);
    };
    unhook.push(function () { EventTarget.prototype.addEventListener = oal; });
    var si = W.setInterval, st = W.setTimeout;
    W.setInterval = function (fn, d) { try { if (S.timers.intervals.length < 60) S.timers.intervals.push({ t: now(), delay: d, caller: callerOf() }); } catch (e) {} return si.apply(this, arguments); };
    W.setTimeout = function (fn, d) { try { var b = d == null ? 0 : d < 10 ? '<10' : d < 100 ? '<100' : d < 1000 ? '<1000' : d < 10000 ? '<10s' : '>=10s'; inc(S.timers.timeoutDelays, b); } catch (e) {} return st.apply(this, arguments); };
    unhook.push(function () { W.setInterval = si; W.setTimeout = st; });
    function callerOf() { var s = String(new Error().stack || '').split('\n')[3] || ''; return trunc(redactUrl((s.match(/(https?:\/\/[^\s)]+)/) || [])[1] || s.trim()), 100); }
    var sw = Storage.prototype.setItem, sr = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (k, v) { try { var key = (this === W.localStorage ? 'local:' : 'session:') + (idish(k) ? '‹id›' : trunc(k, 50)); var r = S.storageWrites[key] = S.storageWrites[key] || { writes: 0, bytes: 0, kind: storageKind(String(v)), firstT: now() }; r.writes++; r.bytes = String(v).length; r.lastT = now(); } catch (e) {} return sw.apply(this, arguments); };
    Storage.prototype.removeItem = function (k) { try { var key = (this === W.localStorage ? 'local:' : 'session:') + (idish(k) ? '‹id›' : trunc(k, 50)); var r = S.storageWrites[key] = S.storageWrites[key] || { writes: 0, bytes: 0 }; r.removed = (r.removed || 0) + 1; } catch (e) {} return sr.apply(this, arguments); };
    unhook.push(function () { Storage.prototype.setItem = sw; Storage.prototype.removeItem = sr; });
    ['scrollIntoView', 'scrollTo'].forEach(function (fnName) {
      var o = Element.prototype[fnName]; if (!o) return;
      Element.prototype[fnName] = function () { try { inc(S.scrollCalls = S.scrollCalls || {}, fnName + ' ' + sig(this)); } catch (e) {} return o.apply(this, arguments); };
      unhook.push(function () { Element.prototype[fnName] = o; });
    });
    if (W.Worker) { var OWk = W.Worker; W.Worker = function (u, o) { if (S.workers.length < 20) S.workers.push({ t: now(), url: redactUrl(String(u)), type: o && o.type }); return new OWk(u, o); }; W.Worker.prototype = OWk.prototype; unhook.push(function () { W.Worker = OWk; }); }
    safe(function () {
      var md = navigator.mediaDevices, g = md && md.getUserMedia;
      if (g) { md.getUserMedia = function (c) { push('media', { constraints: Object.keys(c || {}) }); return g.apply(md, arguments); }; unhook.push(function () { md.getUserMedia = g; }); }
      var cw = navigator.clipboard && navigator.clipboard.writeText;
      if (cw) { navigator.clipboard.writeText = function (t) { push('clipboard', { api: 'writeText', size: String(t).length }); return cw.apply(navigator.clipboard, arguments); }; unhook.push(function () { navigator.clipboard.writeText = cw; }); }
    });
    var cd = W.customElements && customElements.define;
    if (cd) { customElements.define = function (n) { S.definedCustomElements = S.definedCustomElements || []; if (S.definedCustomElements.length < 60) S.definedCustomElements.push(n); return cd.apply(customElements, arguments); }; unhook.push(function () { customElements.define = cd; }); }
  }

  /* ───────────── mutations ───────────── */
  var settleTimer = 0, snapTimer = 0, layoutTimer = 0;
  function snapshotSoon(label) { clearTimeout(snapTimer); snapTimer = setTimeout(function () { if (!stopped) snapshot(label); }, 900); }
  function layoutSnapSoon(label) { clearTimeout(layoutTimer); layoutTimer = setTimeout(function () { if (!stopped) layoutSnap(label); }, 400); }
  function flushBucket() { var b = S.mutBucket; if (b && (b.adds || b.rem || b.attrs || b.chars)) { var tops = Object.keys(b.targets).sort(function (x, y) { return b.targets[y] - b.targets[x]; }).slice(0, 3).map(function (k) { return k + '×' + b.targets[k]; }); push('mut', { adds: b.adds, removes: b.rem, attrs: b.attrs, chars: b.chars, top: tops }); } S.mutBucket = null; }
  function hookMutations() {
    var mo = new MutationObserver(function (recs) {
      if (paused) return;
      var sec = Math.floor(now() / 1000);
      if (!S.mutBucket || S.mutBucket.sec !== sec) { flushBucket(); S.mutBucket = { sec: sec, adds: 0, rem: 0, attrs: 0, chars: 0, targets: {} }; }
      var b = S.mutBucket;
      for (var i = 0; i < recs.length; i++) {
        var r = recs[i]; if (inHost(r.target)) continue;
        if (r.type === 'childList') {
          b.adds += r.addedNodes.length; b.rem += r.removedNodes.length;
          for (var j = 0; j < r.addedNodes.length && j < 4; j++) { var n = r.addedNodes[j]; if (n.nodeType === 1 && !inHost(n)) noteNovel(n); }
          if (b.adds + b.rem < 400) inc(b.targets, sig(r.target));
        } else if (r.type === 'attributes') {
          b.attrs++; var an = r.attributeName;
          if (an !== 'style' && S.attrTransitions && Object.keys(S.attrTransitions).length < 320 && !inHost(r.target)) {
            var key = sig(r.target) + ' @' + an, rec = S.attrTransitions[key] || (S.attrTransitions[key] = { n: 0, samples: [] });
            rec.n++; var to = r.target.getAttribute(an);
            if (rec.samples.length < 4) { var pair = attrVal(r.oldValue == null ? '∅' : r.oldValue) + ' → ' + attrVal(to == null ? '∅' : to); if (rec.samples.indexOf(pair) < 0) rec.samples.push(pair); }
          }
          if (an === 'class' && (r.target === DOC.body || r.target === DOC.documentElement)) captureCssSoon();
        } else b.chars++;
      }
      clearTimeout(settleTimer);
      settleTimer = setTimeout(function () { if (stopped) return; scanMessages('settle'); probe('settle'); snapshotSoon('settle'); }, 800);
    });
    mo.observe(DOC, { subtree: true, childList: true, attributes: true, characterData: true, attributeOldValue: true });
    unhook.push(function () { mo.disconnect(); flushBucket(); });
  }
  var cssTimer = 0; function captureCssSoon() { clearTimeout(cssTimer); cssTimer = setTimeout(function () { captureCss('theme change'); }, 500); }
  function noteNovel(n) {
    var k = sig(n); if (S.novel[k]) { S.novel[k].n++; return; }
    if (Object.keys(S.novel).length >= 160) return;
    S.novel[k] = { n: 1, firstT: now(), parent: sig(n.parentElement), skeleton: skeleton(n, 3, { n: 30, cut: false }).tree };
  }

  /* ───────────── performance ───────────── */
  function hookPerf() {
    function observe(type, cb, extra) { safe(function () { var o = new PerformanceObserver(function (l) { l.getEntries().forEach(cb); }); var cfg = { type: type, buffered: true }; if (extra) for (var k in extra) cfg[k] = extra[k]; o.observe(cfg); unhook.push(function () { o.disconnect(); }); }); }
    observe('longtask', function (e) { S.perf.longtasks++; S.perf.longtaskMs += Math.round(e.duration); if (S.perf.longtasks <= 40) push('vitals', { longtask: Math.round(e.duration), at: Math.round(e.startTime) }); });
    observe('layout-shift', function (e) { if (!e.hadRecentInput) S.perf.layoutShift += e.value; });
    observe('largest-contentful-paint', function (e) { S.perf.lcp = { ms: Math.round(e.startTime), el: e.element ? sig(e.element) : null }; });
    observe('paint', function (e) { S.perf[e.name] = Math.round(e.startTime); });
    observe('event', function (e) { if (e.duration >= 100) { S.perf.slowEvents = S.perf.slowEvents || []; if (S.perf.slowEvents.length < 40) S.perf.slowEvents.push({ type: e.name, ms: Math.round(e.duration), target: e.target ? sig(e.target) : null, at: Math.round(e.startTime) }); } }, { durationThreshold: 100 });
    safe(function () { var nav = performance.getEntriesByType('navigation')[0]; if (nav) S.perf.navigation = { type: nav.type, domContentLoaded: Math.round(nav.domContentLoadedEventEnd), load: Math.round(nav.loadEventEnd), transferKB: Math.round(nav.transferSize / 1024) }; });
    var last = performance.now(), raf = 0;
    (function frame(ts) { if (stopped) return; if (!DOC.hidden) { var d = ts - last; if (d > 0 && d < 5000) { var f = S.perf.frames; f.n++; if (d > 50) f.over50++; if (d > 100) f.over100++; if (d > f.worst) f.worst = Math.round(d); } } last = ts; raf = requestAnimationFrame(frame); })(performance.now());
    unhook.push(function () { cancelAnimationFrame(raf); });
    intervals.push(setInterval(function () {
      if (paused || DOC.hidden) return;
      var v = { domNodes: DOC.getElementsByTagName('*').length };
      if (performance.memory) { v.heapMB = Math.round(performance.memory.usedJSHeapSize / 1048576); v.heapLimitMB = Math.round(performance.memory.jsHeapSizeLimit / 1048576); }
      push('vitals', v);
    }, 5000));
  }

  /* ───────────── checkpoint (survives a page reload) ───────────── */
  var cpDirty = true, cpBusy = false;
  function idb(fn) { try { var rq = indexedDB.open('dh-recon', 1); rq.onupgradeneeded = function () { rq.result.createObjectStore('cp'); }; rq.onsuccess = function () { try { fn(rq.result); } catch (e) {} }; } catch (e) {} }
  function checkpoint(force) {
    if (cpBusy || (!cpDirty && !force) || stopped) return;
    cpBusy = true;
    try {
      var json = JSON.stringify(build('checkpoint'));
      idb(function (db) { var tx = db.transaction('cp', 'readwrite'); tx.objectStore('cp').put({ at: Date.now(), json: json }, 'last'); tx.oncomplete = function () { db.close(); cpBusy = false; cpDirty = false; }; tx.onerror = function () { cpBusy = false; }; });
    } catch (e) { cpBusy = false; }
  }
  function recoverPrevious(cb) {
    idb(function (db) { var g = db.transaction('cp').objectStore('cp').get('last'); g.onsuccess = function () { db.close(); cb(g.result || null); }; g.onerror = function () { cb(null); }; });
  }

  /* ───────────── build the report ───────────── */
  function topObj(m, k) { return Object.keys(m).sort(function (a, b) { return (m[b].n || m[b]) - (m[a].n || m[a]); }).slice(0, k).reduce(function (o, key) { o[key] = m[key]; return o; }, {}); }
  function analyse() {
    var f = [], pr = S.probes.length ? S.probes[S.probes.length - 1].counts : {}, first = S.probes[0] ? S.probes[0].counts : {};
    var maxOf = function (key) { return S.probes.reduce(function (m, p) { return Math.max(m, p.counts[key] || 0); }, 0); };
    Object.keys(SELECTORS).forEach(function (k) { if (['message', 'markdown', 'assistantMain', 'textarea', 'sendButton', 'virtualListItem'].indexOf(k) >= 0 && maxOf(k) === 0) f.push('SELECTOR MISSING: ' + k + ' (' + SELECTORS[k] + ') matched nothing during the whole recording; the harness depends on it.'); });
    var states = Object.keys(S.composer.states);
    if (states.indexOf('send|false') < 0 && states.indexOf('send|null') < 0 && S.composer.transitions.length) f.push('Send icon prefix M8.3125 was never seen; observed icons: ' + S.composer.transitions.map(function (t) { return t.state.iconPrefix; }).filter(function (v, i, a) { return v && a.indexOf(v) === i; }).join(', '));
    var unknown = S.composer.transitions.filter(function (t) { return t.state.icon === 'unknown'; }).map(function (t) { return t.state.iconPrefix; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    if (unknown.length) f.push('Unrecognised send-button icon paths (new states?): ' + unknown.join(' | '));
    var msgs = Object.keys(S.msgItems).map(function (k) { return S.msgItems[k]; });
    var asst = msgs.filter(function (m) { return m.role === 'assistant'; });
    var withCode = asst.filter(function (m) { return m.codeBlocks > 0; });
    if (withCode.length) {
      var fencesVisible = withCode.filter(function (m) { return m.fencesVisibleInText; }).length;
      f.push('Code fences visible in textContent: ' + fencesVisible + '/' + withCode.length + ' assistant replies with code (0 means the page strips the ``` markers, so fence-based parsing cannot work on textContent).');
      var labels = {}; withCode.forEach(function (m) { (m.codeBlockDetail || []).forEach(function (c) { if (c.headerLabel) inc(labels, c.headerLabel); }); });
      f.push('Code block header labels seen: ' + JSON.stringify(labels));
      var tail = withCode.map(function (m) { return m.charsAfterLastCodeBlock; }).filter(function (v) { return v >= 0; });
      if (tail.length) f.push('Characters after the last code block: min ' + Math.min.apply(null, tail) + ', max ' + Math.max.apply(null, tail) + ' (the harness treats any trailing prose as a quoted example).');
    }
    var tm = asst.filter(function (m) { return m.toolMarkupInText; }); if (tm.length) f.push('Tool markup found in ' + tm.length + ' reply(s); in rendered HTML: ' + tm.filter(function (m) { return m.toolMarkupInHtml; }).length + '.');
    var streams = S.net.filter(function (n) { return n.stream && n.stream.chunks; });
    streams.slice(0, 6).forEach(function (n) { f.push('STREAM ' + n.kind + ' ' + n.method + ' ' + n.url + ' [' + n.contentType + '] events=' + JSON.stringify(n.stream.events) + ' chunks=' + n.stream.chunks + ' ttfb=' + n.ttfbMs + 'ms' + (n.stream.gapsMs ? ' gap p50/p95=' + n.stream.gapsMs.p50 + '/' + n.stream.gapsMs.p95 + 'ms' : '')); });
    if (S.perf.frames.n) f.push('Frames: ' + S.perf.frames.n + ' total, ' + S.perf.frames.over50 + ' over 50ms, ' + S.perf.frames.over100 + ' over 100ms, worst ' + S.perf.frames.worst + 'ms; long tasks: ' + S.perf.longtasks + ' (' + S.perf.longtaskMs + 'ms).');
    if (S.errors.length) f.push(S.errors.length + ' page error(s) were recorded; see errors.');
    var clashes = (S.cssByTheme && Object.keys(S.cssByTheme)).length; f.push('Themes captured: ' + clashes + ' (switch theme while recording to capture the other one).');
    if (S.harness && S.harness.present) f.push('DHarness bridge present with ' + S.harness.bridgeMethods.length + ' methods; shim markers: ' + JSON.stringify(S.harness.markers)); else f.push('DHarness bridge NOT present (normal in a desktop browser).');
    if (Object.keys(S.dropped).length) f.push('Some records were dropped by size limits: ' + JSON.stringify(S.dropped));
    return f;
  }
  function build(reason) {
    var end = new Date();
    var summaryFindings = safe(analyse, ['analysis failed']);
    return {
      tool: { name: 'dharness-recon', version: VERSION, reason: reason },
      meta: { started: STARTED.toISOString(), ended: end.toISOString(), durationMs: now(), config: CFG, recordsDropped: S.dropped, eventCounts: S.counts, notes: S.notes,
        howToRead: 'timeline[].t is ms since start. network[] has request/response shapes and stream formats. messages.items[] shows how each reply is built in the DOM. composer shows the send/stop button state machine. summary.findings is an automatic digest.' },
      summary: { findings: summaryFindings },
      env: S.env, harness: S.harness, selectorProbes: S.probes,
      composer: S.composer, messages: { templates: S.msgTemplates, templateUse: S.msgTemplatesUse, items: S.msgOrder.map(function (k) { return S.msgItems[k]; }), streamingSeries: S.streamSeries },
      network: S.net, websockets: S.wsList, resourceLoads: S.resources, postMessages: S.postMsgs,
      timeline: S.events,
      domSnapshots: S.snapshots, classCensus: S.classCensus, attributeCensus: S.attrCensus, customElements: S.customElements, definedCustomElements: S.definedCustomElements, domStats: S.domStats,
      svgIcons: S.svgIcons, novelNodes: S.novel, attributeTransitions: topObj(S.attrTransitions, 160),
      css: S.cssByTheme, layout: S.layouts,
      logic: { listeners: S.listeners, timers: S.timers, scrollCalls: S.scrollCalls, storageWrites: S.storageWrites, workers: S.workers },
      storage: S.storage, globals: S.globals, scripts: S.scripts,
      console: S.consoleMap, errors: S.errors, performance: S.perf
    };
  }

  /* ───────────── saving ───────────── */
  function stamp() { var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()); }
  function save(json, name, done) {
    var gz = json.length > CFG.gzipOverBytes && typeof CompressionStream !== 'undefined';
    function out(blob, fname) {
      var via = 'browser download';
      try {
        if (W.DHarness && typeof W.DHarness.saveFile === 'function' && !gz) { var r = W.DHarness.saveFile(fname, json, 'application/json'); via = 'app: ' + trunc(String(r), 80); done({ name: fname, bytes: blob.size, via: via, blob: blob }); return; }
      } catch (e) {}
      try { var a = DOC.createElement('a'); a.href = URL.createObjectURL(blob); a.download = fname; a.style.display = 'none'; DOC.body.appendChild(a); a.click(); setTimeout(function () { a.remove(); URL.revokeObjectURL(a.href); }, 4000); } catch (e) { via = 'failed: ' + e; }
      done({ name: fname, bytes: blob.size, via: via, blob: blob });
    }
    if (gz) {
      new Response(new Blob([json]).stream().pipeThrough(new CompressionStream('gzip'))).blob().then(function (b) { out(b, name + '.gz'); }, function () { out(new Blob([json], { type: 'application/json' }), name); });
    } else out(new Blob([json], { type: 'application/json' }), name);
  }

  /* ───────────── control panel (shadow DOM, excluded from every capture) ───────────── */
  function buildUi() {
    host = DOC.createElement('div'); host.id = '__dh_recon_host'; host.style.cssText = 'all:initial;position:fixed;top:42%;right:4px;z-index:2147483647';
    var sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = '<style>' +
      ':host{all:initial}*{box-sizing:border-box;font:13px/1.35 system-ui,-apple-system,sans-serif}' +
      '.fab{position:relative;width:26px;height:26px;margin-left:auto;border-radius:50%;background:#1c1b1aD9;border:1px solid #ffffff30;box-shadow:0 2px 10px #0006;display:flex;align-items:center;justify-content:center;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;opacity:.8}.fab:hover,.fab.open{opacity:1}.fab .dot{width:10px;height:10px}.fab.paused .dot{animation:none;background:#aaa}.fab.done .dot{animation:none;background:#6fcf97}' +
      '.wrap{position:absolute;width:max-content;max-width:calc(100vw - 16px)}.wrap[hidden]{display:none}' +
      '.bar{display:flex;align-items:center;gap:8px;padding:5px 5px 5px 12px;border-radius:999px;background:#1c1b1a;color:#f3efe9;border:1px solid #ffffff22;box-shadow:0 8px 28px #0006;max-width:calc(100vw - 20px)}' +
      '.dot{width:10px;height:10px;border-radius:50%;background:#ff4d4d;animation:p 1.1s infinite}.paused .dot{animation:none;background:#aaa}@keyframes p{50%{opacity:.25}}' +
      '.t{font-variant-numeric:tabular-nums;font-weight:700}.c{color:#b9b3aa;font-size:12px;white-space:nowrap}' +
      'button{border:1px solid #ffffff2e;background:#2b2927;color:#f3efe9;border-radius:999px;min-height:32px;padding:0 11px;font-weight:600;cursor:pointer;white-space:nowrap}' +
      'button.go{background:#e08a68;border-color:#e08a68;color:#1c1b1a}button:active{transform:scale(.97)}' +
      '.panel{margin-top:8px;padding:12px;border-radius:14px;background:#1c1b1a;color:#f3efe9;border:1px solid #ffffff22;box-shadow:0 8px 28px #0006;width:min(340px,calc(100vw - 20px))}' +
      '.panel[hidden]{display:none}.row{display:flex;gap:8px;align-items:flex-start;margin:8px 0}.row small{display:block;color:#b9b3aa}' +
      'input[type=text]{width:100%;min-height:34px;border-radius:8px;border:1px solid #ffffff2e;background:#12110f;color:#f3efe9;padding:0 10px}' +
      '.chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}.chips button{min-height:28px;font-size:12px;padding:0 10px}' +
      '.msg{color:#b9b3aa;font-size:12px;margin-top:6px;word-break:break-word}' +
      '</style>' +
      '<div class="fab" id="fab" title="Recorder: tap to open, drag to move"><span class="dot"></span></div><div class="wrap" id="wrap" hidden>' +
      '<div class="bar" id="bar"><span class="t" id="time">00:00</span><span class="c" id="cnt">0 events</span>' +
      '<button id="more" title="Options and marks">⋯</button><button class="go" id="stop">Stop &amp; download</button><button id="hide" title="Collapse to a dot">–</button></div>' +
      '<div class="panel" id="panel" hidden>' +
      '<div style="font-weight:700">Mark what you are doing</div><div class="chips" id="chips"></div>' +
      '<input type="text" id="label" placeholder="Custom mark, then Enter"/>' +
      '<div class="row"><input type="checkbox" id="inclText"/><label for="inclText">Include message text<small>Off by default: only lengths and shapes are saved.</small></label></div>' +
      '<div class="row"><input type="checkbox" id="inclBodies"/><label for="inclBodies">Include request/response values<small>Off by default. Tokens and keys are always removed.</small></label></div>' +
      '<div class="row" style="gap:6px;flex-wrap:wrap"><button id="snap">Snapshot now</button><button id="save">Save a copy (keep recording)</button><button id="pause">Pause</button></div>' +
      '<div class="msg" id="msg"></div></div></div>';
    var $ = function (id) { return sh.getElementById(id); };
    var marks = ['sent a message', 'reply started', 'reply finished', 'reply with tool call', 'pressed stop', 'new chat', 'switched theme', 'opened keyboard'];
    marks.forEach(function (m) { var b = DOC.createElement('button'); b.textContent = m; b.onclick = function () { api.mark(m); flash('Marked: ' + m); }; $('chips').appendChild(b); });
    $('label').addEventListener('keydown', function (e) { if (e.key === 'Enter' && $('label').value.trim()) { api.mark($('label').value.trim()); flash('Marked'); $('label').value = ''; } });
    $('more').onclick = function () { $('panel').hidden = !$('panel').hidden; };
    var fab = $('fab'), wrap = $('wrap');
    function place() {
      var r = fab.getBoundingClientRect();
      wrap.style.left = wrap.style.right = wrap.style.top = wrap.style.bottom = 'auto';
      if (r.left + r.width / 2 < W.innerWidth / 2) wrap.style.left = '0'; else wrap.style.right = '0';
      if (r.top > W.innerHeight / 2) wrap.style.bottom = '32px'; else wrap.style.top = '32px';
    }
    function setOpen(o) { wrap.hidden = !o; fab.classList.toggle('open', o); if (o) place(); }
    $('hide').onclick = function () { setOpen(false); };
    var drag = null;
    fab.addEventListener('pointerdown', function (e) { var r = host.getBoundingClientRect(); drag = { x: e.clientX, y: e.clientY, l: r.left, t: r.top, moved: false }; try { fab.setPointerCapture(e.pointerId); } catch (x) {} });
    fab.addEventListener('pointermove', function (e) {
      if (!drag) return; var dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 6) return; drag.moved = true;
      host.style.right = 'auto'; host.style.left = Math.max(0, Math.min(W.innerWidth - 30, drag.l + dx)) + 'px'; host.style.top = Math.max(0, Math.min(W.innerHeight - 30, drag.t + dy)) + 'px';
      if (!wrap.hidden) place();
    });
    fab.addEventListener('pointerup', function () {
      var d = drag; drag = null; if (!d) return;
      if (d.moved) { var r = host.getBoundingClientRect(); host.style.left = (r.left + 13 < W.innerWidth / 2 ? 4 : W.innerWidth - 30) + 'px'; if (!wrap.hidden) place(); } else setOpen(wrap.hidden);
    });
    fab.addEventListener('pointercancel', function () { drag = null; });
    $('inclText').onchange = function () { CFG.includeText = $('inclText').checked; S.notes.push('includeText=' + CFG.includeText + ' at ' + now()); };
    $('inclBodies').onchange = function () { CFG.includeBodies = $('inclBodies').checked; S.notes.push('includeBodies=' + CFG.includeBodies + ' at ' + now()); };
    $('snap').onclick = function () { api.snapshot(); flash('Snapshot taken'); };
    $('pause').onclick = function () { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; $('bar').classList.toggle('paused', paused); fab.classList.toggle('paused', paused); api.mark(paused ? 'paused' : 'resumed'); };
    $('save').onclick = function () { save(JSON.stringify(build('partial')), 'dharness-recon-partial-' + stamp() + '.json', function (r) { flash('Saved ' + r.name + ' (' + Math.round(r.bytes / 1024) + ' KB) via ' + r.via); }); };
    $('stop').onclick = function () { api.stop(); };
    function flash(t) { $('msg').textContent = t; }
    var lastCount = 0;
    var timer = setInterval(function () {
      if (stopped) return; var s = Math.floor(now() / 1000); $('time').textContent = (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + ('0' + Math.floor(s / 60) % 60).slice(-2) + ':' + ('0' + s % 60).slice(-2);
      var n = 0; for (var k in S.counts) n += S.counts[k]; $('cnt').textContent = n + ' ev · ' + S.net.length + ' req';
    }, 500);
    intervals.push(timer);
    DOC.documentElement.appendChild(host);
    /* keep the panel alive if the page rebuilds <html> children */
    intervals.push(setInterval(function () { if (!stopped && !host.isConnected) DOC.documentElement.appendChild(host); }, 2000));
    return {
      touch: function () { cpDirty = true; }, flash: flash, expand: function () { setOpen(true); $('panel').hidden = false; },
      finished: function (r, recoverable) {
        $('bar').classList.add('paused'); fab.classList.add('done'); setOpen(true); $('stop').textContent = 'Download again'; $('stop').onclick = function () { save(r.json, r.name, function (x) { flash('Saved ' + x.name + ' (' + Math.round(x.bytes / 1024) + ' KB) via ' + x.via); }); };
        $('more').textContent = '✕'; $('more').onclick = function () { host.remove(); }; $('hide').remove();
        $('panel').hidden = false; $('panel').innerHTML = '<div style="font-weight:700">Recording saved</div><div class="msg">' + r.name + ' · ' + Math.round(r.bytes / 1024) + ' KB<br>via ' + r.via + '<br>Nothing left this page. If no file appeared, press “Download again”.</div>';
      }
    };
  }

  /* ───────────── public API ───────────── */
  var api = {
    version: VERSION, active: true,
    mark: function (label) { push('mark', { label: trunc(String(label), 120) }); snapshot('mark: ' + label); probe('mark: ' + label); layoutSnap('mark: ' + label); scanMessages('mark'); census(); },
    snapshot: function () { snapshot('manual'); layoutSnap('manual'); census(); captureCss('manual'); scanMessages('manual'); probe('manual'); },
    expand: function () { if (ui) ui.expand(); },
    data: function () { return build('console'); },
    stop: function () {
      if (stopped) return;
      scanMessages('stop'); census(); snapshot('stop'); layoutSnap('stop'); probe('stop'); captureCss('stop'); collectHarness(); flushBucket();
      var report = build('stop');
      stopped = true; active = false; api.active = false;
      unhook.reverse().forEach(function (f) { safe(f); }); intervals.forEach(clearInterval);
      [settleTimer, snapTimer, layoutTimer, cssTimer].forEach(clearTimeout);
      var json = JSON.stringify(report), name = 'dharness-recon-' + stamp() + '.json';
      save(json, name, function (r) {
        r.json = json; if (ui) ui.finished(r);
        idb(function (db) { var tx = db.transaction('cp', 'readwrite'); tx.objectStore('cp').delete('last'); tx.oncomplete = function () { db.close(); }; });
        console.info('[dharness-recon] saved', r.name, Math.round(r.bytes / 1024) + ' KB via ' + r.via);
      });
      return report;
    }
  };

  /* ───────────── start ───────────── */
  W.__DH_RECON__ = api;
  function start() {
    ui = buildUi();
    safe(collectEnv); safe(collectHarness); safe(collectGlobals); safe(collectScripts); safe(collectStorage);
    safe(function () { hookNetwork(); }); safe(function () { hookEvents(); }); safe(function () { hookMutations(); }); safe(function () { hookPerf(); });
    safe(function () { census(); probe('start'); snapshot('start'); captureCss('start'); layoutSnap('start'); scanMessages('start'); tickComposer(); });
    intervals.push(setInterval(function () { if (!paused) safe(tickComposer); }, 300));
    intervals.push(setInterval(function () { safe(function () { checkpoint(false); }); }, CFG.checkpointMs));
    intervals.push(setInterval(function () { if (!paused) safe(function () { census(); collectHarness(); }); }, 20000));
    recoverPrevious(function (p) { if (p && p.json && Date.now() - p.at < 6 * 3600 * 1000 && ui) { ui.flash('A recording from ' + Math.round((Date.now() - p.at) / 60000) + ' min ago was recovered. Run __DH_RECON__.saveRecovered() to download it.'); api.saveRecovered = function () { save(p.json, 'dharness-recon-recovered-' + stamp() + '.json', function (r) { ui.flash('Saved ' + r.name); }); }; } });
    console.info('%c[dharness-recon] recording. Use the ⋯ button to mark what you do; press “Stop & download” when done.', 'color:#e08a68;font-weight:bold');
  }
  if (DOC.body) start(); else DOC.addEventListener('DOMContentLoaded', start);
})();
