## 1.43.0

Only the tool call is hidden now; the model's own words stay visible.

### Added
- **Write blocks**: to save a file the model sends a fence whose first line is `@@ write <path>` (or `@@ append <path>`) and then the raw file. No tool XML, no JSON escaping, so big files are easy and cheap to write. The harness runs `workspace.write` / `workspace.append` with the exact text
- While a file streams in, the block collapses to one live line (`Writing src/app.py · 141 lines`); afterwards only the tool chip shows. File contents are never scanned for tool calls, so a file that contains example calls cannot run them

### Changed
- Agent instructions: when calling a tool, send only the call; no intro or explanation
- Words the model still writes next to a call are shown as a small muted thinking note instead of normal text
- A reply that says something and then makes a call keeps its text on screen. Only the call block (or the call lines inside a paragraph) is hidden, and the tool chip sits below the text
- A fenced call block that is still streaming is hidden as soon as it is the last thing in the reply, and shown again if the model keeps writing after it
- Calls the page cannot isolate safely (for example a bare JSON call inside a paragraph) are still hidden together with the whole reply, as before

### Notes
- Based on a recording of the real chat.deepseek.com page: a fenced call is a `div.md-code-block` with a Copy/Download banner (its label is whatever the model wrote: xml, text or tool_call), and an unfenced call is one paragraph of spans and line breaks

## 1.42.0

Agent controls, a responsive chat while tools run, new tool chips, and bug fixes.

### Added
- Status bar with the running step, elapsed time and **Stop**; a stopped result can be sent later or dismissed. Sending your own message also pauses the agent
- Tool chips: tap a step to see its input and output, with copy
- `invokeAsync` bridge method: tools run off the page's JavaScript thread
- Agent instructions: say the next step, look before changing, verify, ask before destructive actions

### Fixed
- A tool call quoted in the middle of a reply ran automatically (including deletes); it now waits for **Run**
- The first tool call of a new chat could be ignored
- Separate requests were merged into one chip, hiding the later reply
- Every tool result was sent to the model twice
- Error codes, hints and `didYouMean` were dropped before reaching the model
- Text parameters such as `content` or `cmd` were converted to numbers, booleans or re-formatted JSON
- Chips were hard to read in the light theme


Skill suggestions, tolerant DSML/invoke parsing, better errors, bug fixes.

### Added
- Skill auto-suggest: each skill has `triggers`; the user's prompt is matched against them and the best skill is suggested in the next tool result (once per skill). The first tool used in a domain also suggests its skill. New `skill.suggest` tool
- `tool_parse.js`: one tested parser for invoke XML, DSML (canonical and mangled markers, `string="true"`), fences and JSON. DSML and JSON calls run and the result carries a "use invoke next time" hint with the call rewritten
- Errors with suggestions: `error.didYouMean` for unknown tools and skills, specific JSON errors (trailing comma), `INCOMPLETE_CALL` for cut-off calls, `INVOKE_NO_NAME`, `EMPTY_CALL_BLOCK`
- `tool.search` ranks results and needs all words to match
- JS parser tests (`node --test app/src/test/js`) and `HintsTest`

### Fixed
- A tool result that was only delayed by the send lock or cooldown unlocked the message and re-ran the (possibly mutating) tool; it now waits, and a stored result is resent, never re-executed
- Zip entries could write outside the destination (`archive.zip_extract`)
- Strict/deny policy matched the raw tool name, so `Shell`, `bash`, `agent.shell` skipped it; `policy.*`, `archive.zip_extract`, `history.revert`, `session.load` were not treated as mutating
- `exec` cwd check accepted sibling directories (`workspace-evil`)
- `keys.get` returned secrets of 8 characters or fewer unmasked
- `net.ping` / `net.port` ignored `timeout_ms`; `audio.volume` with no level set the volume to 5; `code.slice` without `end` failed
- Busy watchdog threw a ReferenceError (undeclared variables); `persistDone` did not exist so sent state was not saved; the "all done" dedupe key never matched; stored payloads could exceed the localStorage quota
- Invalid-argument errors were built from unescaped text

## 1.40.0

Hardening release.

