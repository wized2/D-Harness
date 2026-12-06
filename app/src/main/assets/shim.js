(function () {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__DS_TOOL_SHIM__) {
    if (!window.__DS_FORCE_REINJECT__) { console.log('[shim] already loaded'); return; }
    try { window.__DS_TOOL_SHIM__.stop && window.__DS_TOOL_SHIM__.stop(); } catch (e) {}
    try {
      document.getElementById('__ds_shim_style__')?.remove();
      document.getElementById('__ds_shim_fab')?.remove();
      document.getElementById('__ds_shim_panel')?.remove();
      document.getElementById('__ds_shim_toast')?.remove();
    } catch (e) {}
    try { delete window.__DS_TOOL_SHIM__; } catch (e) {}
  }

  const VERSION = '1.33.0';
  const getConvId = () => location.pathname.split('/').filter(Boolean).pop() || 'unknown';
  const CONFIG = Object.assign({
    debug: false,
    maxStorageKB: 100,
    sendTimeoutMs: 2800,
    sandboxTimeoutMs: 20000,
    dedupe: true,
    confirmSensitive: true,
    callMustBeLast: true,
    maxResultChars: 250000,
    settleMs: 180,
    scanThrottleMs: 70,
    fallbackScanMs: 320,
    hideFlashMs: 100,
    // DSML calls are parsed by tool_parse.js and answered with a 'use invoke next time' hint; these flags stay off (legacy UI)
    dsmlEnabled: false,
    dsmlPreferred: false,
    showTaskBar: false,
    autoContinue: false,
    maxAutoContinue: 500,
    maxSendAttempts: 4,
    scanLastMessages: 24,
    compactToolResults: true,
    compactMaxChars: 4000,
    hardReadBeforeEdit: false,
    slashCommands: true,
    // Stability: slower scan + settle to avoid freeze loops / stale resends
    scanThrottleMs: 400,
    fallbackScanMs: 1200,
    settleMs: 600,
  }, window.__DS_SHIM_CONFIG__ || {});
  // Persist toggles
  try {
    const saved = JSON.parse(localStorage.getItem('__ds_shim__cfg_v2') || '{}');
    if (saved && typeof saved === 'object') Object.assign(CONFIG, saved);
  } catch (_) {}
  // Legacy DSML UI toggles stay off; parsing no longer depends on them
  CONFIG.dsmlEnabled = false;
  CONFIG.dsmlPreferred = false;
  function persistConfig() {
    try {
      localStorage.setItem('__ds_shim__cfg_v2', JSON.stringify({
        debug: !!CONFIG.debug,
        dedupe: !!CONFIG.dedupe,
        confirmSensitive: !!CONFIG.confirmSensitive,
        dsmlEnabled: !!CONFIG.dsmlEnabled,
        dsmlPreferred: !!CONFIG.dsmlPreferred,
        showTaskBar: !!CONFIG.showTaskBar,
        autoContinue: !!CONFIG.autoContinue,
      }));
    } catch (_) {}
  }

  const LS = {
    done:      '__ds_shim__done_v3',
    memory:    '__ds_shim__memory_v1',
    fs:        '__ds_shim__fs_v1',
    fabPos:    '__ds_shim__fab_pos_v1',
    fabHidden: '__ds_shim__fab_hidden_v1',
  };
  const lsGet = (k, fb) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : fb; } catch { return fb; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } };

  let DONE = lsGet(LS.done, {});
  const saveDone = () => {
    const e = Object.entries(DONE);
    if (e.length > 1000) { 
      e.sort((a, b) => (b[1].t || 0) - (a[1].t || 0)); 
      DONE = Object.fromEntries(e.slice(0, 1000)); 
    }
    // Keep only small unsent payloads (enough for a resend); huge ones would blow the localStorage quota.
    for (const k in DONE) {
      const v = DONE[k];
      if (v && typeof v.payload === 'string' && v.payload.length > 20000) v.payload = v.payload.slice(0, 20000) + '\n[truncated for storage]';
    }
    if (!lsSet(LS.done, DONE)) {
      const oldest = Object.entries(DONE).sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
      DONE = Object.fromEntries(oldest.slice(Math.floor(oldest.length / 2)));
      lsSet(LS.done, DONE);
    }
  };

  // Periodic cleanup of old entries to prevent memory bloat
  const cleanupDone = () => {
    const cutoff = Date.now() - (7 * 24 * 60 * 60 * 1000); // 7 days
    const e = Object.entries(DONE);
    const filtered = e.filter(([k, v]) => (v.t || 0) > cutoff);
    if (filtered.length < e.length) {
      DONE = Object.fromEntries(filtered);
      saveDone();
      log('cleaned up', e.length - filtered.length, 'old DONE entries');
    }
  };
  setInterval(cleanupDone, 60 * 60 * 1000); // Run hourly

  const collapsedByMsg = new Map();
  for (const v of Object.values(DONE)) {
    if (v && v.mk) {
      collapsedByMsg.set(v.mk, {
        preview: v.preview || '',
        err: !v.ok,
        desc: v.desc || '',
        steps: Array.isArray(v.steps) ? v.steps : [],
        stepCount: v.stepCount || (v.steps && v.steps.length) || 0
      });
    }
  }

  function hashStr(s) {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); h1 = Math.imul(h1 ^ c, 0x01000193); h2 = Math.imul(h2 ^ c, 0x85ebca6b); }
    return (h1 >>> 0).toString(36) + (h2 >>> 0).toString(36);
  }

  const LOGS = []; const MAX_LOGS = 300;
  function pushLog(level, ...a) {
    const msg = a.map(x => typeof x === 'object' ? JSON.stringify(x) : String(x)).join(' ');
    LOGS.push({ t: Date.now(), level, msg });
    if (LOGS.length > MAX_LOGS) LOGS.shift();
  }
  const log = (...a) => { pushLog('info', ...a); if (CONFIG.debug) console.log('%c[shim]', 'color:#0af;font-weight:bold', ...a); };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const clip = (s) => {
    if (s == null) return s;
    let str;
    if (typeof s === 'string') str = s;
    else {
      try { str = JSON.stringify(s); }
      catch (_) { str = Object.prototype.toString.call(s); }
    }
    return str.length > CONFIG.maxResultChars
      ? str.slice(0, CONFIG.maxResultChars) + `…[truncated ${str.length - CONFIG.maxResultChars} chars]`
      : str;
  };

  const style = document.createElement('style');
  style.id = '__ds_shim_style__';
  const UI = window.__DH_UI__;
  style.textContent = (UI ? UI.CSS : '') + `
    #__ds_shim_fab {
      position: fixed; z-index: 2147483645;
      width: 28px; height: 28px;
      cursor: grab;
      display: flex; align-items: center; justify-content: center;
      opacity: .35;
      transition: opacity .2s ease, transform .2s ease;
      pointer-events: auto;
      touch-action: none;
      -webkit-tap-highlight-color: transparent;
      user-select: none;
    }
    #__ds_shim_fab:hover, #__ds_shim_fab:focus-visible { opacity: 1; }
    #__ds_shim_fab.dragging { opacity: 1; cursor: grabbing; transform: scale(1.15); }
    #__ds_shim_fab .ds-shim-dot {
      width: 11px; height: 11px; border-radius: 50%; background: #888;
      transition: background .25s, box-shadow .25s;
      pointer-events: none;
    }
    #__ds_shim_fab[data-status="idle"]    .ds-shim-dot { background: #4db; }
    #__ds_shim_fab[data-status="running"] .ds-shim-dot { background: #4af; animation: dsshim-pulse 1.2s ease-in-out infinite; }
    #__ds_shim_fab[data-status="error"]   .ds-shim-dot { background: #f77; }
    #__ds_shim_fab[data-status="warn"]    .ds-shim-dot { background: #fa4; }
    #__ds_shim_fab[data-status="off"]     .ds-shim-dot { background: #888; }
    @keyframes dsshim-pulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(68,170,255,0.55); }
      50%      { box-shadow: 0 0 0 7px rgba(68,170,255,0); }
    }
    #__ds_shim_fab[data-hidden="1"] { opacity: 0; width: 12px; background: linear-gradient(to left, rgba(120,150,180,0.35), transparent); }
    #__ds_shim_fab[data-hidden="1"]:hover { opacity: 1; }

    #__ds_shim_panel {
      position: fixed; z-index: 2147483646;
      width: 280px; max-width: calc(100vw - 52px); max-height: 72vh; overflow-y: auto;
      background: rgba(24,28,34,0.95);
      -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
      border: 1px solid rgba(120,150,180,0.22); border-radius: 12px;
      color: #dde3ea; font: 13px/1.5 system-ui,-apple-system,sans-serif;
      box-shadow: 0 12px 36px rgba(0,0,0,0.45);
      animation: dsshim-panel-in .18s ease;
    }
    @keyframes dsshim-panel-in { from { opacity: 0; transform: translateX(10px); } to { opacity: 1; transform: translateX(0); } }
    #__ds_shim_panel[hidden] { display: none; }
    .ds-shim-panel-header { display: flex; align-items: center; justify-content: space-between; padding: 12px 14px; border-bottom: 1px solid rgba(120,150,180,0.15); font-weight: 500; }
    .ds-shim-panel-header b { color: #4db; font-weight: 600; }
    .ds-shim-close { background: transparent; border: none; color: #aab; font-size: 22px; line-height: 1; cursor: pointer; padding: 0 4px; border-radius: 4px; }
    .ds-shim-close:hover { background: rgba(255,255,255,0.08); color: #fff; }
    .ds-shim-panel-body { padding: 8px 14px 14px; }
    .ds-shim-row { display: flex; align-items: center; justify-content: space-between; padding: 6px 0; font-size: 12.5px; }
    .ds-shim-row span { color: rgba(180,195,210,0.7); }
    .ds-shim-row b { color: #dde3ea; font-weight: 500; }
    .ds-shim-row code { font-family: ui-monospace,SFMono-Regular,Menlo,monospace; font-size: 11.5px; color: #9ab; background: rgba(255,255,255,0.05); padding: 1px 5px; border-radius: 3px; }
    .ds-shim-status { display: inline-flex; align-items: center; gap: 6px; }
    .ds-shim-status::before { content: ''; display: inline-block; width: 8px; height: 8px; border-radius: 50%; background: #888; }
    .ds-shim-status[data-status="idle"]::before { background: #4db; }
    .ds-shim-status[data-status="running"]::before { background: #4af; }
    .ds-shim-status[data-status="error"]::before { background: #f77; }
    .ds-shim-status[data-status="warn"]::before { background: #fa4; }
    .ds-shim-status[data-status="off"]::before { background: #888; }
    #__ds_shim_panel hr { border: none; border-top: 1px solid rgba(120,150,180,0.15); margin: 10px 0; }
    .ds-shim-toggle { display: flex; align-items: center; gap: 8px; padding: 7px 0; cursor: pointer; font-size: 12.5px; }
    .ds-shim-toggle input { accent-color: #4af; }
    .ds-shim-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
    .ds-shim-actions button { background: rgba(120,150,180,0.10); border: 1px solid rgba(120,150,180,0.20); color: #dde3ea; padding: 7px 8px; border-radius: 6px; font-size: 12px; cursor: pointer; font-family: inherit; transition: background .15s; }
    .ds-shim-actions button:hover { background: rgba(120,150,180,0.22); }
    .ds-shim-actions button.danger { color: #f88; border-color: rgba(240,130,130,0.35); }
    .ds-shim-actions button.danger:hover { background: rgba(240,130,130,0.15); }
    .ds-shim-actions button.wide { grid-column: span 2; }

    #__ds_shim_toast {
      position: fixed; z-index: 2147483647; padding: 6px 12px;
      background: rgba(20,24,30,0.92); color: #dde3ea;
      font: 12px/1.4 system-ui,-apple-system,sans-serif; border-radius: 8px;
      border: 1px solid rgba(120,150,180,0.25);
      pointer-events: none; opacity: 0; transition: opacity .2s ease;
      box-shadow: 0 4px 14px rgba(0,0,0,0.35);
    }
    #__ds_shim_toast.show { opacity: 1; }

    :root {
      --dh-card-bg: rgba(255,255,255,0.92);
      --dh-card-fg: #1a1a1a;
      --dh-card-border: rgba(0,0,0,0.12);
      --dh-accent: #4d6bfe;
      --dh-muted: #666;
      --dh-code-bg: #f6f8fa;
      --dh-bar: #4d6bfe;
    }
    html.dark, body.dark, [data-theme="dark"], .dark {
      --dh-card-bg: rgba(30,32,40,0.95);
      --dh-card-fg: #e8eaed;
      --dh-card-border: rgba(255,255,255,0.12);
      --dh-accent: #8ab4ff;
      --dh-muted: #9aa0a6;
      --dh-code-bg: #1e1e24;
      --dh-bar: #8ab4ff;
    }

    #claude-ds-theme-v3 ~ * , body:has(#claude-ds-theme-v3) {
      --dh-accent: #da7756;
      --dh-bar: #da7756;
    }
    .dh-ui-card {
      margin: 10px 0; padding: 12px 14px; border-radius: 12px;
      background: var(--dh-card-bg); border: 1px solid var(--dh-card-border);
      color: var(--dh-card-fg); font-family: inherit;
    }
    .dh-ui-card h4 { margin: 0 0 8px; font-size: 13px; color: var(--dh-accent); font-weight: 600; }
    .dh-chart svg { width: 100%; max-width: 420px; height: auto; display: block; }
    .dh-chart .bar { fill: var(--dh-bar); }
    .dh-chart .axis { stroke: var(--dh-muted); stroke-width: 1; opacity: 0.5; }
    .dh-chart text { fill: var(--dh-muted); font-size: 10px; }
    .dh-code-wrap { position: relative; margin: 8px 0; border-radius: 10px; overflow: hidden; border: 1px solid var(--dh-card-border); }
    .dh-code-wrap pre { margin: 0; padding: 12px 14px; overflow-x: auto; background: var(--dh-code-bg); font-size: 12px; }
    .dh-code-copy {
      position: absolute; top: 6px; right: 6px; font-size: 11px; padding: 3px 8px;
      border-radius: 6px; border: 1px solid var(--dh-card-border); background: var(--dh-card-bg);
      color: var(--dh-accent); cursor: pointer;
    }
    .dh-table-wrap { overflow-x: auto; margin: 8px 0; border-radius: 10px; border: 1px solid var(--dh-card-border); }
    .dh-table-wrap table { border-collapse: collapse; width: 100%; font-size: 12px; color: var(--dh-card-fg); }
    .dh-table-wrap th, .dh-table-wrap td { border: 1px solid var(--dh-card-border); padding: 6px 10px; text-align: left; }
    .dh-table-wrap th { background: var(--dh-code-bg); color: var(--dh-accent); }
    .dh-file-tree { font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.45; }
    .dh-file-tree .f { color: var(--dh-accent); } .dh-file-tree .d { color: var(--dh-accent); font-weight: 600; opacity: 0.85; }
    .dh-proj-item { display: flex; justify-content: space-between; align-items: center; padding: 6px 0; border-bottom: 1px solid var(--dh-card-border); font-size: 12px; }
    .dh-proj-item button { font-size: 11px; padding: 2px 8px; }
    .dh-artifact {
      margin: 12px 0; border-radius: 14px; overflow: hidden;
      border: 1px solid var(--dh-card-border); background: var(--dh-card-bg);
      color: var(--dh-card-fg);
    }
    .dh-artifact-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 8px 12px; background: var(--dh-code-bg); border-bottom: 1px solid var(--dh-card-border);
      font-size: 12px; color: var(--dh-muted);
    }
    .dh-artifact-bar b { color: var(--dh-accent); }
    .dh-artifact-bar .acts { display: flex; gap: 6px; flex-wrap: wrap; }
    .dh-artifact-bar button {
      font-size: 11px; padding: 3px 9px; border-radius: 6px; cursor: pointer;
      border: 1px solid var(--dh-card-border); background: var(--dh-card-bg); color: var(--dh-accent);
    }
    .dh-artifact iframe {
      width: 100%; height: 380px; border: 0; display: block; background: #fff;
    }
    .dh-artifact.dh-artifact-tall iframe { height: 520px; }
    .dh-artifact-fs {
      position: fixed; inset: 0; z-index: 2147483000; background: rgba(0,0,0,0.72);
      display: flex; flex-direction: column; padding: 12px;
    }
    .dh-artifact-fs iframe { flex: 1; border-radius: 12px; background: #fff; }

    .dh-artifact {
      margin: 12px 0; border-radius: 16px; overflow: hidden;
      border: 1px solid var(--dh-card-border); background: var(--dh-card-bg);
      color: var(--dh-card-fg); box-shadow: 0 1px 3px rgba(0,0,0,0.08);
    }
    .dh-artifact-bar {
      display: flex; align-items: center; justify-content: space-between; gap: 8px;
      padding: 10px 14px; background: var(--dh-code-bg);
      border-bottom: 1px solid var(--dh-card-border); font-size: 12px; color: var(--dh-muted);
    }
    .dh-artifact-bar b { color: var(--dh-accent); font-weight: 600; }
    .dh-artifact-bar .acts { display: flex; gap: 6px; }
    .dh-artifact-bar button {
      font-size: 11px; padding: 4px 10px; border-radius: 20px; cursor: pointer;
      border: 1px solid var(--dh-card-border); background: var(--dh-card-bg); color: var(--dh-accent);
    }
    .dh-artifact-frame-wrap { position: relative; background: #f8f9fa; min-height: 120px; }
    html.dark .dh-artifact-frame-wrap, body.dark .dh-artifact-frame-wrap { background: #1e1f24; }
    .dh-artifact iframe {
      width: 100%; height: 380px; border: 0; display: block; background: #fff;
    }
    .dh-artifact.dh-artifact-tall iframe { height: 520px; }
    .dh-artifact-loading {
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      gap: 10px; min-height: 140px; padding: 24px; color: var(--dh-muted);
      background: var(--dh-code-bg); font-size: 13px;
    }
    .dh-artifact-loading .spin {
      width: 28px; height: 28px; border-radius: 50%;
      border: 3px solid var(--dh-card-border); border-top-color: var(--dh-accent);
      animation: dh-spin .8s linear infinite;
    }
    @keyframes dh-spin { to { transform: rotate(360deg); } }
    .dh-artifact-fs {
      position: fixed; inset: 0; z-index: 2147483000; background: rgba(0,0,0,0.55);
      display: flex; flex-direction: column; padding: 12px;
    }
    .dh-artifact-fs .dh-artifact-frame-wrap { flex: 1; border-radius: 12px; overflow: hidden; }
    .dh-artifact-fs iframe { height: 100% !important; min-height: 0; }
    .dh-ui-card {
      margin: 10px 0; padding: 12px 14px; border-radius: 16px;
      background: var(--dh-card-bg); border: 1px solid var(--dh-card-border);
      color: var(--dh-card-fg); font-family: inherit;
    }
    .dh-ui-card h4 { margin: 0 0 8px; font-size: 13px; color: var(--dh-accent); font-weight: 600; }
    .dh-chart svg { width: 100%; max-width: 420px; height: auto; display: block; }
    .dh-chart .bar { fill: var(--dh-bar); }
    .dh-chart .axis { stroke: var(--dh-muted); stroke-width: 1; opacity: 0.45; }
    .dh-chart text { fill: var(--dh-muted); font-size: 10px; }
    .dh-chart-loading {
      padding: 16px; text-align: center; color: var(--dh-muted); font-size: 12px;
      border-radius: 16px; border: 1px dashed var(--dh-card-border); background: var(--dh-code-bg);
    }
`;
  document.head.appendChild(style);

  const fab = document.createElement('div');
  fab.id = '__ds_shim_fab';
  fab.setAttribute('data-status', 'idle');
  fab.setAttribute('role', 'button');
  fab.setAttribute('tabindex', '0');
  fab.setAttribute('aria-label', 'DeepSeek Shim');
  fab.innerHTML = '<div class="ds-shim-dot"></div>';

  const savedPos = lsGet(LS.fabPos, null);
  const applyPos = (pos) => {
    if (pos) {
      fab.style.left = pos.x + 'px'; fab.style.top = pos.y + 'px';
      fab.style.right = 'auto'; fab.style.transform = 'none';
    } else {
      fab.style.right = '6px'; fab.style.left = 'auto';
      fab.style.top = '50%'; fab.style.transform = 'translateY(-50%)';
    }
  };
  applyPos(savedPos);

  const panel = document.createElement('div');
  panel.id = '__ds_shim_panel';
  panel.hidden = true;
  panel.innerHTML = `
    <div class="ds-shim-panel-header">
      <span>DeepSeek Shim <b>v${VERSION}</b></span>
      <button class="ds-shim-close" aria-label="Close">×</button>
    </div>
    <div class="ds-shim-panel-body">
      <div class="ds-shim-row"><span>Status</span><span class="ds-shim-status" data-status="idle">idle</span></div>
      <div class="ds-shim-row"><span>Conversation</span><code class="ds-shim-conv">${esc(getConvId().slice(0, 12))}…</code></div>
      <hr />
      <div class="ds-shim-row"><span>Deduped calls</span><b class="ds-shim-done-count">0</b></div>
      <div class="ds-shim-row"><span>Memory keys</span><b class="ds-shim-mem-count">0</b></div>
      <div class="ds-shim-row"><span>FS files</span><b class="ds-shim-fs-count">0</b></div>
      <hr />
      <label class="ds-shim-toggle"><input type="checkbox" data-opt="debug" /><span>Debug (show TOOL_RESULT)</span></label>
      <label class="ds-shim-toggle"><input type="checkbox" data-opt="dedupe" checked /><span>Dedupe executed tool calls</span></label>
      <label class="ds-shim-toggle"><input type="checkbox" data-opt="confirmSensitive" checked /><span>Confirm clipboard / geo / POST</span></label>
      <label style="display:flex;gap:8px;align-items:center;margin:6px 0;font-size:12px;color:#ccc">
        <!-- DSML removed -->
      </label>
      <label style="display:flex;gap:8px;align-items:center;margin:6px 0;font-size:12px;color:#ccc">
        <input type="checkbox" data-opt="autoContinue"/> Auto-continue chains</label>
      <hr />
      <div class="ds-shim-actions">
        <button data-act="resetFab">Reset dot</button>
        <button data-act="hideFab">Hide dot</button>
        <button data-act="clearDone">Clear done</button>
        <button data-act="clearMemory">Clear memory</button>
        <button data-act="clearFs">Clear FS</button>
        <button data-act="copyLogs">Copy logs</button>
        <button data-act="stop" class="danger wide">Stop shim</button>
      </div>
      <label class="ds-shim-toggle"><input type="checkbox" data-opt="uiEnhance" checked /><span>In-chat charts / code / tables</span></label>
    </div>
  `;

  document.body.appendChild(fab);
  document.body.appendChild(panel);

  const toast = document.createElement('div');
  toast.id = '__ds_shim_toast';
  document.body.appendChild(toast);
  let toastTimer = null;
  function showToast(msg, ms = 1600) {
    toast.textContent = msg;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), ms);
  }
  function positionToast(nearEl) {
    const r = nearEl.getBoundingClientRect();
    const tw = 160;
    let x = r.left - tw - 10;
    if (x < 8) x = r.right + 10;
    let y = r.top + r.height / 2 - 14;
    if (y < 8) y = 8;
    if (y > window.innerHeight - 40) y = window.innerHeight - 40;
    toast.style.left = x + 'px'; toast.style.top = y + 'px';
  }

  let dragState = null;
  const DRAG_THRESHOLD = 5;
  const SNAP_DISTANCE = 24;
  function pointFromEvent(e) {
    if (e.touches && e.touches[0]) return { x: e.touches[0].clientX, y: e.touches[0].clientY };
    if (e.changedTouches && e.changedTouches[0]) return { x: e.changedTouches[0].clientX, y: e.changedTouches[0].clientY };
    return { x: e.clientX, y: e.clientY };
  }
  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    const p = pointFromEvent(e);
    const r = fab.getBoundingClientRect();
    dragState = { startX: p.x, startY: p.y, origX: r.left, origY: r.top, moved: false, pointerId: e.pointerId ?? null };
    fab.classList.add('dragging');
    try { fab.setPointerCapture?.(e.pointerId); } catch {}
    e.preventDefault?.();
  }
  function onPointerMove(e) {
    if (!dragState) return;
    const p = pointFromEvent(e);
    const dx = p.x - dragState.startX, dy = p.y - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
      dragState.moved = true;
      showToast('Drag to reposition', 1200);
      positionToast(fab);
    }
    if (!dragState.moved) return;
    let nx = dragState.origX + dx, ny = dragState.origY + dy;
    const size = 28;
    nx = Math.max(0, Math.min(window.innerWidth - size, nx));
    ny = Math.max(0, Math.min(window.innerHeight - size, ny));
    fab.style.left = nx + 'px'; fab.style.top = ny + 'px';
    fab.style.right = 'auto'; fab.style.transform = 'none';
  }
  function onPointerUp(e) {
    if (!dragState) return;
    const wasMoved = dragState.moved;
    dragState = null;
    fab.classList.remove('dragging');
    try { fab.releasePointerCapture?.(e.pointerId); } catch {}
    if (wasMoved) {
      const r = fab.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      let finalX = r.left, finalY = r.top;
      if (cx < SNAP_DISTANCE) finalX = 6;
      else if (cx > window.innerWidth - SNAP_DISTANCE) finalX = window.innerWidth - r.width - 6;
      else finalX = Math.max(6, Math.min(window.innerWidth - r.width - 6, r.left));
      finalY = Math.max(6, Math.min(window.innerHeight - r.height - 6, r.top));
      fab.style.left = finalX + 'px'; fab.style.top = finalY + 'px';
      lsSet(LS.fabPos, { x: finalX, y: finalY });
      showToast('Position saved');
      positionToast(fab);
      return;
    }
    togglePanel();
  }
  fab.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', onPointerUp);
  if (!window.PointerEvent) {
    fab.addEventListener('touchstart', onPointerDown, { passive: false });
    window.addEventListener('touchmove', onPointerMove, { passive: true });
    window.addEventListener('touchend', onPointerUp);
  }
  fab.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePanel(); }
  });
  window.addEventListener('resize', () => {
    const saved = lsGet(LS.fabPos, null);
    if (!saved) return;
    const size = 28;
    let x = Math.max(6, Math.min(saved.x, window.innerWidth - size - 6));
    let y = Math.max(6, Math.min(saved.y, window.innerHeight - size - 6));
    fab.style.left = x + 'px'; fab.style.top = y + 'px';
    lsSet(LS.fabPos, { x, y });
  });

  let statusResetTimer = null;
  function setStatus(s) {
    fab.setAttribute('data-status', s);
    const st = panel.querySelector('.ds-shim-status');
    st.setAttribute('data-status', s);
    st.textContent = s;
    clearTimeout(statusResetTimer);
    if (s === 'error' || s === 'warn') {
      statusResetTimer = setTimeout(() => setStatus('idle'), 5000);
    }
  }
  function refreshCounts() {
    panel.querySelector('.ds-shim-done-count').textContent = Object.keys(DONE).length;
    panel.querySelector('.ds-shim-mem-count').textContent = Object.keys(lsGet(LS.memory, {})).length;
    panel.querySelector('.ds-shim-fs-count').textContent = Object.keys(lsGet(LS.fs, {})).length;
  }

  function positionPanel() {
    const r = fab.getBoundingClientRect();
    const pw = 280;
    const ph = Math.min(window.innerHeight * 0.72, 480);
    let px = r.left - pw - 8;
    if (px < 8) px = r.right + 8;
    if (px + pw > window.innerWidth - 8) px = window.innerWidth - pw - 8;
    let py = r.top + r.height / 2 - ph / 2;
    py = Math.max(8, Math.min(window.innerHeight - ph - 8, py));
    panel.style.left = px + 'px'; panel.style.top = py + 'px';
    panel.style.right = 'auto'; panel.style.transform = 'none';
  }
  function togglePanel(force) {
    const show = force !== undefined ? force : panel.hidden;
    panel.hidden = !show;
    if (show) {
      positionPanel();
      refreshCounts();
      panel.querySelector('.ds-shim-conv').textContent = getConvId().slice(0, 12) + '…';
      panel.querySelector('[data-opt="debug"]').checked = !!CONFIG.debug;
      try { const d=panel.querySelector('[data-opt="dsmlEnabled"]'); if(d) d.checked=!!CONFIG.dsmlEnabled; } catch(_e){}
      try { const a=panel.querySelector('[data-opt="autoContinue"]'); if(a) a.checked=!!CONFIG.autoContinue; } catch(_e){}
      panel.querySelector('[data-opt="dedupe"]').checked = !!CONFIG.dedupe;
      panel.querySelector('[data-opt="confirmSensitive"]').checked = !!CONFIG.confirmSensitive;
    }
  }
  panel.querySelector('.ds-shim-close').onclick = () => togglePanel(false);
  document.addEventListener('click', (e) => {
    if (panel.hidden) return;
    if (panel.contains(e.target) || fab.contains(e.target)) return;
    togglePanel(false);
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !panel.hidden) togglePanel(false);
  });

  function firstText(el) {
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) {
      const t = n.nodeValue.trim();
      if (t) return t.slice(0, 40);
    }
    return '';
  }

  panel.querySelectorAll('[data-opt]').forEach(input => {
    input.addEventListener('change', () => {
      CONFIG[input.dataset.opt] = input.checked; persistConfig();
      log('option', input.dataset.opt, '=', input.checked);
      if (input.dataset.opt === 'debug') {
        for (const el of document.querySelectorAll('div.ds-message')) {
          if (!firstText(el).startsWith('TOOL_RESULT:')) continue;
          const wrapper = el.parentElement;
          if (!wrapper) continue;
          if (CONFIG.debug) wrapper.removeAttribute('data-ds-shim-hidden');
          else wrapper.setAttribute('data-ds-shim-hidden', '1');
        }
      }
    });
  });
  panel.querySelector('[data-act="resetFab"]').onclick = () => {
    lsSet(LS.fabPos, null); applyPos(null);
    showToast('Dot reset'); positionToast(fab);
    if (!panel.hidden) positionPanel();
  };
  panel.querySelector('[data-act="hideFab"]').onclick = () => {
    lsSet(LS.fabHidden, true); fab.setAttribute('data-hidden', '1');
    showToast('Dot hidden');
  };
  panel.querySelector('[data-act="clearDone"]').onclick   = () => { DONE = {}; collapsedByMsg.clear(); saveDone(); refreshCounts(); log('done cleared'); };
  panel.querySelector('[data-act="clearMemory"]').onclick = () => { lsSet(LS.memory, {}); refreshCounts(); log('memory cleared'); };
  panel.querySelector('[data-act="clearFs"]').onclick     = () => { lsSet(LS.fs, {}); refreshCounts(); log('fs cleared'); };
  panel.querySelector('[data-act="copyLogs"]').onclick = async () => {
    const text = LOGS.map(l => `[${new Date(l.t).toISOString()}] ${l.level}: ${l.msg}`).join('\n');
    try { await navigator.clipboard.writeText(text); log('logs copied'); }
    catch {
      const ta = document.createElement('textarea');
      ta.value = text; document.body.appendChild(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    showToast('Logs copied'); positionToast(fab); refreshCounts();
  };
  panel.querySelector('[data-act="stop"]').onclick = () => {
    if (confirm('Stop shim?')) window.__DS_TOOL_SHIM__.stop();
  };
  if (lsGet(LS.fabHidden, false)) fab.setAttribute('data-hidden', '1');

  const SANDBOX_HTML = `<!doctype html><html><body><script>
    const pendingTool = new Map();
    let toolId = 0;
    window.__ds_call_tool = (name, args) => new Promise((resolve, reject) => {
      const id = ++toolId;
      pendingTool.set(id, { resolve, reject });
      parent.postMessage({ __dsShimToolCall: true, id, name, args }, '*');
    });
    window.addEventListener('message', (e) => {
      const d = e.data;
      if (!d || d.__dsShimToolResult !== true) return;
      const p = pendingTool.get(d.id); if (!p) return;
      pendingTool.delete(d.id);
      if (d.ok) p.resolve(d.result); else p.reject(new Error(d.error || 'tool error'));
    });
    window.memory = {
      get:    (k)    => window.__ds_call_tool('memory', { op:'get', key:k }),
      set:    (k, v) => window.__ds_call_tool('memory', { op:'set', key:k, value:v }),
      delete: (k)    => window.__ds_call_tool('memory', { op:'delete', key:k }),
      list:   ()     => window.__ds_call_tool('memory', { op:'list' }),
      clear:  ()     => window.__ds_call_tool('memory', { op:'clear' }),
    };
    window.fetch_url = (url, opts) => window.__ds_call_tool('fetch_url', Object.assign({ url }, opts || {}));
    window.file = { save: (filename, content, mime) => window.__ds_call_tool('file_save', { filename, content, mime }) };
    window.clipboard = {
      copy: (text) => window.__ds_call_tool('clipboard_copy', { text }),
      read: ()     => window.__ds_call_tool('clipboard_read', {}),
    };
    window.geo = { get: (opts) => window.__ds_call_tool('geo_get', opts || {}) };
    window.fs = {
      read:   (path)                => window.__ds_call_tool('fs', { op:'read', path }),
      write:  (path, content, mime) => window.__ds_call_tool('fs', { op:'write', path, content, mime }),
      list:   (prefix)              => window.__ds_call_tool('fs', { op:'list', path: prefix }),
      delete: (path)                => window.__ds_call_tool('fs', { op:'delete', path }),
      exists: (path)                => window.__ds_call_tool('fs', { op:'exists', path }),
    };
    window.list_tools = () => window.__ds_call_tool('list_tools', {});
    window.describe = (name) => window.__ds_call_tool('describe', { name: name });
    window.paste_box = (opts) => window.__ds_call_tool('paste_box', opts || {});
    window.workspace = {
      pwd: () => window.__ds_call_tool('workspace', { op:'pwd' }),
      ls: (path) => window.__ds_call_tool('workspace', { op:'ls', path: path }),
      read: (path, maxBytes) => window.__ds_call_tool('workspace', { op:'read', path: path, maxBytes: maxBytes }),
      write: (path, content) => window.__ds_call_tool('workspace', { op:'write', path: path, content: content }),
      mkdir: (path) => window.__ds_call_tool('workspace', { op:'mkdir', path: path }),
      rm: (path) => window.__ds_call_tool('workspace', { op:'rm', path: path }),
      tree: (path, depth) => window.__ds_call_tool('workspace', { op:'tree', path: path, depth: depth }),
    };
    window.device = {
      info: () => window.__ds_call_tool('device', { op:'info' }),
      battery: () => window.__ds_call_tool('device', { op:'battery' }),
      network: () => window.__ds_call_tool('device', { op:'network' }),
    };
    window.keys = {
      list: () => window.__ds_call_tool('keys', { op:'list' }),
      get: (k) => window.__ds_call_tool('keys', { op:'get', key: k }),
      set: (k, v) => window.__ds_call_tool('keys', { op:'set', key: k, value: v }),
    };
    window.github = {
      me: () => window.__ds_call_tool('github', { op:'me' }),
      repos: (n) => window.__ds_call_tool('github', { op:'repos', limit: n }),
      request: (method, path, body) => window.__ds_call_tool('github', { op:'request', method: method, path: path, body: body }),
    };
    window.http_request = (opts) => window.__ds_call_tool('http_request', opts || {});
    window.onmessage = async (e) => {
      const d = e.data;
      if (!d || d.type !== 'run') return;
      try {
        const result = await eval('(async()=>{' + d.code + '})()');
        let out; try { out = JSON.stringify(result); } catch { out = String(result); }
        parent.postMessage({ __dsShim: true, id: d.id, ok: true, result: out }, '*');
      } catch (err) {
        parent.postMessage({ __dsShim: true, id: d.id, ok: false, error: String(err && err.message || err), stack: err && err.stack || null }, '*');
      }
    };
  <\/script></body></html>`;

  let iframe = null;
  let iframeReady = false;
  let readyWaiters = [];

  function mountSandbox() {
    if (iframe) iframe.remove();
    iframeReady = false;
    iframe = document.createElement('iframe');
    iframe.sandbox = 'allow-scripts';
    iframe.style.display = 'none';
    iframe.srcdoc = SANDBOX_HTML;
    iframe.onload = () => { iframeReady = true; readyWaiters.splice(0).forEach(f => f()); };
    document.body.appendChild(iframe);
  }

  function waitSandboxReady(ms) {
    if (iframeReady) return Promise.resolve(true);
    return new Promise((resolve) => {
      function done() { clearTimeout(t); resolve(true); }
      const t = setTimeout(() => { readyWaiters = readyWaiters.filter(f => f !== done); resolve(false); }, ms);
      readyWaiters.push(done);
    });
  }

  const pending = new Map();
  let msgId = 0;

  function resetSandbox(reason) {
    log('sandbox reset:', reason);
    for (const [id, cb] of [...pending]) { pending.delete(id); cb({ ok: false, error: 'sandbox reset (' + reason + ')' }); }
    mountSandbox();
  }
  mountSandbox();

  const sizeGuard = (s) => {
    const kb = (String(s).length * 2) / 1024;
    if (kb > CONFIG.maxStorageKB) throw new Error(`payload too large: ${kb.toFixed(1)}KB > ${CONFIG.maxStorageKB}KB`);
  };

  async function confirmUser(what) {
    if (!CONFIG.confirmSensitive) return;
    if (!window.confirm('DeepSeek tool wants to ' + what + '.\nAllow?')) throw new Error('denied by user');
  }

  const PRIVATE_HOST = /^(localhost|.*\.localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[::1?\]|\[f[cd][0-9a-f]{2}:|\[fe80:)/i;
  function assertSafeUrl(url) {
    let u;
    try { u = new URL(url); } catch { throw new Error('invalid url'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error('blocked protocol: ' + u.protocol);
    if (u.hostname === location.hostname) throw new Error('blocked: same-origin fetch');
    if (PRIVATE_HOST.test(u.hostname)) throw new Error('blocked private host: ' + u.hostname);
    return u;
  }

  const toolHandlers = {
    async memory({ op, key, value }) {
      const m = lsGet(LS.memory, {});
      if (op === 'get')    return { value: key in m ? m[key] : null };
      if (op === 'set')    { sizeGuard(value); m[key] = value; if (!lsSet(LS.memory, m)) throw new Error('storage full'); return { ok: true }; }
      if (op === 'delete') { delete m[key]; lsSet(LS.memory, m); return { ok: true }; }
      if (op === 'list')   return { keys: Object.keys(m) };
      if (op === 'clear')  { lsSet(LS.memory, {}); return { ok: true }; }
      throw new Error('unknown memory op: ' + op);
    },
    async fetch_url({ url, method = 'GET', headers = {}, body = null, json = null, timeoutMs = 15000 }) {
      const u = assertSafeUrl(url);
      const verb = String(method).toUpperCase();
      if (verb !== 'GET' && verb !== 'HEAD') await confirmUser('send a ' + verb + ' request to ' + u.hostname);
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const opts = { method, headers: { ...headers }, signal: ctrl.signal };
        if (json !== null && json !== undefined) {
          opts.headers['Content-Type'] = opts.headers['Content-Type'] || 'application/json';
          opts.body = JSON.stringify(json);
        } else if (body !== null && body !== undefined) opts.body = body;
        const res = await fetch(url, opts);
        const text = await res.text();
        let parsed = null; try { parsed = JSON.parse(text); } catch {}
        return { status: res.status, ok: res.ok, headers: Object.fromEntries(res.headers.entries()), text: text.slice(0, 100000), json: parsed };
      } finally { clearTimeout(t); }
    },
    async file_save({ filename, content, mime = 'text/plain' }) {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      return { ok: true, filename, bytes: String(content).length };
    },
    async clipboard_copy({ text }) {
      const nat = N();
      if (nat && nat.clipboard && nat.clipboard.write) {
        return await nat.clipboard.write(String(text ?? ''));
      }
      try { await navigator.clipboard.writeText(text); return { ok: true }; }
      catch {
        const ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.top = '-9999px';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy'); ta.remove();
        if (!ok) throw new Error('clipboard write failed');
        return { ok: true };
      }
    },
    async clipboard_read() {
      const nat = N();
      if (nat && nat.clipboard && nat.clipboard.read) {
        return await nat.clipboard.read();
      }
      if (!navigator.clipboard?.readText) throw new Error('clipboard read unsupported');
      await confirmUser('read your clipboard');
      return { text: await navigator.clipboard.readText() };
    },
    async geo_get({ timeoutMs = 10000 } = {}) {
      if (!navigator.geolocation) throw new Error('geolocation unsupported');
      await confirmUser('read your location');
      return await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(
          p => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy, timestamp: p.timestamp }),
          err => reject(new Error(err.message || 'geo error')),
          { timeout: timeoutMs, maximumAge: 60000 }
        );
      });
    },
    async fs({ op, path, content, mime = 'text/plain' }) {
      const m = lsGet(LS.fs, {});
      if (op === 'read')   { const f = m[path]; if (!f) throw new Error('not found: ' + path); return { content: f.content, mime: f.mime, mtime: f.mtime }; }
      if (op === 'write')  { sizeGuard(content); m[path] = { content: String(content ?? ''), mime, mtime: Date.now() }; if (!lsSet(LS.fs, m)) throw new Error('write failed'); return { ok: true, path, bytes: m[path].content.length }; }
      if (op === 'list')   return { paths: Object.keys(m).filter(p => p.startsWith(path || '')) };
      if (op === 'delete') { delete m[path]; lsSet(LS.fs, m); return { ok: true }; }
      if (op === 'exists') return { exists: !!m[path] };
      throw new Error('unknown fs op: ' + op);
    },
  };

  const N = () => window.__DHarnessNative;

  async function nativeCall(path, args) {
    const nat = N();
    if (!nat || !nat.available) throw new Error('native bridge unavailable');
    const parts = path.split('.');
    let cur = nat;
    for (const p of parts) {
      if (cur == null || typeof cur[p] === 'undefined') throw new Error('native missing: ' + path);
      cur = cur[p];
    }
    if (typeof cur === 'function') return await cur.apply(nat, args || []);
    return cur;
  }

  Object.assign(toolHandlers, {
    async list_tools() {
      const nat = N();
      if (nat && nat.available && nat.list_tools) return await nat.list_tools();
      return { tools: Object.keys(toolHandlers).sort(), source: 'shim-js' };
    },
    async describe({ name }) {
      const nat = N();
      if (nat && nat.available && nat.describe) return await nat.describe(name);
      return { name, available: !!toolHandlers[name], source: 'shim-js' };
    },
    async http_request(args) {
      const nat = N();
      if (nat && nat.http_request) return await nat.http_request(args);
      return toolHandlers.fetch_url(args);
    },
    async github(args) {
      const nat = N();
      if (!nat || !nat.github) throw new Error('github requires native bridge + PAT');
      const op = args.op || args.action;
      if (!op) throw new Error('github requires op');
      const g = nat.github;
      if (typeof g[op] === 'function') {
        if (op === 'request') return await g.request(args.method || 'GET', args.path, args.body);
        if (op === 'me') return await g.me();
        if (op === 'repos') return await g.repos(args.limit);
        if (op === 'pr') return await g.pr(args.owner, args.repo, args.number);
        if (op === 'pr_files') return await g.pr_files(args.owner, args.repo, args.number);
        if (op === 'pr_reviews') return await g.pr_reviews(args.owner, args.repo, args.number);
        if (op === 'pr_commits') return await g.pr_commits(args.owner, args.repo, args.number);
        if (op === 'issue') return await g.issue(args.owner, args.repo, args.number);
        if (op === 'contents') return await g.contents(args.owner, args.repo, args.path, args.ref);
        if (op === 'search') return await g.search(args.query, args.type);
        if (op === 'pr_create') return await g.pr_create(args.owner, args.repo, args.title, args.head, args.base, args.body, args.draft);
        if (op === 'issue_comment') return await g.issue_comment(args.owner, args.repo, args.number, args.body);
        if (op === 'branch_create') return await g.branch_create(args.owner, args.repo, args.branch, args.from);
        if (op === 'compare') return await g.compare(args.owner, args.repo, args.base, args.head);
        if (op === 'pull') return await g.pull(args.owner, args.repo, args.path, args.ref, args.dest);
        if (op === 'push_file') return await g.push_file(args.owner, args.repo, args.path, args.branch, args.message, args.localPath);
        return await g[op](args);
      }
      throw new Error('unknown github op: ' + op);
    },
    async keys(args) {
      const nat = N();
      if (!nat || !nat.keys) throw new Error('keys requires native bridge');
      const op = args.op;
      if (op === 'get') return await nat.keys.get(args.key);
      if (op === 'set') return await nat.keys.set(args.key, args.value);
      if (op === 'delete') return await nat.keys.delete(args.key);
      if (op === 'list') return await nat.keys.list();
      throw new Error('unknown keys op');
    },
    async exec(args) {
      const nat = N();
      if (!nat || !nat.exec) throw new Error('exec requires native bridge');
      if (args && args.shell && (args.cmd || args.command || args.sh)) {
        const cmd = args.cmd || args.command || args.sh;
        return await nat.exec(['sh', '-c', String(cmd)], args.timeout_ms || args.timeoutMs, args.cwd);
      }
      if (typeof args === 'string') {
        return await nat.exec(['sh', '-c', args], undefined, undefined);
      }
      const argv = args.argv || args.cmd || args;
      return await nat.exec(argv, args.timeout_ms || args.timeoutMs, args.cwd);
    },
    async device(args) {
      const nat = N();
      if (!nat) throw new Error('device requires native bridge');
      const op = args && (args.op || args.action);
      if (op === 'uptime') return await (nat.device_uptime ? nat.device_uptime() : nat.device?.uptime?.());
      if (op === 'storage') return await (nat.device_storage ? nat.device_storage() : nat.device?.storage?.());
      if (op === 'memory') return await (nat.device_memory ? nat.device_memory() : nat.device?.memory?.());
      if (op && nat.device && typeof nat.device[op] === 'function') return await nat.device[op]();
      if (nat.device && typeof nat.device.info === 'function') return await nat.device.info();
      return nat.device || { error: 'no device surface' };
    },
    async env(args) {
      const nat = N();
      if (nat && nat.env && nat.env.get) return await nat.env.get();
      return { platform: 'webview', native: !!(nat && nat.available) };
    },
    async toast(args) {
      const nat = N();
      if (nat && nat.toast) return await nat.toast(args.message || args.text || String(args));
      showToast(args.message || args.text || String(args));
      return { ok: true };
    },
    async vibrate(args) {
      const nat = N();
      if (nat && nat.vibrate) return await nat.vibrate(args.ms || 50);
      return { ok: false, error: 'no vibrate' };
    },
    async notify(args) {
      const nat = N();
      if (nat && nat.notify) return await nat.notify(args.title || 'D-Harness', args.body || args.message || '');
      return { ok: false, error: 'no notify' };
    },
    async share(args) {
      const nat = N();
      if (nat && nat.share) return await nat.share(args.text || args);
      return { ok: false, error: 'no share' };
    },
    async file(args) {
      const nat = N();
      const op = args.op;
      if (nat && nat.file) {
        if (op === 'commit') return await nat.file.commit(args.path, args.contentB64 || args.content, args.sha256);
        if (op === 'read_b64') return await nat.file.read_b64(args.path);
        if (op === 'verify_roundtrip') return await nat.file.verify_roundtrip();
      }
      if (op === 'save') return toolHandlers.file_save(args);
      throw new Error('unknown file op: ' + op);
    },
    async calc(args) {
      const nat = N();
      if (!nat || !nat.calc) throw new Error('calc requires native bridge');
      const op = args.op || 'eval';
      const fn = nat.calc[op];
      if (typeof fn !== 'function') throw new Error('unknown calc op: ' + op);
      if (op === 'eval') return await fn(args.expr != null ? args.expr : args.x);
      if (op === 'convert') return await fn(args.value, args.from, args.to);
      if (op === 'haversine') return await fn(args.lat1, args.lon1, args.lat2, args.lon2);
      if (op === 'clamp') return await fn(args.value, args.min, args.max);
      if (op === 'round') return await fn(args.value, args.digits);
      return await fn(args.expr || args.x || args.value);
    },
    async text(args) {
      const nat = N();
      if (!nat || !nat.text) throw new Error('text requires native bridge');
      const op = args.op;
      if (!op) throw new Error('text requires args.op');
      // aliases
      const op2 = op === 'hash_preview' ? 'stats' : op;
      const fn = nat.text[op2];
      if (typeof fn !== 'function') throw new Error('unknown text op: ' + op);
      if (op2 === 'base64' || op2 === 'url') return await fn(args.mode || args.action || 'encode', args.data || args.text || '');
      if (op2 === 'regex') return await fn(args.action || args.mode || 'find', args.pattern, args.text || '', args.replacement);
      if (op2 === 'stats' || op2 === 'trim') return await fn(args.text || args.data || '');
      if (op2 === 'case') return await fn(args.mode || args.case || 'lower', args.text || '');
      if (op2 === 'split') return await fn(args.text || '', args.sep != null ? args.sep : ',', args.limit || 0);
      if (op2 === 'join') return await fn(args.parts || [], args.sep != null ? args.sep : '');
      return await fn(args.text || args.data || '');
    },
    async crypto_native(args) {
      const nat = N();
      if (nat && nat.crypto && nat.crypto.hash) {
        return await nat.crypto.hash(args.algo || 'sha256', args.data != null ? args.data : (args.text || ''));
      }
      throw new Error('crypto native unavailable');
    },

    async workspace(args) {
      const nat = N();
      if (!nat || !nat.workspace) throw new Error('workspace requires native');
      const op = args.op || args.action;
      const w = nat.workspace;
      if (op === 'pwd') return await w.pwd();
      if (op === 'ls') return await w.ls(args.path);
      if (op === 'read') return await w.read(args.path, args.maxBytes);
      if (op === 'write') return await w.write(args.path, args.content);
      if (op === 'write_b64') return await w.write_b64(args.path, args.contentB64);
      if (op === 'read_b64') return await w.read_b64(args.path);
      if (op === 'mkdir') return await w.mkdir(args.path);
      if (op === 'rm') return await w.rm(args.path);
      if (op === 'stat') return await w.stat(args.path);
      if (op === 'tree') return await w.tree(args.path, args.depth);
      throw new Error('unknown workspace op: ' + op);
    },


    async tool_search(args) {
      const q = String((args && (args.query || args.q || args.name)) || '').toLowerCase().trim();
      const nat = N();
      let catalog = [];
      try {
        if (nat && nat.list_tools) catalog = await nat.list_tools();
        else if (typeof list_tools === 'function') catalog = await list_tools();
      } catch (_) {}
      if (catalog && catalog.tools) catalog = catalog.tools;
      if (!Array.isArray(catalog)) catalog = [];
      const hits = !q ? catalog.slice(0, 40) : catalog.filter(function (t) {
        const blob = JSON.stringify(t).toLowerCase();
        return blob.indexOf(q) !== -1;
      }).slice(0, 40);
      return { ok: true, query: q, count: hits.length, tools: hits };
    },
    async text_hash(args) {
      const s = String((args && (args.text || args.s)) || '');
      let h = 0x811c9dc5;
      for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
      return { ok: true, fnv1a: (h >>> 0).toString(16), length: s.length };
    },
    async text_stats(args) {
      const s = String((args && (args.text || args.s)) || '');
      const lines = s.length ? s.split(/\r\n|\n|\r/).length : 0;
      const words = (s.match(/\S+/g) || []).length;
      return { ok: true, chars: s.length, words: words, lines: lines };
    },
    async json_parse(args) {
      try {
        return { ok: true, value: JSON.parse(String((args && (args.text || args.json)) || '')) };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    },
    async json_get(args) {
      try {
        let v = typeof args.obj === 'string' ? JSON.parse(args.obj) : (args.obj || args.data);
        const path = String(args.path || '').split('.').filter(Boolean);
        for (const k of path) {
          if (v == null) return { ok: false, error: 'null at ' + k };
          v = v[k];
        }
        return { ok: true, value: v };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    },
    async url_parse(args) {
      try {
        const u = new URL(String((args && args.url) || ''), 'https://example.invalid');
        return { ok: true, href: u.href, protocol: u.protocol, host: u.host, pathname: u.pathname, search: u.search, hash: u.hash };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    },
    async encode_uri(args) {
      const s = String((args && (args.text || args.s)) || '');
      return { ok: true, encoded: encodeURIComponent(s) };
    },
    async decode_uri(args) {
      try {
        return { ok: true, decoded: decodeURIComponent(String((args && (args.text || args.s)) || '')) };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    },
    async random_int(args) {
      const min = Number(args && args.min != null ? args.min : 0);
      const max = Number(args && args.max != null ? args.max : 100);
      const n = Math.floor(min + Math.random() * (max - min + 1));
      return { ok: true, value: n, min: min, max: max };
    },
    async string_split(args) {
      const s = String((args && (args.text || args.s)) || '');
      const sep = args && args.sep != null ? String(args.sep) : '\n';
      const limit = args && args.limit != null ? Number(args.limit) : undefined;
      return { ok: true, parts: s.split(sep, limit) };
    },
    async string_join(args) {
      const parts = (args && args.parts) || [];
      const sep = args && args.sep != null ? String(args.sep) : '\n';
      return { ok: true, text: (Array.isArray(parts) ? parts : []).join(sep) };
    },
    async string_replace(args) {
      const s = String((args && (args.text || args.s)) || '');
      const find = String((args && args.find) || '');
      const rep = String((args && (args.replace || args.with)) || '');
      const all = !(args && args.all === false);
      return { ok: true, text: all ? s.split(find).join(rep) : s.replace(find, rep) };
    },
    async sleep_ms(args) {
      const ms = Math.min(30000, Math.max(0, Number((args && (args.ms || args.timeout)) || 0)));
      await sleep(ms);
      return { ok: true, slept: ms };
    },
    async now_iso(args) {
      return { ok: true, iso: new Date().toISOString(), epochMs: Date.now() };
    },
    async workspace_count(args) {
      const nat = N();
      if (!nat || !nat.workspace) throw new Error('workspace requires native');
      const path = (args && args.path) || '.';
      const ls = await nat.workspace.ls(path);
      const entries = (ls && ls.entries) || (ls && ls.files) || (Array.isArray(ls) ? ls : []);
      return { ok: true, path: path, count: entries.length, entries: entries.slice(0, 50) };
    },
    async math_eval(args) {
      const expr = String((args && (args.expr || args.expression)) || '');
      if (!/^[\d\s+\-*/%().eE]+$/.test(expr)) return { ok: false, error: 'only basic arithmetic allowed' };
      try {
        // eslint-disable-next-line no-new-func
        const v = Function('"use strict"; return (' + expr + ')')();
        return { ok: true, value: v };
      } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
      }
    },
    async paste_box(args) {
      const nat = N();
      if (!nat || !nat.paste_box) throw new Error('paste_box requires native bridge');
      return await nat.paste_box(args || {});
    },

    async appInfo() {
      const nat = N();
      if (nat && nat.appInfo) return await nat.appInfo();
      return { shim: VERSION };
    },
    async uuid() {
      if (typeof crypto !== 'undefined' && crypto.randomUUID) return { uuid: crypto.randomUUID() };
      return { uuid: 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
        const r = Math.random() * 16 | 0;
        return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
      }) };
    },
    async time_now() {
      return { epochMs: Date.now(), iso: new Date().toISOString() };
    },
    async sensors(args) {
      const nat = N();
      if (!nat || !nat.sensors) throw new Error('sensors requires native');
      const op = (args && (args.op || args.action)) || 'list';
      if (op === 'list') return await nat.sensors.list();
      if (op === 'read') return await nat.sensors.read(args.type || args.name || 'accelerometer');
      throw new Error('unknown sensors op');
    },
    async torch(args) {
      const nat = N();
      if (!nat || !nat.torch) throw new Error('torch requires native');
      return await nat.torch.set(!!(args && (args.on ?? args.enabled ?? args.value)));
    },
    async audio(args) {
      const nat = N();
      if (!nat || !nat.audio) throw new Error('audio requires native');
      const op = args && (args.op || args.action);
      if (op === 'ringer') return await nat.audio.ringer(args.mode);
      return await nat.audio.volume(args.stream, args.level);
    },
    async wakelock(args) {
      const nat = N();
      if (!nat || !nat.wakelock) throw new Error('wakelock requires native');
      const op = (args && (args.op || args.action)) || 'acquire';
      if (op === 'release') return await nat.wakelock.release();
      return await nat.wakelock.acquire(args.ms || 60000);
    },
    async diff(args) {
      const nat = N();
      if (nat && nat.diff_lines) return await nat.diff_lines(args.a || '', args.b || '');
      const la = String(args.a || '').split('\n');
      const lb = String(args.b || '').split('\n');
      const changes = [];
      for (let i = 0; i < Math.max(la.length, lb.length); i++) {
        if (la[i] !== lb[i]) changes.push({ line: i + 1, a: la[i] ?? null, b: lb[i] ?? null });
        if (changes.length >= 500) break;
      }
      return { ok: true, data: { linesA: la.length, linesB: lb.length, changed: changes.length, changes } };
    },
    async toybox(args) {
      const nat = N();
      if (!nat || !nat.toybox) throw new Error('toybox requires native');
      const op = (args && (args.op || args.action)) || 'list';
      if (op === 'run') return await nat.toybox.run(args.applet, args.args || []);
      return await nat.toybox.list();
    },
        async research(args) {
      const nat = N();
      if (!nat || !nat.research) throw new Error('research requires native');
      const op = (args && (args.op || args.action)) || 'web';
      if (op === 'web') return await nat.research.web(args.query || args.q, args.maxSources || args.limit || 5);
      if (op === 'preview') return await nat.research.preview(args.url);
      if (op === 'html_text' || op === 'html') return await nat.research.html_text(args.url, args.maxChars);
      if (op === 'plan') return await nat.research.plan(args.topic || args.query);
      throw new Error('unknown research op: ' + op);
    },
    async workspace_grep(args) {
      const nat = N();
      if (nat && nat.workspace_grep) return await nat.workspace_grep(args.query, args.regex, args.maxHits);
      throw new Error('workspace_grep requires native');
    },
    async exec_lang(args) {
      const nat = N();
      if (!nat || !nat.exec_lang) throw new Error('exec_lang requires native');
      if (args && args.op === 'list') return await nat.exec_langs();
      if (args && args.op === 'which') return await nat.exec_which(args.bin);
      return await nat.exec_lang(args.lang, args.code, args.timeout_ms || args.timeoutMs);
    },
async selftest() {
      const nat = N();
      const checks = {};
      const tryCall = async (name, fn) => {
        try { const r = await fn(); checks[name] = { ok: true, sample: typeof r === 'object' ? Object.keys(r || {}).slice(0, 6) : typeof r }; }
        catch (e) { checks[name] = { ok: false, error: String(e && e.message || e) }; }
      };
      await tryCall('list_tools', () => (nat && nat.list_tools ? nat.list_tools() : Promise.reject('no native')));
      await tryCall('workspace.pwd', () => (nat && nat.workspace ? nat.workspace.pwd() : Promise.reject('no workspace')));
      await tryCall('clipboard', () => (nat && nat.clipboard ? nat.clipboard.write('dharness-selftest') : Promise.reject('no clipboard')));
      await tryCall('device.info', () => (nat && nat.device ? nat.device.info() : Promise.reject('no device')));
      return { ok: true, shim: VERSION, native: !!(nat && nat.available), checks };
    },
  });

  window.addEventListener('message', async (e) => {
    if (!iframe || e.source !== iframe.contentWindow) return;
    const d = e.data; if (!d) return;
    if (d.__dsShimToolCall === true) {
      const source = e.source;
      let payload;
      try {
        const h = toolHandlers[d.name];
        if (!h) throw new Error('unknown tool: ' + d.name);
        const result = await h(d.args || {});
        payload = { __dsShimToolResult: true, id: d.id, ok: true, result };
      } catch (err) {
        payload = { __dsShimToolResult: true, id: d.id, ok: false, error: String(err && err.message || err) };
      }
      if (iframe && iframe.contentWindow === source) source.postMessage(payload, '*');
      return;
    }
    if (d.__dsShim === true) {
      const cb = pending.get(d.id);
      if (cb) { pending.delete(d.id); cb({ ok: d.ok, result: d.result, error: d.error, stack: d.stack }); }
    }
  });

  async function runInSandbox(code, timeoutMs = CONFIG.sandboxTimeoutMs) {
    if (!(await waitSandboxReady(3000))) return { ok: false, error: 'sandbox not ready' };
    return new Promise((resolve) => {
      const id = ++msgId;
      let timer = null;
      if (timeoutMs !== 0 && timeoutMs !== false) {
        const ms = (timeoutMs == null || timeoutMs === undefined) ? CONFIG.sandboxTimeoutMs : timeoutMs;
        if (ms > 0) {
          timer = setTimeout(() => {
            pending.delete(id);
            resolve({ ok: false, error: 'timeout' });
            resetSandbox('timeout');
          }, ms);
        }
      }
      pending.set(id, (res) => { if (timer) clearTimeout(timer); resolve(res); });
      iframe.contentWindow.postMessage({ type: 'run', id, code }, '*');
    });
  }

  const getInput = () =>
    document.querySelector('textarea[placeholder="Message DeepSeek"]') ||
    document.querySelector('textarea[name="search"]') ||
    document.querySelector('textarea');

  function setNativeValue(el, value) {
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  }

  const SEND_SELECTOR = 'div[role="button"].ds-button--primary.ds-button--circle.ds-button--filled';
  const SEND_ICON_PREFIX = 'M8.3125';
  const STOP_ICON_PREFIX = 'M2 4.88';
  const SPINNER_ICON_PREFIX = 'M34,18';
  const btnIcon = (b) => b.querySelector('svg path')?.getAttribute('d') || '';

  function findEnabledSendButton() {
    for (const b of document.querySelectorAll(SEND_SELECTOR)) {
      if (b.classList.contains('ds-button--disabled')) continue;
      if (b.offsetParent === null) continue;
      if (!btnIcon(b).startsWith(SEND_ICON_PREFIX)) continue;
      return b;
    }
    return null;
  }

  function isGenerating() {
    for (const b of document.querySelectorAll(SEND_SELECTOR)) {
      const d = btnIcon(b);
      if (d.startsWith(STOP_ICON_PREFIX) || d.startsWith(SPINNER_ICON_PREFIX)) return true;
    }
    return false;
  }

  function getComposerRoot(input) {
    let node = input;
    for (let i = 0; i < 8 && node && node !== document.body; i++, node = node.parentElement) {
      if (node.querySelector(SEND_SELECTOR)) return node;
    }
    return input.parentElement || input;
  }

  let sendingLock = false;

  async function waitUntilIdle(maxMs) {
    // Only wait for model generation — NEVER wait on `busy` (processToolCall holds busy while sending).
    const limit = typeof maxMs === 'number' ? maxMs : 15000;
    const t0 = Date.now();
    while (Date.now() - t0 < limit) {
      if (!isGenerating()) return true;
      await sleep(60);
    }
    return !isGenerating();
  }


  function trySlashCommand(text) {
    if (!CONFIG.slashCommands) return null;
    const s = String(text || '').trim();
    if (!s.startsWith('/')) return null;
    const parts = s.slice(1).split(/\s+/);
    const cmd = (parts[0] || '').toLowerCase();
    const rest = parts.slice(1).join(' ');
    const mk = (tool, args, desc) => JSON.stringify({ tool: tool, description: desc || cmd, args: args || {} });
    switch (cmd) {
      case 'help':
        return mk('list_tools', {}, 'help');
      case 'ls':
        return mk('workspace.ls', { path: rest || '.' }, 'ls');
      case 'read':
        return mk('workspace.read', { path: rest }, 'read');
      case 'grep':
        return mk('workspace.grep', { query: rest, maxHits: 40 }, 'grep');
      case 'glob':
        return mk('workspace.glob', { pattern: rest || '**/*' }, 'glob');
      case 'tasks':
        return mk('task.list', {}, 'tasks');
      case 'task':
        return mk('task.add', { content: rest }, 'add task');
      case 'memory':
        return mk('memory.append', { text: rest }, 'memory');
      case 'project':
        return mk('project.context', {}, 'project');
      case 'index':
        return mk('index.fresh', {}, 'index');
      case 'log':
        return mk('dispatch.log', {}, 'log');
      case 'selftest':
        return mk('selftest', { deep: true }, 'selftest');
      case 'tools':
        return mk('tools.for_task', { task: rest || 'general coding' }, 'tools');
      case 'diff':
        return mk('workspace.stat', { path: rest }, 'stat');
      case 'pwd':
        return mk('workspace.ls', { path: '.' }, 'pwd');
      case 'policy':
        return mk('policy.check', { tool: rest || '*' }, 'policy');
      default:
        return null;
    }
  }

  async function sendMessageOnce(text) {
    if (text && !String(text).startsWith("TOOL_RESULT") && String(text).toLowerCase() !== "continue") {
      toolsSinceUser = 0; autoContinueCount = 0;
    }
    // Slash commands → synthetic tool call message
    try {
      const slash = trySlashCommand(text);
      if (slash) {
        log('slash →', slash.slice(0, 120));
        text = slash;
      }
    } catch (_) {}
    const input = getInput();
    if (!input) { log('no input'); return false; }

    const root = getComposerRoot(input);
    const draft = input.value;

    const prevVisibility = root.style.visibility;
    const prevPointerEvents = root.style.pointerEvents;
    const rect = root.getBoundingClientRect();
    const prevMinHeight = root.style.minHeight;
    const prevMaxHeight = root.style.maxHeight;
    root.style.minHeight = rect.height + 'px';
    root.style.maxHeight = rect.height + 'px';
    root.style.visibility = 'hidden';
    root.style.pointerEvents = 'none';

    try {
      input.focus();
      setNativeValue(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await sleep(50);

      // Prefer visible enabled send button (DeepSeek UI changes often)
      let btn = findEnabledSendButton();
      if (!btn) {
        const t0 = Date.now();
        while (Date.now() - t0 < CONFIG.sendTimeoutMs) {
          btn = findEnabledSendButton();
          if (btn) break;
          await sleep(40);
        }
      }
      if (btn) {
        btn.click();
      } else {
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        input.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      }

      let cleared = false;
      let t1 = Date.now();
      while (Date.now() - t1 < 1500) {
        if (input.value.length === 0 || isGenerating()) { cleared = true; break; }
        // Some DeepSeek builds clear value a tick later after click
        await sleep(40);
      }
      if (!cleared) {
        // Force click send again if still possible
        btn = findEnabledSendButton() || btn;
        if (btn) {
          try { btn.click(); } catch (_) {}
          await sleep(200);
        } else {
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
          await sleep(200);
        }
        if (input.value.length === 0 || isGenerating()) cleared = true;
      }
      // Last resort: if text was set and we clicked, assume ok when not still holding full payload
      if (!cleared && text && input.value !== text && input.value.length < String(text).length * 0.5) {
        cleared = true;
      }
      return cleared;
    } finally {
      // Never restore TOOL_RESULT / system draft into the composer
      if (draft && !String(draft).startsWith('TOOL_RESULT') && !String(draft).startsWith('[D-HARNESS')) {
        setNativeValue(input, draft);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        setNativeValue(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      root.style.visibility = prevVisibility;
      root.style.pointerEvents = prevPointerEvents;
      root.style.minHeight = prevMinHeight;
      root.style.maxHeight = prevMaxHeight;
    }
  }

  async function sendMessage(text) {
    if (sendingLock) { log('send already in progress'); return false; }
    sendingLock = true;
    try {
      // Wait for model generation to finish so send is accepted
      await waitUntilIdle(8000);
      for (let attempt = 1; attempt <= (CONFIG.maxSendAttempts || 6); attempt++) {
        const ok = await sendMessageOnce(text);
        if (ok) {
          log('sent attempt', attempt);
          if (String(text).indexOf('[D-HARNESS SYSTEM') !== -1) {
            setTimeout(hideSystemPromptBubbles, 200);
            setTimeout(hideSystemPromptBubbles, 700);
          }
          return true;
        }
        log('send retry', attempt);
        await sleep(120 * attempt);
        await waitUntilIdle(4000);
      }
      log('send failed after retries');
      setStatus('error');
      return false;
    } finally {
      sendingLock = false;
    }
  }

  function extractUserFromEmbedded(raw) {
    const s = String(raw || '');
    // Prefer explicit separator
    const markers = ['\n\n---\n\n', '\n---\n', '[End system'];
    for (const m of markers) {
      const i = s.indexOf(m);
      if (i === -1) continue;
      let rest = s.slice(i + m.length);
      if (m.indexOf('End system') !== -1) {
        // skip rest of end-tag line
        const nl = rest.indexOf('\n');
        if (nl !== -1) rest = rest.slice(nl + 1);
        // drop another --- if present
        rest = rest.replace(/^\s*---\s*/m, '');
      }
      rest = rest.replace(/^\s+/, '').trim();
      if (rest && rest.indexOf('[D-HARNESS') !== 0) return rest;
    }
    // Fallback: last non-empty paragraph after system header
    if (s.indexOf('[D-HARNESS SYSTEM') !== -1) {
      const parts = s.split(/\n\s*\n/);
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i].trim();
        if (p && p.indexOf('[D-HARNESS') === -1 && p.indexOf('[End system') === -1 && p.indexOf('# D-Harness') === -1) {
          return p;
        }
      }
    }
    return '';
  }


  function hideToolCallCodeBlocks() {
    try {
      if (UI && UI.syncStreamingCall) document.querySelectorAll('div.ds-message').forEach(UI.syncStreamingCall);
      const blocks = document.querySelectorAll('pre code, pre, code');
      for (const el of blocks) {
        if (el.getAttribute('data-dh-tool-hidden') === '1') continue;
        const cls = (el.className || '') + ' ' + (el.parentElement && el.parentElement.className || '');
        const text = el.textContent || '';
        const isFence = /language-(?:invoke|dsml|tool_call)|\b(?:invoke|dsml|tool_call)\b/i.test(cls) || (/^```(?:invoke|dsml|tool_call)\b/i.test(text.trim()) && /<(?:antml:)?(?:function_calls|invoke)\b|"tool"\s*:/.test(text));
        // Only hide if inside assistant message and looks like tool JSON
        if (!isFence && text.indexOf('"tool"') === -1) continue;
        const msg = el.closest('div.ds-message, div[class*="message"]');
        if (!msg) continue;
        // Prefer class language-tool_call
        if (/language-(?:invoke|dsml|tool_call)|\b(?:invoke|dsml|tool_call)\b/i.test(cls) || (/<(?:antml:)?function_calls\b/i.test(text) && /language-/i.test(cls))) {
          const pre = el.tagName === 'PRE' ? el : el.closest('pre') || el;
          if (pre.getAttribute('data-dh-tool-hidden') === '1') continue;
          pre.setAttribute('data-dh-tool-hidden', '1');
          pre.style.display = 'none';
          // Placeholder chip if none yet
          if (!pre.parentElement.querySelector(':scope > .dh-tool-fence-placeholder')) {
            const ph = document.createElement('div');
            ph.className = 'dh-tool-fence-placeholder';
            ph.textContent = 'Tool call';
            ph.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:4px 10px;margin:4px 0;border-radius:999px;font:12px/1.3 system-ui,sans-serif;background:rgba(34,197,94,.12);color:#86efac;border:1px solid rgba(34,197,94,.35)';
            pre.parentElement.insertBefore(ph, pre);
          }
        }
      }
    } catch (e) { log('hideToolCallCodeBlocks', e); }
  }

  function hideSystemPromptBubbles() {
    try {
      const nodes = document.querySelectorAll('div.ds-message, div[class*="message"], div[class*="Message"], div.ds-markdown');
      for (const el of nodes) {
        if (el.getAttribute('data-dh-sys-cleaned') === '1') continue;
        const raw = el.textContent || '';
        if (raw.indexOf('[D-HARNESS SYSTEM') === -1 && raw.indexOf('# D-Harness agent') === -1 && raw.indexOf('[End system]') === -1) continue;
        const userPart = extractUserFromEmbedded(raw) || sessionStorage.getItem('__dh_last_user_text') || '';
        if (!userPart) {
          // Still hide system-only bubbles (empty user edge case)
          try { el.style.display = 'none'; el.setAttribute('data-dh-sys-cleaned', '1'); } catch (_) {}
          continue;
        }

        // Rewrite every text-bearing leaf that still shows the system block
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
        const textNodes = [];
        let n;
        while ((n = walker.nextNode())) {
          if (n.nodeValue && (n.nodeValue.indexOf('[D-HARNESS') !== -1 || n.nodeValue.indexOf('# D-Harness') !== -1 || n.nodeValue.indexOf('[End system') !== -1)) {
            textNodes.push(n);
          }
        }
        if (textNodes.length) {
          // Collapse to a single visible user message
          textNodes[0].nodeValue = userPart;
          for (let i = 1; i < textNodes.length; i++) textNodes[i].nodeValue = '';
          el.setAttribute('data-dh-sys-cleaned', '1');
        } else if ((el.innerText || '').indexOf('[D-HARNESS') !== -1) {
          el.textContent = userPart;
          el.setAttribute('data-dh-sys-cleaned', '1');
        }
        // Hide parent wrapper overflow if still huge
        const wrap = el.closest('[class*="message"]') || el.parentElement;
        if (wrap && (wrap.textContent || '').indexOf('[D-HARNESS SYSTEM') !== -1 && wrap !== el) {
          try {
            const wWalk = document.createTreeWalker(wrap, NodeFilter.SHOW_TEXT, null);
            let wn, first = true;
            while ((wn = wWalk.nextNode())) {
              if (!wn.nodeValue) continue;
              if (wn.nodeValue.indexOf('[D-HARNESS') !== -1 || wn.nodeValue.indexOf('# D-Harness') !== -1) {
                if (first) { wn.nodeValue = userPart; first = false; }
                else wn.nodeValue = '';
              }
            }
          } catch (_) {}
        }
      }
    } catch (e) { log('hideSystemPromptBubbles', e); }
  }

  // Continuous cleanup — React re-renders often restore the full user payload
  try {
    if (!window.__dhSysHideObs) {
      let scheduled = false;
      window.__dhSysHideObs = new MutationObserver(function () {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(function () {
          scheduled = false;
          hideSystemPromptBubbles(); hideToolCallCodeBlocks();
        });
      });
      window.__dhSysHideObs.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    }
  } catch (_) {}

  function normalizeToolText(text) {
    return String(text || '')
      .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"')
      .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'")
      .replace(/```(?:json|JSON|javascript|js)?\s*/g, '\n')
      .replace(/```/g, '\n');
  }

  function looksLikeToolJson(text) {
    const t = normalizeToolText(text);
    if (!/"tool"\s*:/.test(t)) return false;
    // incomplete if has "tool" but no parseable object yet
    return extractToolCall(t) == null;
  }


  /**
   * Required tool format:
   * ```tool_call
   * {"tool":"NAME","description":"…","args":{}}
   * ~~~```
   * Closer is ~~~``` (three tildes + three backticks) OR a line end_tool_call.
   * Payload may contain normal ``` safely until the custom closer.
   */
  var TOOL_CALL_OPEN_RE = /```tool_call\b[^\n]*\r?\n/i;
  // Body until ~~~``` or end_tool_call (line)
  var TOOL_CALL_FENCE_RE = /```tool_call\b[^\n]*\r?\n([\s\S]*?)(?:~~~```|^\s*end_tool_call\s*$)/gim;

  function parseToolCallBody(body, source) {
    var text = String(body || '').trim();
    if (!text) {
      return { error: true, code: 'EMPTY_TOOL_CALL', message: 'tool_call block is empty', source: source, hint: 'Put JSON between ```tool_call and ~~~``` (or end_tool_call)' };
    }
    // Strip optional leading "json" language residue
    if (/^json\s*\n/i.test(text)) text = text.replace(/^json\s*\n/i, '');
    var parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      return {
        error: true,
        code: 'JSON_PARSE_ERROR',
        message: 'Invalid JSON inside tool_call: ' + (e && e.message ? e.message : String(e)),
        source: source,
        raw: text.slice(0, 2000),
        hint: 'Emit complete JSON inside the fence. Example:\n```tool_call\n{"tool":"list_tools","description":"catalog","args":{}}\n~~~```\nNo trailing commas, no comments, no DSML.'
      };
    }
    var list = [];
    if (Array.isArray(parsed)) {
      parsed.forEach(function (item, i) {
        list.push({ item: item, index: i });
      });
    } else {
      list.push({ item: parsed, index: 0 });
    }
    var out = [];
    for (var li = 0; li < list.length; li++) {
      var obj = list[li].item;
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        out.push({
          error: true,
          code: 'NOT_OBJECT',
          message: 'Each tool call must be a JSON object with tool and args',
          source: source,
          index: list[li].index,
          hint: 'Example: {"tool":"workspace.ls","description":"list","args":{}}'
        });
        continue;
      }
      if (typeof obj.tool !== 'string' || !obj.tool.trim()) {
        out.push({
          error: true,
          code: 'MISSING_TOOL',
          message: 'Missing or empty "tool" field',
          source: source,
          index: list[li].index,
          receivedKeys: Object.keys(obj),
          hint: 'Required: "tool" string from list_tools'
        });
        continue;
      }
      var name = obj.tool.trim();
      if (/\s/.test(name)) {
        out.push({
          error: true,
          code: 'INVALID_TOOL_NAME',
          message: 'tool name must not contain whitespace: ' + name,
          source: source,
          index: list[li].index
        });
        continue;
      }
      if (obj.args == null) obj.args = {};
      if (typeof obj.args !== 'object' || Array.isArray(obj.args)) {
        out.push({
          error: true,
          code: 'ARGS_NOT_OBJECT',
          message: '"args" must be a JSON object (use {} if empty)',
          source: source,
          index: list[li].index,
          hint: 'Got type ' + (Array.isArray(obj.args) ? 'array' : typeof obj.args)
        });
        continue;
      }
      out.push({
        error: false,
        obj: { tool: name, description: obj.description || obj.desc || '', args: obj.args },
        full: JSON.stringify({ tool: name, description: obj.description || '', args: obj.args }),
        source: source,
        index: list[li].index
      });
    }
    return out;
  }


  /**
   * Claude / Claude Code style tool calls (preferred — strong in DeepSeek training data):
   *
   * <function_calls>
   *   <invoke name="shell">
   *     <parameter name="cmd">ls -la</parameter>
   *   </invoke>
   * </function_calls>
   *
   * Also accepts antml: namespace, bare <invoke>, and parallel invokes.
   * Mapped to internal {tool, description, args} objects.
   */
  var CLAUDE_NAME_MAP = {
    bash: 'shell', Bash: 'shell', BASH: 'shell',
    shell: 'shell', Shell: 'shell', sh: 'shell', cmd: 'shell',
    term: 'term', Term: 'term',
    Read: 'workspace.read', read: 'workspace.read', read_file: 'workspace.read',
    Write: 'workspace.write', write: 'workspace.write', write_file: 'workspace.write',
    Edit: 'workspace.patch', edit: 'workspace.patch', edit_file: 'workspace.patch',
    Glob: 'workspace.glob', glob: 'workspace.glob',
    Grep: 'workspace.grep', grep: 'workspace.grep',
    list_tools: 'list_tools', ListTools: 'list_tools',
    describe: 'describe', Describe: 'describe'
  };

  function mapClaudeToolName(name) {
    var n = String(name || '').trim();
    if (!n) return n;
    if (CLAUDE_NAME_MAP[n]) return CLAUDE_NAME_MAP[n];
    var low = n.toLowerCase();
    if (CLAUDE_NAME_MAP[low]) return CLAUDE_NAME_MAP[low];
    // Claude Code often uses Title Case single tools
    if (low === 'bash' || low === 'shell') return 'shell';
    return n;
  }

  function mapClaudeArgs(tool, params) {
    var args = params && typeof params === 'object' ? Object.assign({}, params) : {};
    // Claude Code Bash uses "command"
    if (tool === 'shell' || tool === 'term' || tool === 'exec') {
      if (args.command && !args.cmd && !args.sh) {
        args.cmd = args.command;
        delete args.command;
      }
    }
    // Read/Write path aliases
    if (args.file_path && !args.path) {
      args.path = args.file_path;
      delete args.file_path;
    }
    if (args.filePath && !args.path) {
      args.path = args.filePath;
      delete args.filePath;
    }
    // Edit aliases
    if (args.old_string && !args.old) args.old = args.old_string;
    if (args.new_string && !args.new) args.new = args.new_string;
    // script may be JSON string
    if (typeof args.script === 'string') {
      var s = args.script.trim();
      if (s.charAt(0) === '[' || s.charAt(0) === '{') {
        try { args.script = JSON.parse(s); } catch (_) {}
      }
    }
    return args;
  }

  function parseInvokeParameters(inner) {
    var params = {};
    var pre = /<parameter\s+name=["']([^"']+)["']\s*>([\s\S]*?)<\/parameter>/gi;
    var m;
    while ((m = pre.exec(inner)) !== null) {
      var key = m[1];
      var val = m[2];
      // Unescape minimal XML entities
      val = val.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
      // Trim one outer newline common in Claude outputs
      if (val.charAt(0) === '\n') val = val.slice(1);
      if (val.slice(-1) === '\n') val = val.slice(0, -1);
      // Try JSON for objects/arrays/numbers/bools
      var trimmed = val.trim();
      if (trimmed === 'true') params[key] = true;
      else if (trimmed === 'false') params[key] = false;
      else if (/^-?\d+(\.\d+)?$/.test(trimmed)) params[key] = Number(trimmed);
      else if ((trimmed.charAt(0) === '{' && trimmed.slice(-1) === '}') ||
               (trimmed.charAt(0) === '[' && trimmed.slice(-1) === ']')) {
        try { params[key] = JSON.parse(trimmed); }
        catch (_) { params[key] = val; }
      } else {
        params[key] = val;
      }
    }
    // Alternate: <arg_name>value</arg_name> without parameter wrapper
    if (!Object.keys(params).length) {
      var simple = /<([a-zA-Z_][\w]*)>([\s\S]*?)<\/\1>/g;
      while ((m = simple.exec(inner)) !== null) {
        if (/^(invoke|function_calls|antml:invoke|parameter)$/i.test(m[1])) continue;
        params[m[1]] = m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      }
    }
    return params;
  }

  function extractClaudeInvokes(raw) {
    var text = normalizeToolText(raw || '');
    var results = [];
    // Prefer full function_calls blocks
    var blockRe = /<(?:antml:)?function_calls\b[^>]*>([\s\S]*?)<\/(?:antml:)?function_calls>/gi;
    var blocks = [];
    var bm;
    while ((bm = blockRe.exec(text)) !== null) {
      blocks.push({ inner: bm[1], full: bm[0], index: bm.index });
    }
    // Also bare invokes not inside a captured block
    var searchRegions = blocks.length
      ? blocks
      : [{ inner: text, full: text, index: 0 }];

    var invokeRe = /<(?:antml:)?invoke\b([^>]*)>([\s\S]*?)<\/(?:antml:)?invoke>/gi;
    for (var ri = 0; ri < searchRegions.length; ri++) {
      var region = searchRegions[ri];
      invokeRe.lastIndex = 0;
      var im;
      var n = 0;
      while ((im = invokeRe.exec(region.inner)) !== null && n < 40) {
        n++;
        var attr = im[1] || '';
        var nameMatch = attr.match(/\bname\s*=\s*["']([^"']+)["']/i);
        if (!nameMatch) {
          results.push({
            error: true,
            code: 'CLAUDE_INVOKE_NO_NAME',
            message: 'invoke missing name attribute',
            source: 'claude_xml',
            raw: im[0].slice(0, 500),
            hint: 'Use <invoke name="shell">...</invoke> inside <function_calls>'
          });
          continue;
        }
        var rawName = nameMatch[1];
        var tool = mapClaudeToolName(rawName);
        var params = parseInvokeParameters(im[2] || '');
        var args = mapClaudeArgs(tool, params);
        var desc = args.description || args.desc || '';
        if (args.description) delete args.description;
        if (args.desc) delete args.desc;
        results.push({
          obj: {
            tool: tool,
            description: String(desc).slice(0, 120),
            args: args
          },
          full: im[0],
          end: (region.index || 0) + im.index + im[0].length,
          source: 'claude_xml',
          protocol: 'claude_invoke',
          claudeName: rawName
        });
      }
    }
    return results;
  }

  function hasOpenClaudeInvoke(text) {
    text = String(text || '');
    if (/<(?:antml:)?function_calls\b/i.test(text) && !/<\/(?:antml:)?function_calls>/i.test(text)) return true;
    // Open invoke without close
    var opens = (text.match(/<(?:antml:)?invoke\b/gi) || []).length;
    var closes = (text.match(/<\/(?:antml:)?invoke>/gi) || []).length;
    return opens > closes;
  }

  function extractToolCallFences(raw) {
    var text = normalizeToolText(raw);
    var results = [];
    // Only fenced blocks: ```invoke | ```dsml | ```tool_call
    // Close: normal ``` OR ~~~``` OR end_tool_call line
    var re = /```(?:invoke|dsml|tool_call)\b[^\n]*\r?\n([\s\S]*?)(?:\r?\n```\s*|(?:\s*~~~```|\s*```~~~)|(?:^|\n)\s*end_tool_call\s*(?=\n|$)|(?:^|\n)\s*END_TOOL_CALL\s*(?=\n|$))/gi;
    var m;
    var n = 0;
    while ((m = re.exec(text)) !== null && n < 40) {
      var body = m[1];
      var parsed;
      // Prefer XML invoke inside fence
      if (/<(?:antml:)?(?:function_calls|invoke)\b/i.test(body)) {
        var inv = extractClaudeInvokes(body);
        if (inv && inv.length) {
          parsed = inv.map(function (x) {
            if (x && x.error) return x;
            var o = (x && x.obj) ? x.obj : x;
            return {
              tool: o.tool,
              description: o.description || '',
              args: o.args || {},
              full: x.full || JSON.stringify({ tool: o.tool, args: o.args || {} }),
              source: 'fence-xml',
              protocol: 'claude_invoke'
            };
          });
        } else {
          parsed = {
            error: true,
            code: 'XML_PARSE_ERROR',
            message: 'Fence looks like invoke XML but could not parse',
            source: 'fence',
            raw: body.slice(0, 1500),
            hint: 'Use <function_calls><invoke name="tool">…</invoke></function_calls> inside ```invoke'
          };
        }
      } else {
        parsed = parseToolCallBody(body, 'fence');
      }
      if (Array.isArray(parsed)) {
        parsed.forEach(function (p) {
          p.end = m.index + m[0].length;
          p.fence = m[0];
          results.push(p);
        });
      } else if (parsed && parsed.error) {
        parsed.end = m.index + m[0].length;
        parsed.fence = m[0];
        results.push(parsed);
      }
      n++;
    }
    return results;
  }

  /** Bare JSON tool objects (legacy) — not executed; returned as format errors so UI can hide + report. */
  function extractLegacyBareToolJson(raw) {
    var text = normalizeToolText(raw);
    text = text.replace(/```tool_call[\s\S]*?(?:\s*~~~```|\s*```~~~|(?:^|\n)\s*end_tool_call\s*(?=\n|$)|(?:^|\n)\s*END_TOOL_CALL\s*(?=\n|$))/gi, ' ');
    text = text.replace(/TOOL_RESULT:\s*\{[\s\S]*?\}(?=\s*$|\s*\{|"tool")/g, ' ');
    var results = [];
    var idx = 0;
    var n = 0;
    while ((idx = text.indexOf('"tool"', idx)) !== -1 && n < 20) {
      var start = text.lastIndexOf('{', idx);
      if (start === -1) { idx += 6; continue; }
      var depth = 0, str = false, esc = false;
      for (var i = start; i < text.length; i++) {
        var c = text[i];
        if (str) {
          if (esc) esc = false;
          else if (c === '\\\\') esc = true;
          else if (c === '"') str = false;
        } else {
          if (c === '"') str = true;
          else if (c === '{') depth++;
          else if (c === '}') {
            depth--;
            if (depth === 0) {
              var cand = text.slice(start, i + 1);
              try {
                var obj = JSON.parse(cand);
                if (obj && typeof obj.tool === 'string' && obj.tool.trim()) {
                  results.push({
                    error: true,
                    code: 'MISSING_TOOL_CALL_FENCE',
                    message: 'Tool JSON must be inside a tool_call code block',
                    source: 'legacy-bare',
                    raw: cand.slice(0, 1500),
                    tool: obj.tool,
                    hint: 'Wrap as: ```tool_call\n{"tool":"' + obj.tool + '","args":{}}\n~~~```'
                  });
                  n++;
                  idx = i + 1;
                  break;
                }
              } catch (_) {}
              break;
            }
          }
        }
      }
      idx += 6;
    }
    return results;
  }

  function isIncompleteToolJson(t) {
    t = normalizeToolText(t || '');
    // Only care about incomplete fenced tool blocks (not bare XML).
    if (/```(?:invoke|dsml|tool_call)\b/i.test(t)) {
      if (/```(?:invoke|dsml|tool_call)\b[^\n]*\r?\n[\s\S]*?(?:\r?\n```\s*|(?:\s*~~~```|\s*```~~~)|(?:^|\n)\s*end_tool_call\s*(?:\n|$))/i.test(t)) return false;
      return true;
    }
    return false;
  }

  function extractToolCall(raw) {
    // Policy: only fenced ```invoke / ```dsml / ```tool_call blocks are tools.
    // Plain-text XML or bare JSON is ignored (no gambling the chat).
    var fences = extractToolCallFences(raw);
    if (fences && fences.length) return fences[0];
    return null;
  }

  /**
   * One extractor for every format (tool_parse.js): invoke XML, DSML (accepted, flagged so the model is
   * told to use invoke next time), fenced blocks and legacy JSON. Falls back to the old scanner only
   * if tool_parse.js failed to load.
   */
  function extractAllToolCalls(raw) {
    var P = window.__DH_PARSE__;
    if (P && typeof P.extractAll === 'function') {
      try { return P.extractAll(raw) || []; } catch (e) { log('parser error, using legacy', e); }
    }
    return extractAllToolCallsLegacy(raw);
  }



  /**
   * DeepSeek DSML (V3.2 / V4 / V4.1 + mangled gateway forms).
   * Canonical:
   *   <｜DSML｜function_calls> … <｜DSML｜invoke name="f"> …
   *   <｜DSML｜parameter name="k" string="true">v</｜DSML｜parameter>
   * Also: tool_calls, spaced " calls", ||DSML||, |DSML|, antml-less invoke inside DSML blocks.
   */
  function normalizeDsmlMarkers(text) {
    var s = String(text || '');
    // Unify fullwidth ｜ and doubled bars to a single sentinel token form
    s = s.replace(/<\/?\s*\|{0,2}｜?\s*DSML\s*｜?\s*\|{0,2}\s*/gi, function (m) {
      var close = m.indexOf('/') === 1 || m.charAt(1) === '/';
      return close ? '</__DSML__' : '<__DSML__';
    });
    // Forms like <||DSML||tool_calls> already partially handled; also <__DSML__ tool_calls>
    return s;
  }

  function extractDsmlInvokes(raw) {
    var text = normalizeToolText(raw || '');
    var norm = normalizeDsmlMarkers(text);
    var results = [];

    // Block: <__DSML__function_calls> or tool_calls or calls
    var blockRe = /<__DSML__\s*(function_calls|tool_calls|calls)\s*>([\s\S]*?)<\/__DSML__\s*(?:function_calls|tool_calls|calls)\s*>/gi;
    var blocks = [];
    var bm;
    while ((bm = blockRe.exec(norm)) !== null) {
      blocks.push({ inner: bm[2], full: bm[0], index: bm.index });
    }

    // Fallback: original unicode DSML without normalize success
    if (!blocks.length) {
      var uni = /<\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*(function_calls|tool_calls|\s*calls)\s*>([\s\S]*?)<\s*\/\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*(?:function_calls|tool_calls|\s*calls)\s*>/gi;
      while ((bm = uni.exec(text)) !== null) {
        blocks.push({ inner: bm[2], full: bm[0], index: bm.index });
      }
    }

    // Also scan whole text for DSML invokes if no outer block
    var regions = blocks.length ? blocks : [{ inner: norm, full: norm, index: 0 }];

    var invRe = /<__DSML__\s*invoke\b([^>]*)>([\s\S]*?)<\/__DSML__\s*invoke\s*>/gi;
    var invUni = /<\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*invoke\b([^>]*)>([\s\S]*?)<\s*\/\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*invoke\s*>/gi;

    for (var ri = 0; ri < regions.length; ri++) {
      var region = regions[ri];
      var sourceInner = region.inner;
      var reList = [invRe, invUni];
      for (var ri2 = 0; ri2 < reList.length; ri2++) {
        var invReX = reList[ri2];
        invReX.lastIndex = 0;
        var im;
        var n = 0;
        while ((im = invReX.exec(sourceInner)) !== null && n < 40) {
          n++;
          var attr = im[1] || '';
          var nameMatch = attr.match(/\bname\s*=\s*["']([^"']+)["']/i);
          if (!nameMatch) continue;
          var rawName = nameMatch[1];
          var tool = mapClaudeToolName(rawName);
          var params = parseDsmlParameters(im[2] || '');
          var args = mapClaudeArgs(tool, params);
          var desc = args.description || args.desc || '';
          if (args.description) delete args.description;
          if (args.desc) delete args.desc;
          results.push({
            obj: { tool: tool, description: String(desc).slice(0, 120), args: args },
            full: im[0],
            end: (region.index || 0) + im.index + im[0].length,
            source: 'dsml',
            protocol: 'dsml',
            claudeName: rawName
          });
        }
      }
    }
    return results;
  }

  function parseDsmlParameters(inner) {
    var params = {};
    var s = String(inner || '');
    // Normalized form
    var pre = /<__DSML__\s*parameter\b([^>]*)>([\s\S]*?)<\/__DSML__\s*parameter\s*>/gi;
    var m;
    while ((m = pre.exec(s)) !== null) {
      applyDsmlParam(params, m[1], m[2]);
    }
    // Unicode / bar form
    pre = /<\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*parameter\b([^>]*)>([\s\S]*?)<\s*\/\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*parameter\s*>/gi;
    while ((m = pre.exec(s)) !== null) {
      applyDsmlParam(params, m[1], m[2]);
    }
    // Fallback to Claude-style <parameter name=>
    if (!Object.keys(params).length) {
      return parseInvokeParameters(s);
    }
    return params;
  }

  function applyDsmlParam(params, attr, val) {
    var nameMatch = String(attr || '').match(/\bname\s*=\s*["']([^"']+)["']/i);
    if (!nameMatch) return;
    var key = nameMatch[1];
    var isString = true;
    var sm = String(attr || '').match(/\bstring\s*=\s*["'](true|false)["']/i);
    if (sm) isString = sm[1].toLowerCase() === 'true';
    var v = String(val || '');
    if (v.charAt(0) === '\n') v = v.slice(1);
    if (v.slice(-1) === '\n') v = v.slice(0, -1);
    v = v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"');
    if (isString) {
      params[key] = v;
      return;
    }
    var trimmed = v.trim();
    if (trimmed === 'true') params[key] = true;
    else if (trimmed === 'false') params[key] = false;
    else if (/^-?\d+(\.\d+)?$/.test(trimmed)) params[key] = Number(trimmed);
    else {
      try { params[key] = JSON.parse(trimmed); }
      catch (_) { params[key] = v; }
    }
  }

  function hasOpenDsml(text) {
    var s = normalizeDsmlMarkers(String(text || ''));
    if (/<__DSML__\s*(function_calls|tool_calls|calls)\b/i.test(s) &&
        !/<\/__DSML__\s*(function_calls|tool_calls|calls)\s*>/i.test(s)) return true;
    var opens = (s.match(/<__DSML__\s*invoke\b/gi) || []).length;
    var closes = (s.match(/<\/__DSML__\s*invoke/gi) || []).length;
    if (opens > closes) return true;
    // raw unicode open
    if (/<\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*(function_calls|tool_calls|\s*calls)/i.test(text) &&
        !/<\/\s*[\|｜]{1,2}\s*DSML\s*[\|｜]{1,2}\s*(function_calls|tool_calls|\s*calls)/i.test(text)) return true;
    return false;
  }

  function extractDsmlToolCall(raw) {
    var all = extractDsmlInvokes(raw);
    return all.length ? all[0] : null;
  }
  function extractAllDsmlToolCalls(raw) {
    return extractDsmlInvokes(raw);
  }


  /** Old scanner, kept only as a fallback when tool_parse.js is missing. */
  function extractAllToolCallsLegacy(raw) {
    var dsml = extractDsmlInvokes(raw);
    if (dsml.length) return dsml;
    var claude = extractClaudeInvokes(raw);
    if (claude.length) return claude;
    var fences = extractToolCallFences(raw);
    if (fences.length) return fences;
    // Legacy bare JSON (compat)
    const results = [];
    let text = normalizeToolText(raw);
    text = text.replace(/TOOL_RESULT:\s*\{[\s\S]*?\}(?=\s*$|\s*\{|"tool")/g, ' ');
    // strip any claude blocks so we don't double-parse
    text = text.replace(/<(?:antml:)?function_calls[\s\S]*?<\/(?:antml:)?function_calls>/gi, ' ');
    text = text.replace(/```tool_call[\s\S]*?(?:~~~```|end_tool_call)/gi, ' ');
    try {
      const arrMatch = text.match(/\[\s*\{\s*"tool"\s*:[\s\S]*\}\s*\]/);
      if (arrMatch) {
        const arr = JSON.parse(arrMatch[0]);
        if (Array.isArray(arr)) {
          arr.forEach(function (obj, i) {
            if (obj && typeof obj.tool === 'string') {
              if (!obj.args || typeof obj.args !== 'object') obj.args = {};
              results.push({ obj: obj, full: JSON.stringify(obj), end: 0, index: i, source: 'legacy_json' });
            }
          });
        }
      }
    } catch (_) {}
    if (!results.length) {
      let idx = 0;
      let n = 0;
      while ((idx = text.indexOf('"tool"', idx)) !== -1 && n < 50) {
        let start = text.lastIndexOf('{', idx);
        if (start === -1) { idx += 6; continue; }
        let depth = 0, str = false, esc = false;
        for (let i = start; i < text.length; i++) {
          const c = text[i];
          if (str) {
            if (esc) esc = false;
            else if (c === '\\') esc = true;
            else if (c === '"') str = false;
          } else {
            if (c === '"') str = true;
            else if (c === '{') depth++;
            else if (c === '}') {
              depth--;
              if (depth === 0) {
                const cand = text.slice(start, i + 1);
                try {
                  const obj = JSON.parse(cand);
                  if (obj && typeof obj.tool === 'string' && obj.tool.trim() && !/\s/.test(obj.tool.trim())) {
                    if (obj.tool === 'run_js' && !(obj.args && typeof obj.args.code === 'string')) break;
                    if (!obj.args || typeof obj.args !== 'object' || Array.isArray(obj.args)) obj.args = {};
                    results.push({ obj: obj, full: cand, end: i + 1, index: n, source: 'legacy_json' });
                    n++;
                    idx = i + 1;
                    break;
                  }
                } catch (_) {}
                break;
              }
            }
          }
        }
        idx += 6;
      }
    }
    return results;
  }

  extractToolCall = function(raw) {
    const all = extractAllToolCalls(raw);
    if (all.length) return all[0];
    return null;
  };

  // DSML disabled permanently (1.18+)
  try {
    /* legacy flag ignored — invoke format is the only instructed path */

  } catch (_) {}


  function msgInfo(el) {
    try {
      const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
      let f = fk ? el[fk] : null;
      for (let i = 0; f && i < 10; i++, f = f.return) {
        const p = f.memoizedProps;
        if (p && typeof p === 'object' && p.messageId != null) {
          return { id: String(p.messageId), sessionId: p.sessionId ? String(p.sessionId) : null };
        }
      }
    } catch {}
    const key = el.closest('[data-virtual-list-item-key]')?.getAttribute('data-virtual-list-item-key');
    return key != null ? { id: key, sessionId: null } : null;
  }
  const isRealId = (id) => /^\d+$/.test(id);
  const mkOf = (info) => (info.sessionId || getConvId()) + ':' + info.id;
  function maxRealId(msgs) {
    let m = -1;
    for (const el of msgs) { const i = msgInfo(el); if (i && isRealId(i.id)) m = Math.max(m, +i.id); }
    return m;
  }

  function findWrapper(dsMessage) {
    const p = dsMessage.parentElement;
    if (!p) return null;
    if (p === document.body) return null;
    if (p.id === 'root') return null;
    if (p.classList.contains('ds-virtual-list-visible-items')) return null;
    if (p.classList.contains('ds-virtual-list-items')) return null;
    return p;
  }

  const TERMINAL_SVG = '<svg viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="1" y="2" width="14" height="12" rx="2" stroke="currentColor" stroke-width="1.3"/><path d="M4 6.3L6.5 8.8L4 11.3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 11.3H11.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  const CHEV_SVG = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 6l4 4 4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';


  let toolChain = null;

  function formatDuration(ms) {
    const s = Math.max(1, Math.round(ms / 1000));
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    return m + 'm ' + (s % 60) + 's';
  }

  function hideMsgBody(dsMessage, keepTagline) {
    const w = findWrapper(dsMessage);
    if (!w) return;
    w.setAttribute('data-ds-shim-wrapper', '1');
    // The reply has prose besides the call: hide only the call block and leave the message in place.
    if (UI && UI.hideCalls && UI.hideCalls(dsMessage)) {
      for (const c of w.children) if (c !== keepTagline && c.getAttribute && c.getAttribute('data-ds-shim-hidden') === '1') c.removeAttribute('data-ds-shim-hidden');
      return;
    }
    for (const c of w.children) {
      if (c === keepTagline) continue;
      if (c.getAttribute && c.getAttribute('data-ds-shim-tagline') === '1' && c !== keepTagline) {
        c.style.display = 'none';
        continue;
      }
      c.setAttribute('data-ds-shim-hidden', '1');
    }
  }

  function refreshChainHeader(running) {
    if (!toolChain || !toolChain.tagline) return;
    const tl = toolChain.tagline;
    const steps = tl._dsSteps || [];
    const n = steps.length;
    const elapsed = formatDuration(Date.now() - (tl._dsStartAt || toolChain.startAt));
    const anyErr = steps.some(function (s) { return s.err; });
    const anyRun = running || steps.some(function (s) { return s.running; });
    tl.toggleAttribute('data-ds-shim-running', !!anyRun);
    tl.toggleAttribute('data-ds-shim-err', !!anyErr && !anyRun);
    const txt = tl.querySelector('.ds-shim-txt');
    if (txt) {
      // Prefer concrete last-step label when single step; else aggregate
      if (anyRun) {
        var runStep = null;
        for (var i = steps.length - 1; i >= 0; i--) {
          if (steps[i].running) { runStep = steps[i]; break; }
        }
        txt.textContent = (runStep && runStep.title) ? runStep.title : ('Working… · ' + n);
      } else {
        var lastDone = n ? steps[n - 1] : null;
        txt.textContent = (n === 1 && lastDone && lastDone.title)
          ? lastDone.title
          : ('Used ' + n + (n === 1 ? ' tool' : ' tools') + ' · ' + elapsed);
      }
    }
    const sub = tl.querySelector('.ds-shim-sub');
    if (sub) sub.textContent = anyRun ? elapsed : (n + (n === 1 ? ' step' : ' steps'));
    const title = tl.querySelector('.ds-shim-panel-title');
    if (title) title.textContent = anyRun ? 'In progress' : ('Finished · ' + elapsed);
    renderChainSteps(tl);
  }

  const isUserMessage = (m) => !m.querySelector('div.ds-markdown') && !firstText(m).startsWith('TOOL_RESULT:');
  /** True when a real user message sits between the chip and this reply: that starts a new chain. */
  function userSpokeBetween(tagline, dsMessage) {
    const all = Array.prototype.slice.call(document.querySelectorAll('div.ds-message'));
    const to = all.indexOf(dsMessage);
    for (let i = to - 1; i >= 0; i--) {
      if (all[i].parentElement && all[i].parentElement.contains(tagline)) return false;
      if (isUserMessage(all[i])) return true;
    }
    return false;
  }

  function getOrCreateChain(dsMessage) {
    const conv = getConvId();
    const now = Date.now();
    if (toolChain && toolChain.conv === conv && toolChain.tagline && toolChain.tagline.isConnected
        && (now - toolChain.lastAt) < 600000 && !userSpokeBetween(toolChain.tagline, dsMessage)) {
      toolChain.lastAt = now;
      hideMsgBody(dsMessage, toolChain.tagline);
      return toolChain;
    }
    const tagline = collapseToolMessage(dsMessage, '', false, true, 'Working…', 'Tools used');
    if (!tagline) return null;
    try { tagline.setAttribute('data-ds-shim-keep', '1'); } catch (_) {}
    tagline._dsSteps = [];
    tagline._dsStartAt = now;
    toolChain = { tagline: tagline, startAt: now, conv: conv, lastAt: now };
    hideMsgBody(dsMessage, tagline);
    return toolChain;
  }

    function createTagline(preview = '', isError = false, running = false) {
    const el = document.createElement('div');
    el.setAttribute('data-ds-shim-tagline', '1');
    if (running) el.setAttribute('data-ds-shim-running', '1');
    if (isError) el.setAttribute('data-ds-shim-err', '1');
    el._dsSteps = [];

    const inner = document.createElement('div');
    inner.className = 'ds-shim-inner';

    const ico = document.createElement('span');
    ico.className = 'ds-shim-ico';
    ico.innerHTML = TERMINAL_SVG;
    inner.appendChild(ico);

    const txt = document.createElement('span');
    txt.className = 'ds-shim-txt';
    txt.textContent = running ? 'Working…' : 'Done';
    el._dsRunLabel = 'Working…';
    el._dsDoneLabel = 'Done';
    inner.appendChild(txt);

    const sub = document.createElement('span');
    sub.className = 'ds-shim-sub';
    sub.textContent = '';
    inner.appendChild(sub);

    const chev = document.createElement('span');
    chev.className = 'ds-shim-chev';
    chev.innerHTML = CHEV_SVG;
    inner.appendChild(chev);
    el.appendChild(inner);

    const panel = document.createElement('div');
    panel.className = 'ds-shim-panel';
    panel.innerHTML = '<div class="ds-shim-steps"></div>';
    el.appendChild(panel);
    return el;
  }

  function renderChainSteps(tagline) {
    const box = tagline.querySelector('.ds-shim-steps');
    if (box && UI) UI.renderSteps(box, tagline._dsSteps || []);
  }

  function updateTagline(tagline, preview, isError, running) {
    try {
      if (running) tagline.setAttribute('data-running', '1'); else tagline.removeAttribute('data-running');
      if (isError) tagline.setAttribute('data-error', '1'); else tagline.removeAttribute('data-error');
    } catch (_) {}
    tagline.toggleAttribute('data-ds-shim-running', !!running);
    tagline.toggleAttribute('data-ds-shim-err', !!isError);
    const n = (tagline._dsSteps || []).length;
    const headRun = tagline._dsRunLabel || 'Working…';
    const headDone = n > 1 ? ('Used ' + n + ' tools') : (tagline._dsDoneLabel || 'Done');
    const txtEl = tagline.querySelector('.ds-shim-txt');
    if (txtEl) txtEl.textContent = running ? headRun : headDone;
    renderChainSteps(tagline);
  }

  function applyHiding(wrapper, tagline) {
    const own = wrapper.querySelector(':scope > div.ds-message');
    if (own && UI && UI.hideCalls && UI.hideCalls(own)) {
      if (tagline && own.nextSibling !== tagline) own.after(tagline); // chip sits under the prose, where the call was
      for (const child of wrapper.children) if (child !== tagline && child.getAttribute('data-ds-shim-hidden') === '1') child.removeAttribute('data-ds-shim-hidden');
      return;
    }
    for (const child of wrapper.children) {
      if (child === tagline) continue;
      if (child.getAttribute('data-ds-shim-hidden') !== '1') {
        child.setAttribute('data-ds-shim-hidden', '1');
      }
    }
  }

  function collapseToolMessage(dsMessage, preview, isError, running, runLabel, doneLabel) {
    const wrapper = findWrapper(dsMessage);
    if (!wrapper) { log('no wrapper'); return null; }
    wrapper.setAttribute('data-ds-shim-wrapper', '1');

    let tagline = wrapper.querySelector(':scope > [data-ds-shim-tagline="1"]');
    if (!tagline) {
      tagline = createTagline(preview, isError, running);
      wrapper.insertBefore(tagline, wrapper.firstChild);
      const head = tagline.querySelector('.ds-shim-inner');
      head.setAttribute('role', 'button');
      head.setAttribute('tabindex', '0');
      head.setAttribute('aria-expanded', 'false');
      const toggle = () => {
        const open = tagline.getAttribute('data-ds-shim-expanded') !== '1';
        tagline.setAttribute('data-ds-shim-expanded', open ? '1' : '0');
        head.setAttribute('aria-expanded', open ? 'true' : 'false');
      };
      head.onclick = toggle;
      head.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); toggle(); } };
    }
    if (runLabel) tagline._dsRunLabel = runLabel;
    if (doneLabel) tagline._dsDoneLabel = doneLabel;
    updateTagline(tagline, preview, isError, running);

    applyHiding(wrapper, tagline);
    return tagline;
  }


  // ── Auto-continue (no hard 8-call cap) ─────────────────────
  let autoContinueCount = 0;
  let resultSendLock = false;
  const RESULT_SEND_COOLDOWN_MS = 900;
  let lastResultSendAt = 0;
  const MAX_AUTO_CONTINUE = CONFIG.maxAutoContinue || 40;
  let lastToolChainAt = 0;
  let toolsSinceUser = 0;

  
  async function sendToolResultOnce(payload, sig) {
    if (sig && DONE[sig] && DONE[sig].sent) {
      log('result send skipped: already sent', sig.slice(0, 24));
      return false;
    }
    // A busy lock or cooldown means "wait your turn", not "failed": returning false here used to make
    // the caller unlock the message and run the (possibly mutating) tool a second time.
    const waitUntil = Date.now() + 15000;
    while ((resultSendLock || Date.now() - lastResultSendAt < RESULT_SEND_COOLDOWN_MS) && Date.now() < waitUntil) {
      await new Promise(function (r) { setTimeout(r, 120); });
    }
    if (resultSendLock) {
      log('result send skipped: lock still held after wait');
      return false;
    }
    if (sig && DONE[sig] && DONE[sig].sent) return false;
    resultSendLock = true;
    try {
      const ok = await sendMessage(payload);
      lastResultSendAt = Date.now();
      if (sig) {
        DONE[sig] = DONE[sig] || {};
        DONE[sig].sent = !!ok;
        DONE[sig].at = Date.now();
        try { saveDone(); } catch (_) {}
      }
      return !!ok;
    } finally {
      setTimeout(function () { resultSendLock = false; }, RESULT_SEND_COOLDOWN_MS);
    }
  }

async function maybeAutoContinue() {
    // Off by default. When enabled: only nudge on *explicit* stuck signals —
    // never after N tool calls (that caused fake "continue" storms + chip flicker).
    if (!CONFIG.autoContinue) return;
    if (resultSendLock || busy || sendingLock || isGenerating()) return;
    if (Date.now() - lastResultSendAt < RESULT_SEND_COOLDOWN_MS) return;
    if (autoContinueCount >= Math.min(MAX_AUTO_CONTINUE, 20)) return;
    if (Date.now() - lastToolChainAt > 60000) return;
    if (toolsSinceUser < 1) return;
    const msgs = document.querySelectorAll('div.ds-message');
    if (!msgs.length) return;
    const el = msgs[msgs.length - 1];
    const info = msgInfo(el);
    if (!info || !isRealId(info.id)) return;
    const mk = (info.sessionId || getConvId()) + ':' + info.id;
    if (handled.has(mk)) return;
    const main = el.querySelector('div.ds-markdown.ds-assistant-message-main-content')
      || el.querySelector('div.ds-markdown') || el;
    const text = (main && main.textContent || '').trim();
    if (!text) return;
    if (extractToolCall(text)) return;
    // Strict: only pure placeholder stuck messages
    const looksStuck = /^(continue|next|\.\.\.|…)$/i.test(text);
    if (!looksStuck) return;
    handled.add(mk);
    autoContinueCount++;
    log('auto-continue', autoContinueCount, 'toolsSinceUser', toolsSinceUser);
    setStatus('running');
    await sendMessage('Please continue from the last tool result.');
  }

  let busy = false;
  let staleRejects = 0;
  let toolsOk = 0;
  let toolsFail = 0;
  window.__DH_METRICS__ = function() {
    return { staleRejects, toolsOk, toolsFail, toolsSinceUser, autoContinueCount, version: VERSION };
  };

  let _reqSeq = 0;
  const pendingById = new Map();
  const handled = new Set();
  const retried = new Set();
  const baseline = new Map();


  // ── Agent controls: Stop, Resume, approve held calls ───────
  let stopped = false;
  let runningTool = null;
  let heldResult = null;   // finished tool whose result was not sent because the user paused
  let heldCalls = null;    // calls that need a tap before they run
  const bar = UI ? UI.createBar() : null;

  function updateBar() {
    if (!bar) return;
    if (runningTool) {
      bar.show({
        key: 'run:' + runningTool.since + ':' + stopped, busy: true, since: runningTool.since,
        label: stopped ? 'Pausing after this step' : runningTool.label,
        actions: stopped ? [] : [{ label: 'Stop', run: stopAgent }]
      });
    } else if (heldCalls) {
      const n = heldCalls.tools.length;
      bar.show({
        key: 'calls:' + heldCalls.mk, label: heldCalls.reason + ' · not run',
        actions: [
          { label: n > 1 ? 'Run ' + n : 'Run', primary: true, run: runHeldCalls },
          { label: 'Dismiss', run: () => { heldCalls = null; updateBar(); } }
        ]
      });
    } else if (heldResult) {
      bar.show({
        key: 'held:' + heldResult.sig, label: 'Agent paused',
        actions: [
          { label: 'Send result', primary: true, run: resumeAgent },
          { label: 'Dismiss', run: () => { heldResult = null; updateBar(); } }
        ]
      });
    } else if (!stopped && toolsSinceUser > 0 && isGenerating()) {
      bar.show({ key: 'think', busy: true, label: 'Working · step ' + toolsSinceUser, actions: [{ label: 'Stop', run: stopAgent }] });
    } else {
      bar.hide();
    }
  }

  function stopAgent() {
    stopped = true;
    if (isGenerating()) {
      // DeepSeek's send button doubles as its stop button while a reply streams.
      const b = Array.prototype.find.call(document.querySelectorAll(SEND_SELECTOR), x => btnIcon(x).startsWith(STOP_ICON_PREFIX));
      if (b) b.click();
    }
    try { const n = N(); if (n && n.agentStop) n.agentStop(); } catch (_) {}
    updateBar();
  }

  async function resumeAgent() {
    const held = heldResult;
    if (!held) return;
    stopped = false;
    heldResult = null;
    updateBar();
    const sent = await sendToolResultOnce(held.payload, held.sig);
    if (sent && DONE[held.sig]) { DONE[held.sig].sent = true; delete DONE[held.sig].payload; saveDone(); }
    else if (!sent) { heldResult = held; stopped = true; updateBar(); }
  }

  function runHeldCalls() {
    const h = heldCalls;
    if (!h || busy) return;
    heldCalls = null;
    stopped = false;
    runQueue(h.el, h.tools, h.mk);
    updateBar();
  }

  /** The user typed a new message: it takes over from whatever the agent was doing. */
  function onUserTurn() {
    toolsSinceUser = 0;
    heldCalls = null;
    heldResult = null;
    stopped = !!runningTool;
    updateBar();
  }
  const isRealConv = (id) => String(id).length >= 6 && id !== 'unknown';
  function onTrustedSend(ev) {
    if (!ev.isTrusted) return;
    const input = getInput();
    if (ev.type === 'click') {
      const b = ev.target && ev.target.closest && ev.target.closest(SEND_SELECTOR);
      if (!b) return;
      if (btnIcon(b).startsWith(STOP_ICON_PREFIX)) { stopped = true; updateBar(); return; }
    } else if (ev.key !== 'Enter' || ev.shiftKey || ev.isComposing || ev.target !== input) {
      return;
    }
    // Enter may only add a newline on phones: it counts as sending once the box has emptied.
    if (input && input.value.trim()) setTimeout(() => { if (!input.value.trim()) onUserTurn(); }, 250);
  }
  document.addEventListener('click', onTrustedSend, true);
  document.addEventListener('keydown', onTrustedSend, true);

  async function invokeToolByName(tname, args) {
    args = args || {};
    const name = String(tname || '').trim();
    if (!name) throw new Error('empty tool name');
    if (name === 'tool.search' || name === 'search_tools') return await toolHandlers.tool_search(args);
    if (name === 'text.hash') return await toolHandlers.text_hash(args);
    if (name === 'text.stats') return await toolHandlers.text_stats(args);
    if (name === 'json.parse') return await toolHandlers.json_parse(args);
    if (name === 'json.get') return await toolHandlers.json_get(args);
    if (name === 'url.parse') return await toolHandlers.url_parse(args);
    if (name === 'encode.uri') return await toolHandlers.encode_uri(args);
    if (name === 'decode.uri') return await toolHandlers.decode_uri(args);
    if (name === 'random.int') return await toolHandlers.random_int(args);
    if (name === 'string.split') return await toolHandlers.string_split(args);
    if (name === 'string.join') return await toolHandlers.string_join(args);
    if (name === 'string.replace') return await toolHandlers.string_replace(args);
    if (name === 'sleep') return await toolHandlers.sleep_ms(args);
    if (name === 'time.now') return await toolHandlers.now_iso(args);
    if (name === 'workspace.count') return await toolHandlers.workspace_count(args);
    if (name === 'math.eval') return await toolHandlers.math_eval(args);
    if (name === '__parse_error__') {
      const err = new Error((args && args.error) || 'tool JSON parse failed');
      err.hint = (args && args.hint) || 'Use paste_box or contentB64 for complex content';
      throw err;
    }

    const requestId = 'r-' + (++_reqSeq) + '-' + Date.now().toString(36);
    pendingById.set(requestId, { tool: name, at: Date.now() });

    // Prefer universal native JSON dispatcher (fixes arg unwrapping)
    try {
      const nat = typeof N === 'function' ? N() : null;
      const dh = (typeof DHarness !== 'undefined' && DHarness && typeof DHarness.invokeJson === 'function')
        ? DHarness
        : (nat && typeof nat.invokeJson === 'function' ? nat : null);
      if (dh) {
        // Async keeps the page responsive (timer, Stop button, scrolling) while a tool runs.
        let raw;
        if (nat && typeof nat.invokeAsync === 'function' && window.DHarness && window.DHarness.invokeAsync) {
          raw = nat.invokeAsync(name, args, requestId);
        } else {
          raw = (dh === nat)
            ? dh.invokeJson(name, args, requestId)
            : dh.invokeJson(name, JSON.stringify(args), requestId);
        }
        if (raw && typeof raw.then === 'function') raw = await raw;
        let parsed = raw;
        if (typeof raw === 'string') {
          try { parsed = JSON.parse(raw); } catch (_) { parsed = { ok: true, data: raw }; }
        }
        // Stale response guard
        const gotId = (parsed && (parsed.requestId || (parsed.meta && parsed.meta.requestId))) || null;
        const gotTool = (parsed && (parsed.tool || (parsed.meta && parsed.meta.tool))) || null;
        if (gotId && gotId !== requestId) {
          const err = new Error('STALE_RESPONSE: expected ' + requestId + ' got ' + gotId);
          err.code = 'STALE_RESPONSE';
          err.retryable = true;
          staleRejects++;
          throw err;
        }
        if (gotTool && gotTool !== name && gotTool !== '__parse_error__') {
          const err = new Error('STALE_RESPONSE: expected tool ' + name + ' got ' + gotTool);
          err.code = 'STALE_RESPONSE';
          err.retryable = true;
          throw err;
        }
        // Stamp expected ids if native omitted them
        if (parsed && typeof parsed === 'object') {
          parsed.requestId = requestId;
          parsed.tool = name;
          parsed.meta = parsed.meta || {};
          parsed.meta.requestId = requestId;
          parsed.meta.tool = name;
        }
        pendingById.delete(requestId);
        if (parsed && parsed.ok === false) {
          const e = parsed.error;
          const msg = (e && (e.message || e.code)) || parsed.error || 'tool failed';
          const err = new Error(typeof msg === 'string' ? msg : JSON.stringify(msg));
          err.payload = parsed;
          throw err;
        }
        return parsed;
      }
    } catch (e) {
      if (e && e.code === 'STALE_RESPONSE') throw e;
      // fall through to legacy paths only if invokeJson missing
      if (String(e.message || e).indexOf('invokeJson') === -1 && e.payload) throw e;
    }

    // paste_box stays async UI
    if (name === 'paste_box') {
      pendingById.delete(requestId);
      return await toolHandlers.paste_box(args);
    }
    if (name === 'run_js') {
      pendingById.delete(requestId);
      const code = args.code;
      const longWait = typeof code === 'string' && code.indexOf('paste_box') !== -1;
      const r = await runInSandbox(code, longWait ? 0 : undefined);
      if (r && r.ok === false) throw new Error(r.error || 'run_js failed');
      return r && Object.prototype.hasOwnProperty.call(r, 'result') ? r.result : r;
    }

    // Async network tools via native_bridge
    if (name === 'http_request' || name === 'fetch_url') {
      pendingById.delete(requestId);
      if (typeof toolHandlers.http_request === 'function') return await toolHandlers.http_request(args);
      const nat = N();
      if (nat && nat.http_request) return await nat.http_request(args);
    }
    if (name === 'github.request' || name === 'github.me' || name === 'github.repos') {
      pendingById.delete(requestId);
      const nat = N();
      if (name === 'github.me' && nat && nat.github && nat.github.me) return await nat.github.me();
      if (name === 'github.repos' && nat && nat.github && nat.github.repos) return await nat.github.repos(args.per_page || args.limit || 10);
      if (nat && nat.github && nat.github.request) return await nat.github.request(args.method || 'GET', args.path, args.body);
    }
    if (name === 'research.web' || name === 'research.preview' || name === 'research.html_text') {
      pendingById.delete(requestId);
      const nat = N();
      if (nat && nat.research) {
        if (name === 'research.web' && nat.research.web) return await nat.research.web(args.query || args.q || '', args.maxSources || args.limit || 5);
        if (name === 'research.preview' && nat.research.preview) return await nat.research.preview(args.url);
        if (name === 'research.html_text' && nat.research.html_text) return await nat.research.html_text(args.url, args.maxChars);
      }
    }

    // Legacy dotted path via native_bridge object graph
    if (name.indexOf('.') !== -1) {
      try {
        const nat = N();
        if (nat && nat.available) {
          const parts = name.split('.');
          let cur = nat;
          for (const part of parts) {
            if (cur == null) break;
            cur = cur[part];
          }
          if (typeof cur === 'function') {
            // Pass JSON string if function length is 1 and name suggests json
            pendingById.delete(requestId);
            if (name === 'workspace.write') return await cur(args.path, args.content);
            if (name === 'workspace.read') return await cur(args.path, args.maxBytes || 0);
            if (name === 'workspace.ls' || name === 'workspace.mkdir' || name === 'workspace.rm' || name === 'workspace.stat') return await cur(args.path);
            if (name === 'workspace.grep') return await cur(args.query || args.pattern, !!args.regex, args.maxHits || 50);
            if (name === 'workspace.head' || name === 'workspace.tail') return await cur(args.path, args.lines || 40);
            if (cur.length <= 1) return await cur(args);
            return await cur(args);
          }
        }
      } catch (e) {
        pendingById.delete(requestId);
        throw e;
      }
    }

    if (typeof toolHandlers[name] === 'function') {
      pendingById.delete(requestId);
      return await toolHandlers[name](args);
    }

    pendingById.delete(requestId);
    throw new Error('unknown tool: ' + name + ' — call list_tools');
  }


  function compactResult(str) {
    if (!CONFIG.compactToolResults) return str;
    const max = CONFIG.compactMaxChars || 4000;
    if (!str || str.length <= max) return str;
    // Keep head + tail for structure
    const head = Math.floor(max * 0.7);
    const tail = Math.floor(max * 0.25);
    return str.slice(0, head) + '\n…[compacted ' + (str.length - head - tail) + ' chars]…\n' + str.slice(-tail);
  }


  /** User-facing label for tool chips (no protocol jargon). */
  function humanLabelForTool(toolName, args, description, phase) {
    var name = String(toolName || '').trim();
    var args = args && typeof args === 'object' ? args : {};
    var d = String(description || '').trim();
    // Strip protocol noise from model descriptions
    d = d.replace(/\s*via\s*(DSML|Claude(\s*invoke)?|tool_call|fence)\s*/gi, ' ').replace(/\s+/g, ' ').trim();
    if (/^(via\s+)?(dsml|claude)/i.test(d)) d = '';
    if (d && d.length >= 3 && d.length <= 64 && !/^[a-z0-9_.]+$/i.test(d)) {
      // Model gave a readable description
      if (phase === 'run' && !/…$|\.\.\.$|ing\b/i.test(d)) return d;
      if (phase === 'done') return d;
      return d;
    }
    var base = name;
    var a0 = function (k) { return args[k] != null && String(args[k]).trim() !== '' ? String(args[k]).trim() : ''; };
    // Skills
    if (name === 'skill.read' || name === 'skills.read' || name === 'skill') {
      var sn = a0('name') || a0('skill') || a0('id') || 'skill';
      return phase === 'run' ? ('Reading ' + sn + ' skill') : ('Read ' + sn + ' skill');
    }
    if (name === 'skill.list' || name === 'skills' || name === 'skills.list') {
      return phase === 'run' ? 'Listing skills' : 'Listed skills';
    }
    if (name === 'list_tools' || name === 'list' || name === 'list tools') {
      return phase === 'run' ? 'Listing tools' : 'Listed tools';
    }
    if (name === 'describe') {
      var tn = a0('tool') || a0('name') || 'tool';
      return phase === 'run' ? ('Describing ' + tn) : ('Described ' + tn);
    }
    if (name === 'shell' || name === 'Bash' || name === 'bash' || name === 'sh' || name === 'cmd') {
      var c = a0('cmd') || a0('command') || a0('sh');
      if (args.script) return phase === 'run' ? 'Running shell pipeline' : 'Shell pipeline done';
      if (c) {
        var short = c.length > 40 ? c.slice(0, 37) + '…' : c;
        return phase === 'run' ? ('Running: ' + short) : ('Ran: ' + short);
      }
      return phase === 'run' ? 'Running shell' : 'Shell finished';
    }
    if (name === 'term' || name === 'exec') {
      return phase === 'run' ? 'Running command' : 'Command finished';
    }
    if (name.indexOf('workspace.read') === 0) {
      var path = a0('path') || a0('file') || 'file';
      return phase === 'run' ? ('Reading ' + path) : ('Read ' + path);
    }
    if (name === 'workspace.append') {
      var apath = a0('path') || a0('file') || 'file';
      return phase === 'run' ? ('Appending to ' + apath) : ('Appended to ' + apath);
    }
    if (name.indexOf('workspace.write') === 0) {
      var path = a0('path') || a0('file') || 'file';
      return phase === 'run' ? ('Writing ' + path) : ('Wrote ' + path);
    }
    if (name === 'workspace.ls' || name === 'workspace.list') {
      return phase === 'run' ? 'Listing workspace' : 'Listed workspace';
    }
    if (name.indexOf('workspace.') === 0) {
      var act = name.slice(10).replace(/_/g, ' ');
      return phase === 'run' ? ('Workspace: ' + act) : ('Workspace ' + act + ' done');
    }
    if (name.indexOf('github.') === 0) {
      var act = name.slice(7).replace(/_/g, ' ');
      var map = {
        'push file': phase === 'run' ? 'Pushing file to GitHub' : 'Pushed file to GitHub',
        'pull': phase === 'run' ? 'Pulling from GitHub' : 'Pulled from GitHub',
        'request': phase === 'run' ? 'GitHub API request' : 'GitHub API done',
        'me': phase === 'run' ? 'Checking GitHub account' : 'GitHub account',
        'pr create': phase === 'run' ? 'Creating pull request' : 'Pull request created',
        'diff': phase === 'run' ? 'Fetching diff' : 'Diff ready'
      };
      if (map[act]) return map[act];
      return phase === 'run' ? ('GitHub: ' + act) : ('GitHub ' + act);
    }
    if (name === 'http_request' || name === 'fetch_url') {
      var u = a0('url') || a0('uri') || '';
      var host = u.replace(/^https?:\/\//, '').split('/')[0] || 'URL';
      return phase === 'run' ? ('Fetching ' + host) : ('Fetched ' + host);
    }
    if (name === 'http.fetch_to_file') {
      return phase === 'run' ? 'Downloading file' : 'Downloaded file';
    }
    if (name.indexOf('research.') === 0) {
      return phase === 'run' ? 'Researching' : 'Research done';
    }
    if (name.indexOf('device.') === 0) {
      return phase === 'run' ? 'Reading device' : 'Device info ready';
    }
    if (name.indexOf('clipboard.') === 0) {
      return phase === 'run' ? 'Clipboard' : 'Clipboard done';
    }
    // Generic: workspace.write style → "Workspace write"
    var pretty = name.replace(/[._]/g, ' ').replace(/\s+/g, ' ').trim();
    pretty = pretty.replace(/\b\w/g, function (c) { return c; }); // keep lower for calm UI
    if (phase === 'run') {
      if (/e$/.test(pretty)) return pretty.charAt(0).toUpperCase() + pretty.slice(1) + '…';
      return pretty.charAt(0).toUpperCase() + pretty.slice(1);
    }
    return pretty.charAt(0).toUpperCase() + pretty.slice(1) + ' done';
  }

  async function processToolCall(dsMessage, tool, mk, sig) {
    const tname = tool.obj.tool;
    const desc = String(tool.obj.description || tool.obj.discription || '').trim();
    const args = tool.obj.args || {};
    const runLabel = humanLabelForTool(tname, args, desc, 'run');
    const doneLabel = humanLabelForTool(tname, args, desc, 'done');
    log('tool call:', tname, runLabel, '| msg:', mk);
    toolsSinceUser++;
    lastToolChainAt = Date.now();
    // Always create/refresh a visible chip first (before any await)
    let chain = getOrCreateChain(dsMessage);
    if (!chain || !chain.tagline) {
      collapseToolMessage(dsMessage, runLabel, false, true, runLabel, doneLabel);
      chain = getOrCreateChain(dsMessage);
    }
    if (chain && chain.tagline) {
      try { chain.tagline.setAttribute('data-ds-shim-keep', '1'); } catch (_) {}
      try { chain.tagline.setAttribute('data-running', '1'); chain.tagline.removeAttribute('data-error'); } catch (_) {}
      chain.tagline._dsSteps = chain.tagline._dsSteps || [];
      chain.tagline._dsSteps.push({
        tool: runLabel,
        title: runLabel,
        desc: doneLabel,
        running: true,
        err: false
      });
      refreshChainHeader(true);
    } else {
      collapseToolMessage(dsMessage, desc || tname, false, true, runLabel, doneLabel);
    }

    setStatus('running');
    try {
      const n = typeof N === 'function' ? N() : null;
      if (n && typeof n.agentBegin === 'function') n.agentBegin(tname, desc || tname);
    } catch (e) { log('agentBegin', e); }

    let res;
    const startedIn = getConvId();
    const startedAt = Date.now();
    runningTool = { label: runLabel, since: startedAt };
    updateBar();
    try {
      const result = await invokeToolByName(tname, tool.obj.args || {});
      res = { ok: true, result };
    } catch (err) {
      // Keep the native error object (code, hint, didYouMean) so the model can correct itself.
      res = { ok: false, error: String(err && err.message || err), result: err && err.payload };
    } finally {
      runningTool = null;
    }
    log('result:', res);
    const un = UI ? UI.unwrapResult(res.result) : { data: res.result, error: null, hints: [] };
    const errorObj = res.ok ? null : (un.error || { message: res.error });
    try {
      if (toolChain && toolChain.tagline && toolChain.tagline._dsSteps && toolChain.tagline._dsSteps.length) {
        const last = toolChain.tagline._dsSteps[toolChain.tagline._dsSteps.length - 1];
        if (last && last.running) {
          last.running = false;
          last.err = !res.ok;
          last.title = res.ok ? doneLabel : (runLabel + ' failed');
          last.tool = last.title;
          last.ms = Date.now() - startedAt;
          if (UI) {
            last.input = Object.keys(args).length ? UI.formatDetail(args) : '';
            last.output = UI.formatDetail(res.ok ? un.data : errorObj);
          }
        }
        toolChain.lastAt = Date.now();
        refreshChainHeader(false);
      }
    } catch (_) {}

    const preview = doneLabel || (res.ok ? tname : 'error');
    // One copy of the data only: every duplicated byte is spent from the model's context.
    const payloadObj = { ok: res.ok };
    if (un.data != null) payloadObj.data = un.data;
    if (errorObj) payloadObj.error = errorObj;
    payloadObj.meta = { ms: Date.now() - startedAt, tool: tname };
    // Format notes from the parser first, then native skill suggestions.
    const hints = (Array.isArray(tool.hints) ? tool.hints : []).concat(un.hints);
    if (hints.length) payloadObj.hints = hints.slice(0, 4);
    let payload = 'TOOL_RESULT: ' + JSON.stringify(payloadObj);
    if (payload.length > CONFIG.maxResultChars + 20) {
      const approx = payload.length;
      let spillPath = null;
      try {
        const parsed = JSON.parse(payload.slice(payload.indexOf('{')));
        if (parsed && parsed.spill_path) spillPath = parsed.spill_path;
        // If native already spilled, send compact handle instead of failing
        if (parsed && (parsed.spilled || parsed.spill_path)) {
          payload = 'TOOL_RESULT: ' + JSON.stringify({
            ok: !!parsed.ok,
            spilled: true,
            spill_path: parsed.spill_path,
            bytes: approx,
            preview: (parsed.preview || parsed.text_preview || '').toString().slice(0, 1500),
            meta: { tool: tname }
          });
        } else {
          payload = 'TOOL_RESULT: ' + JSON.stringify({
            ok: false,
            error: {
              kind: 'internal',
              code: 'OUTPUT_TOO_LARGE',
              message: 'output_too_large',
              bytes: approx,
              limit: CONFIG.maxResultChars,
              hint: 'Use shell pipeline, http.fetch_to_file, workspace.read_b64_range, or smaller per_page'
            },
            meta: { tool: tname, truncated: true }
          });
        }
      } catch (_) {
        payload = 'TOOL_RESULT: ' + JSON.stringify({
          ok: false,
          error: { kind: 'internal', code: 'OUTPUT_TOO_LARGE', message: 'output_too_large', bytes: approx },
          meta: { tool: tname, truncated: true }
        });
      }
    }
    const stepSnap = (toolChain && toolChain.tagline && toolChain.tagline._dsSteps)
      ? toolChain.tagline._dsSteps.map(function (s) {
          return { tool: s.tool, title: s.title, desc: s.desc, running: false, err: !!s.err };
        })
      : [];
    DONE[sig] = {
      ok: res.ok, preview, mk, sent: false, payload, t: Date.now(), desc: doneLabel,
      steps: stepSnap, stepCount: stepSnap.length
    };
    // Also store chain aggregate for reload
    try {
      const chainKey = 'chain:' + mk.split(':').slice(0, 2).join(':');
      DONE[chainKey] = {
        ok: res.ok, preview: preview, mk: mk, t: Date.now(),
        steps: stepSnap, stepCount: stepSnap.length, desc: doneLabel
      };
    } catch (_) {}
    const isChainHost = toolChain && toolChain.tagline && toolChain.tagline.isConnected
      && findWrapper(dsMessage) && findWrapper(dsMessage).contains(toolChain.tagline);
    collapsedByMsg.set(mk, {
      preview: isChainHost ? preview : '',
      err: !res.ok,
      desc: doneLabel,
      chainFollower: !isChainHost && !!(toolChain && toolChain.tagline)
    });
    saveDone(); refreshCounts();

    if (toolChain && toolChain.tagline && toolChain.tagline.isConnected) {
      refreshChainHeader(false);
      hideMsgBody(dsMessage, toolChain.tagline);
      // Remove any accidental empty tagline on this message
      const w = findWrapper(dsMessage);
      if (w) {
        w.querySelectorAll(':scope > [data-ds-shim-tagline="1"]').forEach(function (tl) {
          if (tl !== toolChain.tagline) tl.remove();
        });
      }
    } else {
      collapseToolMessage(dsMessage, preview, !res.ok, false, runLabel, doneLabel);
    }
    setStatus(res.ok ? 'idle' : 'error');
    try {
      const n = typeof N === 'function' ? N() : null;
      if (n && typeof n.agentEnd === 'function') n.agentEnd();
    } catch (e) { log('agentEnd', e); }

    if (isRealConv(startedIn) && getConvId() !== startedIn) {
      // The user opened another chat while the tool ran: never post the result there.
      showToast('Chat changed: tool result was not sent', 2600);
      stopped = true;
      return;
    }
    if (stopped) {
      heldResult = { payload, sig };
      updateBar();
      return;
    }
    const sent = await sendToolResultOnce(payload, sig);
    if (sent && DONE[sig]) { DONE[sig].sent = true; delete DONE[sig].payload; saveDone(); }
    else if (!sent) {
      // Only unlock if not already marked sent (avoid resend storms)
      if (!DONE[sig] || !DONE[sig].sent) {
        handled.delete(mk);
        log('send failed — unlocked for retry', mk);
      }
    }
  }

  function hideUserToolResults(msgs) {
    for (const el of msgs) {
      const wrapper = el.parentElement;
      if (!wrapper) continue;
      const isHidden = wrapper.getAttribute('data-ds-shim-hidden') === '1';
      if (isHidden && !CONFIG.debug) continue;
      if (!firstText(el).startsWith('TOOL_RESULT:')) continue;
      if (CONFIG.debug) wrapper.removeAttribute('data-ds-shim-hidden');
      else wrapper.setAttribute('data-ds-shim-hidden', '1');
    }
  }

  function reapplyHiding() {
    const wrappers = document.querySelectorAll('[data-ds-shim-wrapper="1"]');
    if (!wrappers.length) return;
    for (const wrapper of wrappers) {
      const tagline = wrapper.firstElementChild;
      if (!tagline || tagline.getAttribute('data-ds-shim-tagline') !== '1') continue;
      for (const c of wrapper.children) {
        if (c === tagline) continue;
        if (c.getAttribute('data-ds-shim-hidden') !== '1') {
          c.setAttribute('data-ds-shim-hidden', '1');
        }
      }
    }
  }

  function restoreCollapsed(msgs) {
    if (!collapsedByMsg.size) return;
    for (const el of msgs) {
      const wrapper = el.parentElement;
      if (!wrapper) continue;
      if (wrapper.firstElementChild?.getAttribute('data-ds-shim-tagline') === '1') {
        continue; // keep existing chip
      }
      const info = msgInfo(el);
      if (!info || !isRealId(info.id)) continue;
      const c = collapsedByMsg.get(mkOf(info));
      if (!c) continue;
      // Followers of a unified chain: hide body only, no new chip
      if (c.chainFollower) {
        hideMsgBody(el, toolChain && toolChain.tagline);
        continue;
      }
      // Only restore a real chip if we have a meaningful preview or steps
      if (!c.preview && !c.desc && !(c.steps && c.steps.length)) continue;
      const label = c.preview || c.desc || (c.stepCount ? (c.stepCount + ' tools used') : 'Tools used');
      const tl = collapseToolMessage(el, label, c.err, false);
      if (tl && c.steps && c.steps.length) {
        tl._dsSteps = c.steps.map(function (s) {
          return { tool: s.tool, title: s.title || s.tool, desc: s.desc || '', running: false, err: !!s.err };
        });
        try { renderChainSteps(tl); } catch (_) {}
        try { refreshChainHeader(false); } catch (_) {}
        // Update subtitle with real count
        try {
          const sub = tl.querySelector('.ds-shim-sub');
          if (sub) sub.textContent = tl._dsSteps.length + (tl._dsSteps.length === 1 ? ' step' : ' steps');
          const txt = tl.querySelector('.ds-shim-txt');
          if (txt && (!c.preview || c.preview === 'Tools used')) {
            txt.textContent = 'Tools used · ' + tl._dsSteps.length;
          }
        } catch (_) {}
      }
    }
  }

  function pruneEmptyToolChips() {
    // Do not remove taglines aggressively — React re-renders wipe _dsSteps and
    // caused chips to vanish mid-run. Only drop clearly stale disconnected hosts.
    if (toolChain && toolChain.tagline && !toolChain.tagline.isConnected) {
      toolChain = null;
    }
  }

  // Replies seen while they streamed are new, even if the first scan happens after they finished.
  const streamedHere = new Set();
  let streamSample = { mk: '', len: 0 };
  function noteStreaming(msgs) {
    const el = msgs[msgs.length - 1];
    if (!el || !el.querySelector('div.ds-markdown')) return;
    const info = msgInfo(el);
    if (!info || !isRealId(info.id)) return;
    // A loading spinner also looks "busy", so require the text to grow before trusting it as new:
    // otherwise an old reply could have its tool call run again.
    const mk = (info.sessionId || getConvId()) + ':' + info.id;
    const len = (el.textContent || '').length;
    if (streamSample.mk === mk && len > streamSample.len) streamedHere.add(mk);
    streamSample = { mk, len };
  }

  let settle = { el: null, len: -1, at: 0 };
  function isSettled(el) {
    const text = el.textContent || '';
    const len = text.length;
    const now = performance.now();
    if (settle.el !== el || settle.len !== len) { settle = { el, len, at: now }; return false; }
    if (now - settle.at < CONFIG.settleMs) return false;
    // Wait until the invoke/DSML call and its fence are closed. A call left open for incompleteMs
    // is released so scanForToolCalls can tell the model it was cut off, instead of waiting forever.
    var P = window.__DH_PARSE__;
    var open = (P && P.hasOpenCall) ? P.hasOpenCall(text) : (hasOpenClaudeInvoke(text) || hasOpenDsml(text));
    if (open || isIncompleteToolJson(text)) {
      if (now - settle.at < (CONFIG.incompleteMs || 6000)) return false;
    }
    if (/"tool"\s*:/.test(text) && /```tool_call/i.test(text)) {
      const tools = extractAllToolCalls(text);
      if (!tools.length) return false;
    }
    return true;
  }

  // Give native the user's latest prompt so tool results can suggest the skill that fits it.
  let lastPromptSent = '';
  function sendPromptContext(msgs, el) {
    const dh = window.DHarness;
    if (!dh || typeof dh.setPromptContext !== 'function') return;
    const arr = Array.prototype.slice.call(msgs);
    for (let i = arr.indexOf(el) - 1; i >= 0; i--) {
      const m = arr[i];
      if (m.querySelector('div.ds-markdown')) continue; // assistant reply
      const t = (m.textContent || '').trim();
      if (!t || t.startsWith('TOOL_RESULT:') || t.startsWith('# D-Harness agent')) continue;
      const clip = t.slice(0, 1500);
      if (clip !== lastPromptSent) { lastPromptSent = clip; dh.setPromptContext(clip); }
      return;
    }
  }

  function scanForToolCalls(msgs) {
    // Only inspect the last N messages for speed
    try {
      const n = CONFIG.scanLastMessages || 12;
      if (msgs && msgs.length > n) {
        msgs = Array.prototype.slice.call(msgs, -n);
      }
    } catch (_) {}
    if (busy) {
      // Auto-recover if busy stuck (prevents 8-9 tool stop)
      if (!scanForToolCalls._busySince) scanForToolCalls._busySince = Date.now();
      if (!runningTool && Date.now() - scanForToolCalls._busySince > 30000) {
        log('busy watchdog: clearing stuck busy after 30s');
        busy = false;
        scanForToolCalls._busySince = 0;
      } else {
        return;
      }
    } else {
      scanForToolCalls._busySince = 0;
    }
    if (!msgs.length) return;
    const el = msgs[msgs.length - 1];
    const info = msgInfo(el);
    if (!info || !isRealId(info.id)) return;

    const sid = info.sessionId || getConvId();
    if (!baseline.has(sid)) baseline.set(sid, maxRealId(msgs));
    const mk = sid + ':' + info.id;
    if (handled.has(mk)) return;

    if (isGenerating() || !isSettled(el)) return;

    // Prefer main RESPONSE content; thinking streams separately and can confuse early detect
    const main = el.querySelector('div.ds-markdown.ds-assistant-message-main-content')
      || el.querySelector('div.ds-markdown')
      || el;
    if (!main) return;
    // Write blocks ("@@ write <path>" fences) carry whole files: take them from the DOM and never parse their text as calls.
    const writes = (UI && UI.extractWrites) ? UI.extractWrites(el) : [];
    let text = writes.length ? UI.textWithoutWrites(el) : (main.textContent || '').trim();
    // Drop obvious thinking/reasoning lead-ins if model mixed them (API: THINK vs RESPONSE)
    text = text.replace(/^(Thinking|Reasoning|思考)[\s\S]*?(?=\{\s*"tool")/i, '');
    if (!text && !writes.length) return;
    let tools = text ? extractAllToolCalls(text) : [];
    if (!tools.length && !writes.length) {
      // A call that was opened and never closed (model cut off): say so instead of staying silent.
      const P = window.__DH_PARSE__;
      const inc = P && P.incompleteError ? P.incompleteError(text) : null;
      if (inc) {
        tools = [inc];
      } else {
        const norm = normalizeToolText(text);
        if (/"tool"\s*:/.test(norm)) {
          log('waiting for complete tool call', mk);
          return;
        }
        handled.add(mk);
        return;
      }
    }
    if (writes.length) tools = tools.concat(writes);
    try { sendPromptContext(msgs, el); } catch (_) {}

    // Dedupe: if every tool already done, restore chip only
    const allDone = tools.every(function (tool, idx) {
      const sig = mk + ':' + hashStr(tool.full || tool.raw || JSON.stringify(tool.obj || tool)) + ':' + idx;
      return CONFIG.dedupe && DONE[sig];
    });
    if (allDone) {
      handled.add(mk);
      const last = tools[tools.length - 1];
      const sig = mk + ':' + hashStr(last.full || JSON.stringify(last.obj)) + ':' + (tools.length - 1);
      const prev = DONE[sig];
      if (prev) {
        collapseToolMessage(el, prev.preview || (tools.length + ' tools used'), !prev.ok, false);
        if (prev.steps && prev.steps.length) {
          const tl = el.parentElement && el.parentElement.querySelector('[data-ds-shim-tagline="1"]');
          if (tl) {
            tl._dsSteps = prev.steps;
            try { renderChainSteps(tl); } catch (_) {}
          }
        }
      }
      return;
    }

    if (+info.id <= baseline.get(sid) && !streamedHere.has(mk)) { log('skipped (was already on screen at load):', mk); return; }

    handled.add(mk);
    const reason = stopped ? 'Agent paused' : (UI && (UI.hasTrailingProse(text) || (writes.length && UI.proseAfterWrites(el))) ? 'Quoted call' : '');
    if (reason && tools.some(t => !t.error)) {
      heldCalls = { el, mk, reason, tools };
      updateBar();
      return;
    }
    if (reason) return;
    runQueue(el, tools, mk);
  }

  function runQueue(el, tools, mk) {
    busy = true;
    (async () => {
      try {
        for (let i = 0; i < tools.length; i++) {
          if (stopped) break;
          const tool = tools[i];
          const sig = mk + ':' + hashStr(tool.full || tool.raw || JSON.stringify(tool.obj || tool)) + ':' + i;
          if (CONFIG.dedupe && DONE[sig] && DONE[sig].sent) {
            log('skip already sent', sig);
            continue;
          }
          if (tool.error) {
            log('tool validation error', tool.code, tool.message);
            const errPayload = {
              ok: false,
              error: {
                code: tool.code || 'TOOL_CALL_INVALID',
                message: tool.message || 'Invalid tool call',
                hint: tool.hint || 'Write the call as an invoke fence (see example).',
                example: tool.example || ('```invoke\n<function_calls>\n<invoke name="list_tools">\n</invoke>\n</function_calls>\n```'),
                details: {
                  source: tool.source || 'unknown',
                  tool: tool.tool || null,
                  receivedKeys: tool.receivedKeys || null,
                  raw: (tool.raw || '').toString().slice(0, 1200)
                }
              },
              tool: tool.tool || (tool.obj && tool.obj.tool) || null,
              protocol: 'invoke'
            };
            const preview = 'Invalid tool call: ' + (tool.code || 'error');
            collapseToolMessage(el, preview, true, false, preview, preview);
            const payload = 'TOOL_RESULT: ' + JSON.stringify(errPayload);
            const sent = await sendToolResultOnce(payload, sig);
            DONE[sig] = { ok: false, preview: preview, mk: mk, sent: !!sent, t: Date.now(), desc: preview };
            saveDone();
            continue;
          }
          if (CONFIG.dedupe && DONE[sig] && !DONE[sig].sent && DONE[sig].payload) {
            // The tool already ran but its result never reached the chat: resend it, never re-execute.
            log('resend stored result', sig);
            const resent = await sendToolResultOnce(DONE[sig].payload, sig);
            if (resent && DONE[sig]) { DONE[sig].sent = true; delete DONE[sig].payload; saveDone(); }
            continue;
          }
          log('tool queue', i + 1, '/', tools.length, tool.obj && tool.obj.tool);
          await processToolCall(el, tool, mk, sig);
        }
      } catch (e) {
        log('queue error:', e);
        setStatus('error');
      } finally {
        busy = false;
        updateBar();
      }
    })();
  }

  let lastTickAt = 0;
  let tickScheduled = false;


  function ensureTaskBar() {
    let bar = document.getElementById('dh-task-bar');
    if (bar) return bar;
    bar = document.createElement('div');
    bar.id = 'dh-task-bar';
    bar.style.cssText = 'position:fixed;left:8px;right:8px;bottom:72px;z-index:99998;max-height:96px;overflow:auto;font:11px/1.3 system-ui,sans-serif;color:#e5e7eb;background:rgba(15,23,42,.92);border:1px solid #334155;border-radius:10px;padding:6px 8px;display:none;backdrop-filter:blur(6px)';
    document.documentElement.appendChild(bar);
    return bar;
  }
  async function renderTaskBar() {
    try {
      if (!CONFIG.showTaskBar) {
        const existing = document.getElementById('dh-task-bar');
        if (existing) existing.style.display = 'none';
        return;
      }
      const bar = ensureTaskBar();
      const dh = window.DHarness || window.native_bridge;
      if (!dh || !dh.invokeJson) { bar.style.display = 'none'; return; }
      const raw = dh.invokeJson('task.list', '{}', 'ui-tasks');
      const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
      const tasks = (o && o.tasks) || (o && o.data && o.data.tasks) || [];
      if (!tasks.length) { bar.style.display = 'none'; return; }
      const html = tasks.slice(0, 8).map(function(t) {
        const st = (t.status || 'pending');
        const col = st === 'completed' ? '#22c55e' : st === 'in_progress' ? '#38bdf8' : '#94a3b8';
        return '<div style="margin:2px 0"><span style="color:' + col + '">●</span> ' +
          (t.content || t.id || '').toString().slice(0, 80) + ' <span style="opacity:.6">[' + st + ']</span></div>';
      }).join('');
      bar.innerHTML = '<div style="font-weight:600;margin-bottom:4px;color:#93c5fd">Tasks</div>' + html;
      bar.style.display = 'block';
    } catch (_) {}
  }
  setInterval(function() { renderTaskBar(); }, 8000);
  // Never cover the composer by default
  try {
    var _tb = document.getElementById('dh-task-bar');
    if (_tb && !CONFIG.showTaskBar) _tb.style.display = 'none';
  } catch (_) {}

  function runTick() {
    tickScheduled = false;
    lastTickAt = performance.now();
    try {
      const msgs = document.querySelectorAll('div.ds-message');
      hideUserToolResults(msgs);
      hideSystemPromptBubbles(); hideToolCallCodeBlocks();
      restoreCollapsed(msgs);
      pruneEmptyToolChips();
      reapplyHiding();
      if (isGenerating()) noteStreaming(msgs);
      updateBar();
      if (!isGenerating()) {
        scanForToolCalls(msgs);
        maybeAutoContinue().catch(function(e){ log("auto-continue", e); });
      }
    } catch (e) {
      log('tick error:', e);
      setStatus('error');
    }
  }

  function scheduleTick(urgent = false) {
    if (tickScheduled) return;
    tickScheduled = true;
    const now = performance.now();
    const wait = urgent ? 0 : Math.max(0, CONFIG.scanThrottleMs - (now - lastTickAt));
    if (wait === 0) {
      requestAnimationFrame(runTick);
    } else {
      setTimeout(() => requestAnimationFrame(runTick), wait);
    }
  }

  // Debounced observer - batch mutations to reduce layout thrashing
  let mutationBatch = [];
  let mutationRaf = null;
  const observer = new MutationObserver((mutations) => {
    mutationBatch.push(...mutations);
    if (mutationRaf) return;
    mutationRaf = requestAnimationFrame(() => {
      mutationRaf = null;
      // Filter out irrelevant mutations (style changes, our own DOM)
      const relevant = mutationBatch.filter(m => {
        if (!m.target) return false;
        if (m.target.closest && m.target.closest('#__ds_shim_panel, #__ds_shim_fab, #__ds_shim_toast')) return false;
        if (m.target.nodeType === 3) return false; // Text nodes
        return true;
      });
      mutationBatch = [];
      if (relevant.length > 0) scheduleTick(false);
    });
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: false, attributes: false });

  let __dhWasGenerating = false;
  const fallbackTimer = setInterval(() => {
    const gen = isGenerating();
    if (__dhWasGenerating && !gen) scheduleTick(true); // generation just finished → scan ASAP
    __dhWasGenerating = gen;
    scheduleTick(false);
  }, CONFIG.fallbackScanMs);

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      // Save state when going to background
      try {
        sessionStorage.setItem('__ds_shim_session', JSON.stringify({
          t: Date.now(),
          handled: Array.from(handled).slice(-50),
          baseline: Array.from(baseline.entries()),
        }));
      } catch (_) {}
    } else {
      // Restore and trigger immediate scan when returning
      scheduleTick(true);
    }
  });

  // Restore session state on load
  try {
    const saved = sessionStorage.getItem('__ds_shim_session');
    if (saved) {
      const data = JSON.parse(saved);
      if (data.handled) data.handled.forEach(h => handled.add(h));
      if (data.baseline) data.baseline.forEach(([k, v]) => baseline.set(k, v));
    }
  } catch (_) {}

  setTimeout(() => scheduleTick(true), 600);

  window.__DS_TOOL_SHIM__ = {
    version: VERSION,
    stop() {
      observer.disconnect();
      clearInterval(fallbackTimer);
      setStatus('off');
      style.remove();
      document.querySelectorAll('[data-ds-shim-tagline]').forEach(el => el.remove());
      document.querySelectorAll('[data-ds-shim-hidden]').forEach(el => el.removeAttribute('data-ds-shim-hidden'));
      document.querySelectorAll('[data-dh-call]').forEach(el => el.removeAttribute('data-dh-call'));
      document.querySelectorAll('[data-dh-think]').forEach(el => el.removeAttribute('data-dh-think'));
      document.querySelectorAll('[data-ds-shim-wrapper]').forEach(el => el.removeAttribute('data-ds-shim-wrapper'));
      fab.remove(); panel.remove(); toast.remove();
      if (iframe) iframe.remove();
      if (bar) bar.remove();
      document.removeEventListener('click', onTrustedSend, true);
      document.removeEventListener('keydown', onTrustedSend, true);
      delete window.__DS_TOOL_SHIM__;
      console.log('%c[shim] stopped', 'color:#0af');
    },
    tick: () => scheduleTick(true),
    send: sendMessage,
    run: runInSandbox,
    resetSandbox: () => resetSandbox('manual'),
    showPanel: () => togglePanel(true),
    hidePanel: () => togglePanel(false),
    resetFab: () => { lsSet(LS.fabPos, null); applyPos(null); },
    showFab: () => { lsSet(LS.fabHidden, false); fab.removeAttribute('data-hidden'); },
    stats() {
      const s = {
        version: VERSION,
        convId: getConvId(),
        done: Object.keys(DONE).length,
        unsent: Object.values(DONE).filter(v => v.sent === false).length,
        memoryKeys: Object.keys(lsGet(LS.memory, {})).length,
        fsFiles: Object.keys(lsGet(LS.fs, {})).length,
        generating: isGenerating(),
        baseline: Object.fromEntries(baseline),
        logs: LOGS.length,
      };
      console.log('[shim] stats:', s);
      return s;
    },
    logs: () => LOGS.slice(),
    enhanceUI: () => { try { enhanceAllMessages(); } catch(e) {} },
    maybeInjectSystemPrompt: (f) => { try { return maybeInjectSystemPrompt(!!f); } catch(e) { return false; } },
    artifacts: true,
    inspect() {
      const out = [];
      document.querySelectorAll('div.ds-message').forEach((el, i) => {
        const wrapper = el.parentElement;
        const info = msgInfo(el);
        out.push({
          i,
          id: info ? info.id : null,
          textPreview: firstText(el).slice(0, 40),
          wrapperChildren: wrapper ? wrapper.children.length : 0,
          hasTagline: wrapper?.firstElementChild?.getAttribute('data-ds-shim-tagline') === '1',
        });
      });
      console.table(out);
      return out;
    },
  };

  const SYS_MAP_KEY = '__dh_sys_embedded_v5';
  let sysEmbedDone = Object.create(null);

  function loadSysMap() {
    try { return JSON.parse(sessionStorage.getItem(SYS_MAP_KEY) || '{}'); } catch { return {}; }
  }
  function saveSysMap(m) {
    try { sessionStorage.setItem(SYS_MAP_KEY, JSON.stringify(m)); } catch {}
  }
  function getSystemPromptText() {
    let p = window.__DH_SYSTEM_PROMPT__ || '';
    if (!p) {
      try { p = localStorage.getItem('__DH_SYSTEM_PROMPT__') || ''; } catch {}
    }
    if (p) window.__DH_SYSTEM_PROMPT__ = p;
    return p;
  }
  function needsSystemEmbed() {
    const id = getConvId();
    // Only skip if THIS conversation already received system context
    if (sysEmbedDone[id]) return false;
    const map = loadSysMap();
    if (map[id]) return false;
    // Brand-new chat path segments like "chat" alone must not block embeds
    return true;
  }
  function markSystemEmbedded() {
    const id = getConvId();
    if (!id || id === 'unknown') {
      // Still mark a temp key until URL gets a real id
      sysEmbedDone[id || 'unknown'] = true;
    }
    const map = loadSysMap();
    sysEmbedDone[id] = true;
    map[id] = true;
    try { sessionStorage.setItem('__dh_sys_embed_ts', String(Date.now())); } catch {}
    saveSysMap(map);
    log('sys embed marked for conv', id);
  }
  function embedSystemIfNeeded(userText) {
    const text = String(userText || '');
    if (!text.trim()) return text;
    if (text.startsWith('TOOL_RESULT') || text.startsWith('[D-HARNESS SYSTEM')) return text;
    if (!needsSystemEmbed()) return text;
    const sys = getSystemPromptText();
    if (!sys || sys.length < 40) {
      log('sys embed skipped: no prompt');
      return text;
    }
    markSystemEmbedded();
    try { sessionStorage.setItem('__dh_last_user_text', text); } catch (_) {}
    log('sys embed once', getConvId());
    // Compact system block (shorter = less visible flash before hide)
    return (
      '[D-HARNESS SYSTEM — silent]\n' +
      sys +
      '\n[End system]\n\n---\n\n' +
      text
    );
  }

  const _sendMessageOriginal = sendMessage;
  let intercepting = false;
  sendMessage = async function(text) {
    const raw = String(text || '');
    if (raw.startsWith('TOOL_RESULT') || raw.startsWith('[D-HARNESS SYSTEM')) {
      return _sendMessageOriginal(raw);
    }
    if (intercepting) return _sendMessageOriginal(raw);
    return _sendMessageOriginal(embedSystemIfNeeded(raw));
  };
  try { if (window.__DS_TOOL_SHIM__) window.__DS_TOOL_SHIM__.send = sendMessage; } catch {}

  async function interceptFirstSend(ev) {
    if (intercepting) return;
    if (!needsSystemEmbed()) return;
    const input = getInput();
    if (!input) return;
    const userText = (input.value || '').trim();
    if (!userText) return;
    try { sessionStorage.setItem('__dh_last_user_text', userText); } catch (_) {}
    const sys = getSystemPromptText();
    if (!sys || sys.length < 40) return;

    if (ev) {
      try { ev.preventDefault(); ev.stopPropagation(); ev.stopImmediatePropagation(); } catch {}
    }
    intercepting = true;
    try {
      const outbound = embedSystemIfNeeded(userText);
      try {
        setNativeValue(input, '');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } catch {}
      const ok = await _sendMessageOriginal(outbound);
      if (!ok) {
        const id = getConvId();
        delete sysEmbedDone[id];
        const map = loadSysMap();
        delete map[id];
        saveSysMap(map);
        try {
          setNativeValue(input, userText);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        } catch {}
      }
    } finally {
      intercepting = false;
    }
  }
  document.addEventListener('click', (e) => {
    try {
      const btn = e.target?.closest?.(SEND_SELECTOR) || e.target?.closest?.('div[role="button"].ds-button--primary');
      if (!btn) return;
      if (needsSystemEmbed()) interceptFirstSend(e);
    } catch {}
  }, true);
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    const input = getInput();
    if (!input || e.target !== input) return;
    if (needsSystemEmbed()) interceptFirstSend(e);
  }, true);

  let __dhLastPath = location.pathname;
  let __dhLastConv = getConvId();
  setInterval(() => {
    const path = location.pathname;
    const conv = getConvId();
    if (path === __dhLastPath && conv === __dhLastConv) return;
    const prevConv = __dhLastConv;
    __dhLastPath = path;
    __dhLastConv = conv;
    // New conversation id → allow system embed again (do NOT carry mark)
    if (conv && conv !== prevConv && conv !== 'unknown') {
      log('new conv detected', prevConv, '→', conv, '(system embed allowed)');
      // Reset tool chain between chats
      toolChain = null;
      // A paused result or held call belongs to the chat it came from.
      if (isRealConv(prevConv)) { heldCalls = null; heldResult = null; stopped = false; toolsSinceUser = 0; updateBar(); }
    }
  }, 400);

  try {
    if (window.__DH_SYSTEM_PROMPT__) localStorage.setItem('__DH_SYSTEM_PROMPT__', window.__DH_SYSTEM_PROMPT__);
  } catch {}
  let promptPoll = 0;
  const promptTimer = setInterval(() => {
    promptPoll++;
    if (window.__DH_SYSTEM_PROMPT__ && window.__DH_SYSTEM_PROMPT__.length > 40) {
      try { localStorage.setItem('__DH_SYSTEM_PROMPT__', window.__DH_SYSTEM_PROMPT__); } catch {}
      clearInterval(promptTimer);
    } else if (promptPoll > 20) clearInterval(promptTimer);
  }, 500);

  async function maybeInjectSystemPrompt(force) {
    if (force) {
      const id = getConvId();
      delete sysEmbedDone[id];
      const map = loadSysMap();
      delete map[id];
      saveSysMap(map);
      showToast('System will attach on next send');
      return true;
    }
    return false;
  }

  function applyThemeTokens() {
    const root = document.documentElement;
    const claude = !!document.getElementById('claude-ds-theme-v3');
    const dark = root.classList.contains('dark') || document.body.classList.contains('dark') ||
      (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    root.style.setProperty('--dh-card-bg', dark ? (claude ? '#2a2825' : '#1e1f24') : (claude ? '#faf8f5' : '#ffffff'));
    root.style.setProperty('--dh-card-fg', dark ? '#e8eaed' : '#1a1a1a');
    root.style.setProperty('--dh-card-border', dark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.10)');
    root.style.setProperty('--dh-accent', claude ? '#da7756' : '#4d6bfe');
    root.style.setProperty('--dh-bar', claude ? '#da7756' : '#4d6bfe');
    root.style.setProperty('--dh-muted', dark ? '#9aa0a6' : '#5f6368');
    root.style.setProperty('--dh-code-bg', dark ? (claude ? '#1f1e1b' : '#2a2b30') : (claude ? '#f3f1ec' : '#f1f3f4'));
  }
  applyThemeTokens();
  setInterval(applyThemeTokens, 15000);

  function chartWrap(title, svg) {
    return `<div class="dh-ui-card dh-chart" data-dh-chart="1"><h4>${esc(title || 'Chart')}</h4>${svg}</div>`;
  }
  function svgBarChart(labels, values, opts) {
    opts = opts || {};
    const w = 360, h = opts.hbar ? Math.max(120, labels.length * 28 + 40) : 180, pad = 28;
    const nums = values.map(Number).map(n => (isNaN(n) ? 0 : n));
    const max = Math.max(...nums, 1);
    let body = '';
    if (opts.hbar) {
      const rowH = (h - pad * 2) / Math.max(nums.length, 1);
      nums.forEach((n, i) => {
        const bw = ((w - pad * 2 - 40) * n) / max;
        const y = pad + i * rowH + 4;
        body += `<text x="4" y="${y + 12}" text-anchor="start">${esc(String(labels[i] ?? i).slice(0, 10))}</text>`;
        body += `<rect class="bar" x="${pad + 36}" y="${y}" width="${Math.max(2, bw)}" height="${Math.max(8, rowH - 10)}" rx="4"/>`;
      });
    } else {
      const bw = (w - pad * 2) / Math.max(nums.length, 1);
      nums.forEach((n, i) => {
        const bh = ((h - pad * 2) * n) / max;
        const x = pad + i * bw + 4;
        const y = h - pad - bh;
        body += `<rect class="bar" x="${x}" y="${y}" width="${Math.max(4, bw - 8)}" height="${Math.max(0, bh)}" rx="4"/>`;
        body += `<text x="${x + bw / 2}" y="${h - 8}" text-anchor="middle">${esc(String(labels[i] ?? i).slice(0, 8))}</text>`;
      });
    }
    return chartWrap(opts.title || 'Bar', `<svg viewBox="0 0 ${w} ${h}" role="img">
      <line class="axis" x1="${pad}" y1="${h - pad}" x2="${w - 8}" y2="${h - pad}"/>
      <line class="axis" x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}"/>
      ${body}</svg>`);
  }
  function svgLineChart(labels, values, opts) {
    opts = opts || {};
    const w = 360, h = 180, pad = 28;
    const nums = values.map(Number).map(n => (isNaN(n) ? 0 : n));
    const max = Math.max(...nums, 1);
    const min = Math.min(...nums, 0);
    const span = Math.max(max - min, 1);
    const n = Math.max(nums.length, 1);
    const pts = nums.map((v, i) => {
      const x = pad + (i * (w - pad * 2)) / Math.max(n - 1, 1);
      const y = h - pad - ((v - min) / span) * (h - pad * 2);
      return [x, y];
    });
    const poly = pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ');
    let area = '';
    if (opts.area && pts.length) {
      const base = h - pad;
      area = `<polygon class="area" fill="var(--dh-bar)" fill-opacity="0.2" points="${pts[0][0]},${base} ${poly} ${pts[pts.length-1][0]},${base}"/>`;
    }
    const dots = pts.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="var(--dh-bar)"/>`).join('');
    const labs = labels.map((lb, i) => {
      const x = pad + (i * (w - pad * 2)) / Math.max(n - 1, 1);
      return `<text x="${x}" y="${h - 8}" text-anchor="middle">${esc(String(lb ?? i).slice(0, 8))}</text>`;
    }).join('');
    return chartWrap(opts.title || (opts.area ? 'Area' : 'Line'), `<svg viewBox="0 0 ${w} ${h}" role="img">
      <line class="axis" x1="${pad}" y1="${h - pad}" x2="${w - 8}" y2="${h - pad}"/>
      <line class="axis" x1="${pad}" y1="${pad}" x2="${pad}" y2="${h - pad}"/>
      ${area}<polyline fill="none" stroke="var(--dh-bar)" stroke-width="2.5" points="${poly}"/>${dots}${labs}</svg>`);
  }
  function svgPieChart(labels, values, opts) {
    opts = opts || {};
    const nums = values.map(Number).map(n => (isNaN(n) || n < 0 ? 0 : n));
    const sum = nums.reduce((a, b) => a + b, 0) || 1;
    const cx = 100, cy = 100, r = 78;
    let angle = -Math.PI / 2;
    const colors = ['#4f46e5','#06b6d4','#22c55e','#f59e0b','#ef4444','#a855f7','#14b8a6','#f97316'];
    let paths = '';
    nums.forEach((n, i) => {
      const a = (n / sum) * Math.PI * 2;
      const x1 = cx + r * Math.cos(angle), y1 = cy + r * Math.sin(angle);
      angle += a;
      const x2 = cx + r * Math.cos(angle), y2 = cy + r * Math.sin(angle);
      const large = a > Math.PI ? 1 : 0;
      paths += `<path d="M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${large} 1 ${x2},${y2} Z" fill="${colors[i % colors.length]}" opacity="0.9"/>`;
    });
    const legend = labels.map((lb, i) =>
      `<div style="display:flex;align-items:center;gap:6px;font-size:11px;margin:2px 0">
        <span style="width:10px;height:10px;border-radius:2px;background:${colors[i % colors.length]}"></span>
        ${esc(String(lb ?? i))} (${nums[i]})
      </div>`).join('');
    return chartWrap(opts.title || 'Pie',
      `<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">
        <svg viewBox="0 0 200 200" width="160" height="160" role="img">${paths}</svg>
        <div>${legend}</div>
      </div>`);
  }
  function parseChartBlock(body) {
    try {
      const j = JSON.parse(body);
      const type = (j.type || 'bar').toLowerCase();
      const title = j.title || j.name || '';
      let labels, values;
      if (j.labels && j.values) { labels = j.labels; values = j.values; }
      else if (Array.isArray(j.data)) {
        labels = j.data.map(d => d.label ?? d.x ?? d.name);
        values = j.data.map(d => d.value ?? d.y ?? d.v);
      } else return null;
      const opts = { title };
      if (type === 'line') return svgLineChart(labels, values, opts);
      if (type === 'area') return svgLineChart(labels, values, Object.assign({ area: true }, opts));
      if (type === 'pie' || type === 'donut') return svgPieChart(labels, values, opts);
      if (type === 'hbar' || type === 'horizontal') return svgBarChart(labels, values, Object.assign({ hbar: true }, opts));
      return svgBarChart(labels, values, opts);
    } catch {}
    const lines = body.split(/\n+/).map(function (l) { return l.trim(); }).filter(Boolean);
    let type = 'bar';
    let start = 0;
    if (lines[0] && /^type\s*[:=]/i.test(lines[0])) {
      type = (lines[0].split(/[:=]/)[1] || 'bar').trim().toLowerCase();
      start = 1;
    }
    const labels = [], values = [];
    for (let i = start; i < lines.length; i++) {
      const m = lines[i].match(/^([^,]+),\s*(-?[0-9.]+)\s*$/);
      if (m) { labels.push(m[1].trim()); values.push(Number(m[2])); }
    }
    if (!values.length) return null;
    const opts = {};
    if (type.indexOf('line') >= 0) return svgLineChart(labels, values, opts);
    if (type === 'area') return svgLineChart(labels, values, Object.assign({ area: true }, opts));
    if (type.indexOf('pie') >= 0) return svgPieChart(labels, values, opts);
    if (type.indexOf('hbar') >= 0) return svgBarChart(labels, values, Object.assign({ hbar: true }, opts));
    return svgBarChart(labels, values, opts);
  }
  function isChartComplete(text) {
    const s = text.trim();
    if (!s) return false;
    if (s.startsWith('{')) {
      try { JSON.parse(s); return true; } catch { return false; }
    }
    return s.split('\n').filter(l => /,\s*[0-9.]+/.test(l)).length >= 1;
  }

  function isHtmlComplete(html) {
    const s = (html || '').trim();
    if (s.length < 20) return false;
    if (/^<!DOCTYPE/i.test(s) || /<html[\s>]/i.test(s)) {
      return /<\/html>/i.test(s);
    }
    const opens = (s.match(/<[a-zA-Z][^>]*>/g) || []).length;
    const closes = (s.match(/<\/[a-zA-Z]+>/g) || []).length;
    return opens >= 1 && closes >= 1 && s.length > 40;
  }

  function wrapArtifactHtml(html) {
    let body = (html || '').trim();
    body = body.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const dark = document.documentElement.classList.contains('dark') || document.body.classList.contains('dark');
    const pageBg = dark ? '#1e1f24' : '#ffffff';
    const pageFg = dark ? '#e8eaed' : '#1a1a1a';
    const bridge = `<script>window.dh={toast:function(t){parent.postMessage({type:'dh-artifact',action:'toast',text:String(t)},'*');}};</script>`;
    if (/^<!DOCTYPE/i.test(body) || /<html[\s>]/i.test(body)) {
      if (/<\/body>/i.test(body)) return body.replace(/<\/body>/i, bridge + '</body>');
      return body + bridge;
    }
    return `<!DOCTYPE html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<style>html,body{margin:0;padding:12px;font-family:system-ui,-apple-system,sans-serif;background:${pageBg};color:${pageFg};}a{color:#4d6bfe;}</style>
</head><body>${body}${bridge}</body></html>`;
  }

  function loadIframe(ifr, html) {
    const srcdoc = wrapArtifactHtml(html);
    try {
      if (ifr._dhUrl) {
        try { URL.revokeObjectURL(ifr._dhUrl); } catch {}
      }
      const blob = new Blob([srcdoc], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      ifr._dhUrl = url;
      ifr.removeAttribute('srcdoc');
      ifr.src = url;
    } catch {
      try {
        ifr.srcdoc = srcdoc;
      } catch (e) {
        console.warn('artifact load', e);
      }
    }
  }

  function openArtifactFullscreen(html, title) {
    const overlay = document.createElement('div');
    overlay.className = 'dh-artifact-fs';
    overlay.innerHTML = `<div class="dh-artifact-bar"><b>${esc(title || 'Artifact')}</b>
      <button type="button" data-close>Close</button></div>
      <div class="dh-artifact-frame-wrap"></div>`;
    const wrap = overlay.querySelector('.dh-artifact-frame-wrap');
    const ifr = document.createElement('iframe');
    ifr.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
    ifr.setAttribute('referrerpolicy', 'no-referrer');
    loadIframe(ifr, html);
    wrap.appendChild(ifr);
    overlay.querySelector('[data-close]').onclick = () => {
      try { if (ifr._dhUrl) URL.revokeObjectURL(ifr._dhUrl); } catch {}
      overlay.remove();
    };
    document.body.appendChild(overlay);
  }

  function showLoadingCard(pre, kind) {
    if (pre.getAttribute('data-dh-loading') === '1') return;
    pre.setAttribute('data-dh-loading', '1');
    let card = pre.previousElementSibling;
    if (card && card.getAttribute('data-dh-ph') === '1') return;
    card = document.createElement('div');
    card.className = kind === 'chart' ? 'dh-chart-loading' : 'dh-artifact';
    card.setAttribute('data-dh-ph', '1');
    if (kind === 'chart') {
      card.textContent = 'Building chart…';
    } else {
      card.innerHTML = `<div class="dh-artifact-bar"><b>${kind === 'simulation' ? 'Simulation' : 'Artifact'}</b></div>
        <div class="dh-artifact-loading"><div class="spin"></div><div>Creating…</div></div>`;
    }
    pre.style.display = 'none';
    pre.parentNode?.insertBefore(card, pre);
  }

  function removeLoadingCard(pre) {
    const card = pre.previousElementSibling;
    if (card && card.getAttribute('data-dh-ph') === '1') card.remove();
    pre.style.display = '';
    pre.removeAttribute('data-dh-loading');
  }

  function renderArtifactCard(pre, html, kind) {
    removeLoadingCard(pre);
    if (pre.getAttribute('data-dh-done') === 'artifact') return;
    const title = kind === 'simulation' ? 'Simulation' : (kind === 'interactive' ? 'Interactive' : 'HTML artifact');
    const card = document.createElement('div');
    card.className = 'dh-artifact' + (kind === 'simulation' || kind === 'interactive' ? ' dh-artifact-tall' : '');
    card.innerHTML = `<div class="dh-artifact-bar"><span><b>${title}</b></span>
      <span class="acts">
        <button type="button" data-act="reload">Reload</button>
        <button type="button" data-act="fs">Fullscreen</button>
      </span></div>
      <div class="dh-artifact-frame-wrap"></div>`;
    const wrap = card.querySelector('.dh-artifact-frame-wrap');
    const ifr = document.createElement('iframe');
    ifr.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups');
    ifr.setAttribute('referrerpolicy', 'no-referrer');
    const loading = document.createElement('div');
    loading.className = 'dh-artifact-loading';
    loading.innerHTML = '<div class="spin"></div><div>Loading…</div>';
    wrap.appendChild(loading);
    wrap.appendChild(ifr);
    ifr.style.opacity = '0';
    ifr.onload = () => {
      try { loading.remove(); } catch {}
      ifr.style.opacity = '1';
    };
    setTimeout(() => {
      try { loading.remove(); } catch {}
      ifr.style.opacity = '1';
    }, 1200);
    loadIframe(ifr, html);
    card.querySelector('[data-act="reload"]').onclick = () => {
      ifr.style.opacity = '0';
      loadIframe(ifr, html);
      setTimeout(() => { ifr.style.opacity = '1'; }, 400);
    };
    card.querySelector('[data-act="fs"]').onclick = () => openArtifactFullscreen(html, title);
    pre.setAttribute('data-dh-done', 'artifact');
    pre.replaceWith(card);
  }

  function enhanceCodeBlocks(root) {
    if (!CONFIG.uiEnhance || !root) return;
    const pres = Array.from(root.querySelectorAll('pre'));
    for (const pre of pres) {
      if (pre.getAttribute('data-dh-done')) continue;
      if (pre.closest('.dh-artifact') || pre.closest('.dh-chart') || pre.closest('#__ds_shim_panel')) continue;
      const codeEl = pre.querySelector('code') || pre;
      const text = (codeEl.textContent || '').trim();
      if (!text) continue;
      const lang = ((codeEl.className || '') + ' ' + (pre.className || '') + ' ' + (codeEl.getAttribute('data-language') || '')).toLowerCase();

      // Never treat tool_call fences as charts/artifacts/code polish
      if (/tool_call|language-tool_call/.test(lang) || /^\s*\{\s*"tool"\s*:/.test(text)) {
        pre.setAttribute('data-dh-done', 'tool');
        continue;
      }

      const isArtifactLang = /html-artifact|language-html|language-artifact|\bartifact\b|simulation|interactive|language-xml/.test(lang) ||
        (/^\s*<(!doctype|html[\s>]|div[\s>]|section[\s>]|canvas[\s>]|svg[\s>]|body[\s>])/i.test(text) && text.length > 40) ||
        (/<!doctype html/i.test(text) || /<html[\s>]/i.test(text));
      if (isArtifactLang) {
        const kind = /simulation/.test(lang) ? 'simulation' : (/interactive/.test(lang) ? 'interactive' : 'html');
        if (!isHtmlComplete(text)) {
          showLoadingCard(pre, kind);
          continue;
        }
        // Render complete HTML even while model is still generating later text
        try { renderArtifactCard(pre, text, kind); } catch (e) { console.warn('artifact', e); }
        continue;
      }

      const isChartLang = /chart|dh-chart|language-chart|language-json|bar-chart|line-chart|pie-chart|csv/.test(lang) ||
        (text.startsWith('{') && (/"values"\s*:/.test(text) || /"type"\s*:\s*"(bar|line|pie|area|hbar)"/.test(text))) ||
        (/^[^,\n]+,\s*-?[0-9.]+/m.test(text) && text.split('\n').filter(function (l) { return /,\s*-?[0-9.]+/.test(l); }).length >= 2 && !text.includes('function') && !text.includes('tool'));
      if (isChartLang) {
        if (!isChartComplete(text)) {
          showLoadingCard(pre, 'chart');
          continue;
        }
        const html = parseChartBlock(text);
        if (html) {
          removeLoadingCard(pre);
          const div = document.createElement('div');
          div.innerHTML = html;
          const node = div.firstChild;
          if (node) {
            pre.setAttribute('data-dh-done', 'chart');
            pre.replaceWith(node);
          }
        }
        continue;
      }

      // Markdown-ish tables inside pre (pipe tables)
      if (text.indexOf('|') !== -1 && /^\s*\|.+\|/m.test(text) && text.split('\n').length >= 2) {
        try {
          const rows = text.trim().split(/\n/).map(function (l) { return l.trim(); }).filter(Boolean);
          if (rows.length >= 2 && rows[0].indexOf('|') !== -1) {
            const parseRow = function (line) {
              return line.replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); });
            };
            let i0 = 0;
            const head = parseRow(rows[0]);
            if (rows[1] && /^[\s|:-]+$/.test(rows[1])) i0 = 2; else i0 = 1;
            let h = '<div class="dh-table-wrap"><table><thead><tr>' + head.map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>';
            for (let r = i0; r < rows.length; r++) {
              if (/^[\s|:-]+$/.test(rows[r])) continue;
              const cells = parseRow(rows[r]);
              h += '<tr>' + cells.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>';
            }
            h += '</tbody></table></div>';
            const div = document.createElement('div');
            div.innerHTML = h;
            pre.setAttribute('data-dh-done', 'table');
            pre.replaceWith(div.firstChild);
            continue;
          }
        } catch (_) {}
      }

      pre.setAttribute('data-dh-done', 'code');
    }
  }

  let enhanceQueued = false;
  function enhanceAllMessages() {
    if (!CONFIG.uiEnhance || enhanceQueued) return;
    enhanceQueued = true;
    requestAnimationFrame(() => {
      enhanceQueued = false;
      applyThemeTokens();
      try {
        document.querySelectorAll('div.ds-message').forEach(el => {
          try { enhanceCodeBlocks(el); } catch {}
        });
      } catch {}
    });
  }

  window.addEventListener('message', (ev) => {
    const d = ev && ev.data;
    if (!d || d.type !== 'dh-artifact') return;
    if (d.action === 'toast') showToast(String(d.text || ''), 2000);
  });

  let enhanceTimer = setInterval(enhanceAllMessages, 2800);
  setInterval(() => {
    clearInterval(enhanceTimer);
    enhanceTimer = setInterval(enhanceAllMessages, isGenerating() ? 1200 : 4000);
  }, 2000);
  let __dhEnhancePend = false;
  const uiObs = new MutationObserver(function () {
    if (__dhEnhancePend) return;
    __dhEnhancePend = true;
    requestAnimationFrame(function () {
      __dhEnhancePend = false;
      try { enhanceAllMessages(); } catch (_) {}
      try { hideToolCallCodeBlocks(); } catch (_) {}
    });
  });
  try { uiObs.observe(document.body, { childList: true, subtree: true }); } catch {}
  enhanceAllMessages();

  panel.querySelector('[data-opt="uiEnhance"]')?.addEventListener('change', (e) => {
    CONFIG.uiEnhance = e.target.checked;
    try { localStorage.setItem('__dh_ui_enhance', CONFIG.uiEnhance ? '1' : '0'); } catch {}
  });
  try {
    CONFIG.uiEnhance = localStorage.getItem('__dh_ui_enhance') !== '0';
    const cb = panel.querySelector('[data-opt="uiEnhance"]');
    if (cb) cb.checked = !!CONFIG.uiEnhance;
  } catch { CONFIG.uiEnhance = true; }

  refreshCounts();
  console.log(`%c[shim] DeepSeek Tool Shim v${VERSION} loaded`, 'color:#0af;font-weight:bold');
  console.log('API: __DS_TOOL_SHIM__.stats() | .inspect() | .showPanel()');
})();

  window.__DH_APPLY_SETTINGS__ = function(cfg) {
    try {
      if (!cfg || typeof cfg !== 'object') return;
      if ('dsmlEnabled' in cfg) CONFIG.dsmlEnabled = false;
      if ('dsmlPreferred' in cfg) CONFIG.dsmlPreferred = false;
      if ('showTaskBar' in cfg) CONFIG.showTaskBar = !!cfg.showTaskBar;
      if ('dedupe' in cfg) CONFIG.dedupe = !!cfg.dedupe;
      persistConfig();
      renderTaskBar();
    } catch (e) { log('apply settings', e); }
  };