### Fixed
- Background agent service was never declared in the manifest, so it could not start; it is now registered (specialUse foreground type, `START_NOT_STICKY`) and stops itself when idle
- Encrypted key store could crash every launch after a restore: backup exclusions added and the store resets itself if unreadable
- Key migration wrote with `apply()` and wiped the plaintext copy immediately; it now commits first
- Renderer crashes no longer kill the app (`onRenderProcessGone`)
- Update check ran only once ever (flag persisted forever); it now runs once per launch, on one shared executor, and never shows a dialog on a finished activity
- Workspace browser read whole files on the UI thread; reads are now capped
- `exec` never closed stdin (a bare `cat` hung until the timeout) and read all output before truncating
- Path cleaning deleted `..` from names (`a/../b` became `a/b`); it now rejects traversal, and the inside-root check requires a separator
- `github.request` sent the token to any URL; it now only calls `https://api.github.com`
- Strict policy mode matched tool names by substring (blocked `time.format`, missed `fs.append`, `github.*`, `keys.set`) and failed open; it now uses an explicit mutating-tool list and fails closed

### Performance
- No WebView cache wipe on every page load
- Injection payload (3 assets, base64) built once off the main thread; repeat injections skip work when the shim is already live and are debounced
- Camera, microphone and location only for deepseek.com origins
- Location permission asked once, not on every launch
- HTTP and exec output read with caps instead of fully buffered

### Skills and docs
- All 13 skills rewritten with executable `invoke` fences (they used `xml` fences the shim never runs), real tool names and limits; `SkillsTest` guards them
- README, TOOLS, ARCHITECTURE, CONTRIBUTING, ROADMAP, SECURITY rewritten; LICENSE added

### Build
- `gradlew` could not start the Gradle wrapper; replaced
- CI: JS syntax check, unit tests and the R8 release build on every pull request; release job signs with the release key, verifies it, and refuses a debug-signed APK
- Dependabot, issue and PR templates

## 1.39.0

- Tool calls run only from closed code fences: `invoke` (preferred), `dsml`, `tool_call`
- Faster detection path; whole code box hidden behind a compact tool UI
- Selectors aligned with mobile DeepSeek
- Restored full M3 color tokens

## 1.38.0

- Catalog cache, bridge helpers, quieter shim timers/chips
- Native Anthropic Sans typeface in settings
- Neutral color tokens; unit tests for paths/cache

## 1.37.0

- Fern-style README, RELEASE_NOTES.md, tighter TOOLS.md
- All skills include concrete invoke examples
- Stronger invoke-only agent instructions (“use only this format from now on”)
- Tool chip UI slightly more compact

## 1.36.0

- Agent instructions: invoke-only (`function_calls` / `invoke` / `parameter`), Claude Code–aligned examples
- Removed DSML wording from settings, skills, and user-facing docs (do not name alternate formats to the model)
- Harness still accepts the same invoke tags with optional antml: prefix

## 1.35.0

- Settings: Light / Dark / System theme (Material toggle, persists, applies app-wide)
- Skills: time, safety; clearer shell/workspace skill docs; closed set updated
- Settings tools map cleaned up

## 1.34.0

- Tool format is mandatory function_calls + invoke (DSML strongly discouraged in instructions)
- Closed skill name set documented; skill.read returns available list + hint on unknown
- Tool chips: compact width, lighter Claude-like look; Running vs Done labels fixed
- Step titles switch to past tense when finished (Reading → Read)

## 1.33.0

- Human-readable tool chips (e.g. "Reading shell skill" instead of protocol jargon)
- Polished tool tagline UI (card, pill chips, running/error states)
- More skills: skill, exec, memory, tasks, research
- System prompt wording focused on behavior, not brand names of formats

## 1.32.0

- **DSML tool calling restored & hardened**: V3.2/V4/V4.1 markers, spaced tags, mangled `||DSML||`, `string="true|false"`
- **Claude invoke parser** kept as preferred parallel path
- **Skills**: `assets/skills/*.md` + `skill.list` / `skill.read` (load domain skill before GitHub/workspace/http/device)
- Stronger, shorter system prompt (hard rules + progressive disclosure)
- Docs: TOOLS.md protocol + skills table

## 1.31.0

- **Claude / Claude Code tool protocol**: prefer `<function_calls>` + `<invoke name>` + `<parameter>` (DeepSeek aligns better with this pattern)
- Shell-first agent instructions rewritten around Bash/shell pipelines
- Shim: detect Claude XML (and `antml:`) before tool_call fences; map Bash/Read/Write aliases
- Compat: ```tool_call JSON ~~~``` still works
- Incomplete-stream wait for open `<function_calls>` / `<invoke>`

## 1.30.0

- curl/wget native fallback; exec exit kind; github.pr_ready/diff; workspace.check_encoding
- spill path tmp/{tool}-{ts}.json; shell primary; shim 1.30.0 no 8-stop

## 1.29.0

### Primary shell
- **shell** is the multi-tool pipeline: `args.script=[{tool,args,as?},…]` in one call
- Steps share `$VAR` / `${VAR}` / `$LAST`; full per-step log in result
- Line form: `workspace.write path=a.txt content=hi -> OUT`
- Falls back to sh -c / argv for plain commands

### Binaries
- Broader allowlist: curl, wget, dig, openssl, xxd, python3, …

### Shim / instructions
- Shim 1.29.0: less UI thrash; auto-continue remains off by default
- System instructions rewritten shell-first

## 1.28.0

### Critical
- **github.push_file** rewritten to **Git Data API** (blob→tree→commit→ref) — nested paths like `public/app.js` and large files work; no more Contents-API spill/sha trap
- **github.push_files_batch** + **verify_roundtrip**
- Typed errors `{code,message,status,hint}` instead of bare `tool failed` on push path

### Shim stability (1.28.0)
- **Auto-continue OFF by default**; when on, only fires on pure "continue/next" stuck text — **removed** the "after 6–8 tools send continue" behavior
- Slower UI enhance/scan timers to stop chip flicker and rebuild loops
- Structured tool errors passed through to TOOL_RESULT

## 1.27.0

- Fix install failure vs beta installs: **versionCode 81** (was 77 < 1.26.3-beta’s 80)
- CI: zipalign + **re-sign v1/v2/v3** with release keystore, `apksigner verify` before release
- Same release certificate as 1.24.0 / 1.26.3-beta (`CN=D-Harness, O=endroid`)

## 1.25.1

- Fix **unsigned APK** install error ("Package appears to be invalid")
- Stop packaging from stripping `META-INF` signature files
- Enable v1/v2/v3 signing; CI verifies signature before release

## 1.25.0

### Critical agent transport fixes
- **github.push_file / push_file_from_path / pull / branch_create / fork / compare / repo** bound in `dispatchGithub` (no more `unknown github tool`)
- **http.fetch_to_file** — stream URL → workspace file; returns status/bytes/sha256/path only
- **Result spillover**: large `github.request` bodies and any tool result >~90KB write to `workspace/tmp/` and return a handle (`spill_path`) instead of `output_too_large` when possible
- **workspace.read_b64_range** + **workspace.hash**; full `workspace.read_b64` refuses files >36KB (forces range API)
- Typed GitHub HTTP errors include status/code; failures no longer only say bare `tool failed` when status is known
- Shim 1.19.0: clearer large-result hints

## 1.24.0

* Restore/strengthen in-chat **artifacts** and **charts** (html/artifact/simulation, chart JSON + CSV, tables)
* Enhance pipeline: render complete artifacts while streaming continues; skip tool_call fences
* Chart types: bar, hbar, line, area, pie; type: header CSV
* Tool-call compatibility: extra closers (```~~~, END_TOOL_CALL); list/describe aliases
* Instructions: discover-first (list_tools, describe, tools.examples/help); artifact/chart authoring guide

## 1.23.0

* Professional DeepSeek-oriented system instructions (identity, hard protocol, tool policy, workflow, errors, examples)
* Stronger tool_call validation errors with recovery examples and protocol version
* New tools: tools.help/examples/count, harness.info, session.info, env/uname/printf/rev/file/strings/hexdump/nl,
  md5sum/sha256sum, json.pretty/min, text.count, url.encode/decode, path.join/split, dns.lookup,
  sys.meminfo/cpuinfo, logcat.clear, note.set/get/list, workspace.mv/cp, test.file
* Catalog and dispatcher verified (0 unbound)

## 1.22.0

* Tool fence closer is now `~~~``` (three tildes + three backticks) or `end_tool_call`
* Opening remains ```tool_call — payload may contain normal ``` without early close
* Shim settle/incomplete detection, legacy strip, error hints, and agent instructions updated

## 1.21.1
* Fix CI: replace Python chr(10) with Kotlin \\u000A newline in joinToString

## 1.21.0

* **Breaking tool protocol:** tool calls must be inside a markdown `tool_call` code fence
* Shim validates fence JSON; invalid calls return detailed TOOL_RESULT errors (not silent / not raw JSON in chat)
* Bare `{"tool":...}` is detected, hidden, and rejected with MISSING_TOOL_CALL_FENCE
* UI: hide `tool_call` code blocks + placeholder chip; stronger hide of auto-injected system instructions (user text only)
* Agent instructions / catalog notes updated for tool_call format
* Compile: service.list joinToString / ls when-branch fixes (1.20.1 CI red)

## 1.20.1

* Fix CI: corrupted when-branches (unzip list, tools.suggest, am return@run), term example string
* More terminal tools: shell.cd/test/cat_head, true/false/seq/yes/cmp/tee/xargs/timeout, kill/pidof, getprop, ifconfig/ip/netstat, service.list, input.text/key
* Allowlist: seq, yes, kill, pidof, service, input, network utils, timeout

## 1.20.0

* **Terminal toolkit:** `term`/`terminal`/`run` (argv or cmd), `shell.pipe`, `shell.script`
* **Unix tools as first-class:** ls, cat, head, tail, wc, grep, find, mkdir, rm, cp, mv, touch, stat, du, pwd, echo, date, whoami, id, which, sha256sum, md5sum, base64, diff, sort, uniq, cut, tr, sed, chmod, ln, realpath, readlink, dirname, basename, tar, gzip, unzip, ping, curl, wget
* **Device CLI:** logcat, dumpsys, am, settings.get/put, wm.size/density, free, uptime, nproc, printenv, pm.install
* **Discovery:** tools.suggest, tools.groups, exec.allowlist
* Expanded exec allowlist (sed/awk/tar/curl/pm/am/logcat/…)
* Agent instructions rewritten for terminal-first JSON tool calling

## 1.19.0

* **Shell-first harness:** `shell` / `sh` / `cmd`, `shell.which|env|pwd|lines|ok`
* **System tools:** `sys.prop`, `sys.props`, `sys.uname`, `sys.df`, `sys.ps`
* **Packages:** `pkg.list`, `pkg.path`
* Expanded exec allowlist: getprop, uname, df, ps, pm, id, printenv, sysctl
* Stronger JSON-only agent instructions (format table, shell workflow, failure policy)
* Compile: remaining unescaped string literals in dispatcher hints fixed

## 1.18.3

* Bind remaining catalog tools into `dispatchByName` (research.*, sensors.*, device.*, fs.*, archive.*, process.*, file.*, paste_box, math.eval, tool.search, …)
* Helpers: toolSearchCatalog, textHashFnv, jsonGetPath, urlParseSimple
* Full catalog ↔ dispatcher coverage audit (no more “ready but unknown tool” for listed tools)

## 1.18.2

* **Fix catalog/dispatcher split-brain:** `http_request`, `fetch_url`, and all `github.*` tools run on the `invokeJson` path (sync HTTP / GitHub)
* `selftest` probes the live dispatcher (not only JavascriptInterface method names)
* Aliases: `list`, `list tools`, `tools` → `list_tools`
* Catalog `via` is `dispatch` for every advertised tool; `run_js` marked deprecated with clear hint

## 1.18.1

- Live DeepSeek chat API research: SSE streams RESPONSE char-by-char; wait for complete JSON
- isSettled rejects incomplete `"tool"` JSON still streaming
- Skip scan/auto-continue while model is generating
- Prefer RESPONSE markdown; strip leading thinking before extract
- Instructions: finish whole JSON object (stream-safe)

## 1.18.0

- **DSML removed** — JSON-only tool protocol; model instructions enforce one schema
- Stricter extract (no DSML invoke/function_calls path)
- Result send lock + cooldown to stop stale TOOL_RESULT resend freezes
- list_tools / describe examples + failure modes; protocol note JSON only
- Scan throttle / settle tuned for chip stability

## 1.17.0

- DSML detection enabled by default; multi-invoke DSML + multi JSON tool arrays
- Tool chain runs sequential queue (no 8-call stop); maxAutoContinue 500
- Chip step count persisted across reload
- New tools: tool.search, text.*, json.*, url.parse, encode/decode.uri, random.int, string.*, sleep, time.now, workspace.count, math.eval
- Improved describe / list / search discovery

## 1.16.1

- **Task bar off by default** — no longer covers the message input; enable in Settings → "Show task bar overlay"
- **DSML tool calling** Settings toggle — when on, system prompt uses DSML examples (not JSON)
- **task.delete** — remove a task by id (not only mark completed)
- Shim applies settings from Android prefs on inject

## 1.16.0

### Reliability & agent UX
- Scan only last N messages (faster loop)
- TOOL_RESULT compaction for long payloads
- Slash commands: /ls /read /grep /tasks /memory /project /selftest …
- Floating task bar from task.list
- Trajectory log (last 100 dispatches)
- Policy modes: open | allow_reads | ask_mutations | strict
- selftest.deep end-to-end probes
- Metrics: stale rejects, agent.metrics

### Tools
- tools.groups, workspace.count/which, hash.file, text.word_count
- keys.set/list, notify.simple, util.sleep, policy.mode, trajectory.log

### Docs
- TOOLS.md, ARCHITECTURE.md, CONTRIBUTING.md

## 1.15.0

### Tool calling & shim
- **DSML V4 / V4.1 / mangled** robust parser (optional via FAB toggle `dsmlEnabled`)
- Faster settle (180ms) and scan throttle (70ms)
- Configurable send attempts + auto-continue (FAB toggle)
- Config persistence (`__ds_shim__cfg_v2`)

### Workspace & agent
- Unified workspace root for head/tail/glob/replace/code paths (from 1.14)
- `workspace.apply_patch_multi` — multi-file atomic patch with rollback
- `workspace.diff` — before/after line summary
- `tools.for_task` — semantic tool suggestions
- `project.context` — load PROJECT.md / AGENTS.md / CLAUDE.md / MEMORY.md
- `memory.append` — durable agent notes
- `index.fresh` — rebuild stale index
- `session.fork` — copy session state under a new name

### Docs
- README rewritten for 1.15 (formats, architecture, design rules)

## 1.14.1

- Compile fixes; archive.zip_*; read-before-edit warning on apply_patch

## 1.14.0

- Stale-response guards; policy enforcement; auto-continue; workspace root unity

## 1.14.1

- Fix compile (workspaceTail newline)
- archive.zip_create/list/extract, code.find_todos
- readSession for read-before-edit warning on apply_patch
- code path tools use workspace root

## 1.14.0

- **Stale response:** strict requestId + tool name match; STALE_RESPONSE on mismatch
- **Unified workspace root:** head/tail/glob/replace/code path mode use workspace/ (not harness_fs)
- **workspace.glob:** `*.ext` = recursive under workspace; relative paths only
- **workspace.tail** exact N lines; **apply_patch** + **replace** history snapshots
- **Policy enforced** in invokeJson (PERMISSION_DENIED)
- **session.save** no double `.json`
- **Auto-continue** up to 40 times (no hard ~8 tool stop)
- **Tool extract** ignores prior TOOL_RESULT JSON (fewer __parse_error__)
- Wired code.outline/slice, time.sleep, util.base64, json.merge/keys

## 1.13.0

- **Long agent chains:** 6 send retries; failed TOOL_RESULT unlocks message for retry; settle 250ms
- **fs.write / fs.delete** verified; history snapshot before mutation
- **history.list / history.revert** — Cursor-style file version rollback
- **task.add / update / list / clear** — Claude Code TodoWrite-style task state
- **session.save / load / list** — Codex-style session persistence
- **policy.allow / deny / check** — session tool policy
- **dispatch.log / dispatch.errors** — last 50 calls inspectable
- **index.build / index.find** — lightweight workspace file index
- **intent.open_url** safe (NEW_TASK, no crash)
- **toybox.list** real applet list (not help-text words)
- invokeJson routes for all of the above

## 1.12.0

- **Root Cause A fix:** `DHarness.invokeJson(tool, argsJson, requestId)` — all tools unwrap JSONObject fields (no more `[object Object]`)
- **Request IDs** on every dispatch; STALE_RESPONSE if mismatch
- **workspace.write** read-back verification (`verified:true` + sha256 of on-disk bytes)
- **clipboard.write** unwrap + read-back verify; rejects `[object Object]`
- **keys.get** masked by default
- **Busy watchdog** (45s) — stops tool chain from freezing after ~8–9 tools
- Empty tool chips on reload skipped when no preview
- native_bridge exposes `invokeJson`

## 1.11.0

- **DSML V4 parser**: handles `<｜DSML｜ calls>`, mangled `||DSML||`, `toolcalls` typos, multi-parameter invoke blocks
- **Native-first tools**: dispatch routes for apply_patch, replace, grep, head/tail, tree, github, http, time, uuid — `run_js` is one explicit tool only
- Faster tool settle (320ms) + lower scan throttle; theme poll 5s (less main-thread work)
- Stronger agent instructions: read-before-edit, native over run_js, efficiency rules
- native_bridge: replace / head / tail helpers

## 1.10.0

- **workspace.apply_patch** — sequential exact search/replace (Claude Code style); fails if `old` not unique unless `replace_all`
- **Atomic writes** — temp + fsync + rename for `workspace.write` / `write_b64`; always return `sha256`
- Stronger agent instructions: read-before-edit, patch discipline, GitHub vs HTTP, efficiency rules
- README rewritten for production FOSS (real capabilities only)

## 1.9.19

- Claude theme uses [Anthropic-Fonts](https://github.com/wized2/Anthropic-Fonts) (CDN, zero APK font bloat)
- Optional code highlighting via same repo (highlight + token-highlight)

## 1.9.18

- Bind workspace.grep + exec.lang (were catalog-only)
- workspace.read offset/maxBytes range reads
- cwd no longer doubles absolute workspace paths
- Invalid tool JSON returns parse error (not silent drop); contentB64 write path
- Large TOOL_RESULT → output_too_large error with range hint
- http_request vs github.request auth notes in catalog

## 1.9.17

- **Critical:** TOOL_RESULT send no longer deadlocks on `busy` (was waiting forever mid-tool)
- Tool chips no longer pruned away by React re-renders
- Balanced detect timing (settle 450ms); more reliable send confirmation
- Always create Tools chip before tool execution

## 1.9.16

- Faster tool detection (settle/scan) and quicker TOOL_RESULT send

## 1.9.15

- Aggressive system-prompt UI hide (MutationObserver + text rewrite)
- Shorter efficiency-focused system prompt (less tool spam)

## 1.9.14

- Auto-send TOOL_RESULT: wait for idle, retry send, prefer send button click
- Dotted tools (`research.web`, `workspace.write`, …) resolve correctly
- Hide system-prompt text in UI (show user message only)
- Tighter system prompt: no probing, no mentioning instructions

## 1.9.13

- Fix group tools `text` / `calc` (positional args to native bridge)
- Catalog: `text.stats` (was hash_preview); crypto.hash accepts `text` alias
- Handle `pending_clear_fs` from Settings (clear harness_fs)
- Default `exec_shell` to false (allowlist exec still works)
- Settings tools blurb clarifies shell toggle

## 1.9.12

- System prompt leads with anti-DSML / JSON-only rules and concrete examples
- Robust DSML parser fallback (DeepSeek invoke markup still executes)
- Wait for incomplete DSML while streaming

## 1.9.11

- Expanded system prompt: full tool map, globals, skills/workflows, args, formats, limits

## 1.9.10

- Remove empty Tools chips
- System prompt on each new chat
- DSML fallback parse + JSON-only prompt

## 1.9.9

- One **Tools used · Ns** card for the whole tool chain (not one per tool)
- Expand shows full Thoughts / steps list

## 1.9.8

- Tool UI: Grok-style **Thoughts** panel for multi-tool chains (expandable steps)
- Per-step running/done/error in tagline panel

## 1.9.7

- +28 coding/GitHub tools: code.search/slice/imports, workspace.replace/glob/head/tail, github.pr_list/merge, workflows, releases, tree, gist, …
- System prompt tool map updated

## 1.9.6

- **Critical:** restore shim after broken minify (tool calls were dead)
- Do not mark messages handled while tool JSON is incomplete
- Normalize smart quotes / markdown fences before JSON extract
- Faster settle/scan; allow short trailing text after tool JSON

## 1.9.5

- Accurate unified system prompt (auto-inject + Send instructions)
- Tool catalog descriptions with examples; coding tools: `code.outline`, `code.find_todos`
- GitHub: `github.issue_create`, `github.commits`
- Charts: bar, hbar, line, area, pie
- Workspace browser: path card, new folder, tighter controls
- Asset minify for smaller APK

## 1.9.4

- **Web theme**: restored original Claude.js for chat.deepseek.com (always injected)
- **Native UI only**: M3 DayNight stays for Settings / app chrome (not WebView)
- **Size**: minified assets, disabled viewBinding, R8 fullMode, nonTransitive R, broader packaging excludes

## 1.9.3

- **One M3 theme only** (Claude-inspired), always on, follows phone light/dark
- Removed Claude theme toggle from settings
- Theme uses broad selectors so it actually paints DeepSeek UI
- Size: removed unused logo asset, smaller theme script, tighter packaging/ProGuard

## 1.9.2

- **Theme**: fix Claude theme not showing — allow reinject; apply theme even when shim already live; proper remove when off
- **System prompt**: stop double-send when new chat URL gains an id (3 min global cooldown + path-segment marks + nav transfer)

## 1.9.1

- **Removed** Projects, Queue, and Research UI from the web layer
- **Artifacts**: loading placeholder while model streams; blob URL load (less black/freeze); no copy button; smoother fullscreen
- **Charts**: loading state while incomplete; faster settle
- **System prompt**: single embed per chat (in-memory + session mark; intercept uses original send)
- Theme tokens: Claude accent when theme on, DeepSeek-like M3 when off

## 1.9.0

### Web UI (Better DeepSeek–inspired)
- **Queue panel** above the composer: queued messages with **delete** and **Steer** (stop current + send now)
- **Projects** entry in the chat sidebar (near New chat), opens projects drawer
- **Research** toggle next to Search / DeepThink (prefixes research workflow)
- Research status cards helper for in-chat progress

### Behavior
- While generating/tool-chain busy, Send/Enter queues instead of dropping
- System prompt still embeds once on first message of each chat

## 1.8.2

- Remove token badge and message star bookmarks
- **System prompt**: intercept first native Send/Enter; embed once per chat; persist prompt to localStorage
- **Projects** drawer button on web UI (not only hidden panel)
- Keep prompt **queue** while generating

## 1.8.1

### Fixes
- System instructions **embed once** into the user’s first send (no multi-fire visible messages)
- HTML artifacts: blob/srcdoc load, theme-aware chrome, non-white-empty boxes
- Charts: per-block processing + faster rAF enhance (multiple charts per message)
- Artifact/chart UI follows DeepSeek / Claude theme tokens

### UI (Better DeepSeek inspired)
- Richer **Projects** (files map, active instructions)
- **Prompt queue** while generating
- **Token estimate** badge
- **Bookmarks** on messages
- **Export chat** + **Persona** field

## 1.8.0

### Artifacts (Claude / Gemini style)
- Embed **HTML / simulation / interactive** fences as sandboxed iframes
- Fullscreen, reload, copy HTML; `dh.toast` / `dh.log` from artifact → host

### Auto system prompt
- On **new chat**, inject detailed Claude-style harness instructions once
- Model asked to **acknowledge in one short sentence**, then wait normally

### Agent prompt
- Stronger operating principles, artifacts, projects, research, tool discipline

## 1.7.1

### In-chat UI (Better DeepSeek / Claude inspired)
- **Projects** panel: create, select active, save instructions (localStorage)
- **SVG bar charts** from `chart` fences or JSON `{labels,values}`
- **File-tree** cards, code **Copy** buttons, improved tables
- Zero new native libs (no app size bloat)

### Agent
- Instructions document projects + chart fences

## 1.7.0

### Research & web
- `research.web` — DuckDuckGo + Wikipedia + page text
- `research.preview` / `research.html_text` / `research.plan`

### Exec languages
- `exec.lang` (python3, node, php, ruby, lua, perl, sh)
- `exec.langs` / `exec.which`

### Workspace & text
- `workspace.grep`
- `text.regex_find` / `text.regex_replace`
- `util.base64` / `util.uuid` / `util.time`

### Agent
- Expanded system instructions: research workflow, multi-step tools

## 1.6.4

- **Secrets encrypted at rest** — GitHub PAT and custom keys use EncryptedSharedPreferences + Android Keystore
- One-time migration from plaintext `dharness_keys`; old file wiped
- Removed plaintext `settings.github_pat` fallback

## 1.6.3

- **Primary API documented**: `DHarness.*` + four conventions in list_tools / agent instructions
- **DHarness.selftest()** — live method list + probes
- **DHarness.help(name)** / **capabilities()**
- **describe()** adds `bound` + `dharnessMethod`
- **Native geoGet** via LocationManager (not WebView)
- **toyboxList** returns real applet names
- **torchBlink**, **sensorsWatch**, **execPipeline**

## 1.6.2

- **In-app Workspace browser** — open, view, share, rename, delete, new file, copy path
- Result envelope `{ok, data, error, meta}` in TOOL_RESULT
- **sensors.list / sensors.read**, **torch.set**, **audio.volume/ringer**, **wakelock**
- **diff.lines**, **toybox.list/run**, **exec stdin**
- Catalog: selftest, conventions, honest tooling

## 1.6.1

- **Fix TOOL_RESULT serialization** — objects no longer become `[object Object]`
- Native **clipboard** read/write (ClipboardManager)
- **exec**: `sh -c` shell, exitCode/stdout/stderr, allowlist published, stream drain
- **list_tools** version matches app; documents calling conventions
- **Explore workspace** in-app file list + copy path + Files app attempt
- selftest / uuid / time helpers in shim

## 1.6.0

Ideas from [better-deepseek](https://github.com/EdgeTypE/better-deepseek) Android host:

- Chrome-like mobile UA (strip `; wv`) + improved desktop UA
- Keyboard/IME padding so the chat composer stays visible
- Smart link routing (DeepSeek / Google auth / hCaptcha in-app; other links external)
- Popup WebView for sign-in / OAuth (`target=_blank`)
- Back closes popup first, then history
- Cookie flush on pause / resume / destroy
- Built-in zoom controls (pinch) + optional larger text (110%)
- Check for updates (GitHub Releases)

## 1.5.17

- Tagline shows only tool description (no result JSON chip)
- Fixed Send system instructions
- Explore workspace browse mode

## 1.5.16

- Background agent FGS: tool chains continue when app is backgrounded
- Optional description on tool JSON for tagline + notification

## 1.5.15
- paste_box: **no timeout** on direct tool + any run_js that mentions paste_box
- Explore workspace: DocumentsUI **browse** mode only (FilesActivity) — never OPEN_DOCUMENT_TREE

## 1.5.14
- Explore workspace: DocumentsUI browser mode via document URI (stock Files app)
- **paste_box: no timeout** — user can paste/write as long as needed

## 1.5.13
- Fix **paste_box**: registered in shim toolHandlers + sandbox globals; robust Material dialog
- Settings: **Explore workspace** opens system document UI at app workspace path
- Sandbox also exposes list_tools, workspace, device, keys, github, http_request

## 1.5.12
- Restore **Material 3** settings UI
- Restore previous launcher icon
- Size: R8 + shrinkResources + focused ProGuard keeps for used Material widgets only
- paste_box uses Material dialog again

## 1.5.11
- (reverted direction) AppCompat-only experiment

## 1.5.10
- Settings PAT field / button gaps
