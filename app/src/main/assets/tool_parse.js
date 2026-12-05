/*
 * D-Harness tool-call parser. Pure functions, no DOM: unit-tested with `node --test app/src/test/js`.
 *
 * Canonical format (what the model is told to write):
 *   ```invoke
 *   <function_calls><invoke name="TOOL"><parameter name="ARG">value</parameter></invoke></function_calls>
 *   ```
 * Also understood, and flagged so the model gets a "use invoke next time" note with a ready rewrite:
 *   - DeepSeek DSML, including mangled markers (<｜DSML｜invoke>, <||DSML||invoke>, < | DSML | invoke >)
 *   - bare {"tool": ..., "args": {...}} JSON (legacy)
 * Every item returned by extractAll is either a call {obj, full, end, format, hints} or an error
 * {error:true, code, message, hint, example, format}.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.__DH_PARSE__ = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_CALLS = 40;

  // ---- tool name / argument aliases (Claude Code habits -> D-Harness catalog names) ----
  var NAME_MAP = {
    bash: 'shell', shell: 'shell', sh: 'shell', cmd: 'shell',
    read: 'workspace.read', read_file: 'workspace.read',
    write: 'workspace.write', write_file: 'workspace.write',
    edit: 'workspace.apply_patch', edit_file: 'workspace.apply_patch', patch: 'workspace.apply_patch',
    'workspace.patch': 'workspace.apply_patch', 'workspace.edit': 'workspace.apply_patch',
    glob: 'workspace.glob', grep: 'workspace.grep',
    listtools: 'list_tools', list: 'list_tools', tools: 'list_tools',
    toolsearch: 'tool.search', search_tools: 'tool.search'
  };

  function mapToolName(name) {
    var n = String(name || '').trim();
    if (!n) return n;
    var low = n.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAME_MAP, low) ? NAME_MAP[low] : n;
  }

  function mapArgs(tool, params) {
    var args = {};
    for (var k in params) if (Object.prototype.hasOwnProperty.call(params, k)) args[k] = params[k];
    if ((tool === 'shell' || tool === 'term') && args.command != null && args.cmd == null && args.sh == null) {
      args.cmd = args.command;
      delete args.command;
    }
    if (args.file_path != null && args.path == null) { args.path = args.file_path; delete args.file_path; }
    if (args.filePath != null && args.path == null) { args.path = args.filePath; delete args.filePath; }
    if (tool === 'workspace.apply_patch' && args.edits == null &&
        (args.old_string != null || args.old != null) && (args.new_string != null || args.new != null)) {
      var edit = {
        old: args.old_string != null ? args.old_string : args.old,
        'new': args.new_string != null ? args.new_string : args['new']
      };
      if (args.replace_all != null) edit.replace_all = args.replace_all === true || args.replace_all === 'true';
      args.edits = [edit];
      delete args.old_string; delete args.new_string; delete args.old; delete args['new']; delete args.replace_all;
    }
    if (typeof args.script === 'string') {
      var s = args.script.trim();
      if (s.charAt(0) === '[' || s.charAt(0) === '{') {
        try { args.script = JSON.parse(s); } catch (_) { /* keep string */ }
      }
    }
    return args;
  }

  // ---- text normalisation ----
  function normalizeQuotes(text) {
    return String(text == null ? '' : text)
      .replace(/[\u201C\u201D\u201E\u201F\u2033\u2036]/g, '"')
      .replace(/[\u2018\u2019\u201A\u201B\u2032\u2035]/g, "'");
  }

  // <｜DSML｜invoke ...>, </｜DSML｜invoke>, <||DSML||invoke>, < | DSML | invoke>, ｜DSML｜ variants.
  var DSML_MARK = /<\s*(\/?)\s*[|｜]{1,2}\s*DSML\s*[|｜]{1,2}\s*/gi;

  function hasDsml(text) {
    DSML_MARK.lastIndex = 0;
    var r = DSML_MARK.test(String(text || ''));
    DSML_MARK.lastIndex = 0;
    return r;
  }

  /** Rewrite DSML markers to plain tags, and tool_calls/calls wrappers to function_calls. */
  function dsmlToPlain(text) {
    var s = String(text || '').replace(DSML_MARK, function (_m, slash) { return '<' + slash; });
    return s.replace(/<(\/?)\s*(?:tool_calls|calls)\s*>/gi, '<$1function_calls>');
  }

  function unescapeXml(v) {
    return String(v).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  }

  function attrOf(attrs, name) {
    var re = new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>"\']+))', 'i');
    var m = String(attrs || '').match(re);
    return m ? (m[1] != null ? m[1] : (m[2] != null ? m[2] : m[3])) : null;
  }

  function coerce(raw, forceString) {
    var v = String(raw);
    if (v.charAt(0) === '\n') v = v.slice(1);
    if (v.slice(-1) === '\n') v = v.slice(0, -1);
    v = unescapeXml(v);
    if (forceString) return v;
    var t = v.trim();
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (/^-?\d+(\.\d+)?$/.test(t) && t.length < 16) return Number(t);
    if ((t.charAt(0) === '{' && t.slice(-1) === '}') || (t.charAt(0) === '[' && t.slice(-1) === ']')) {
      try { return JSON.parse(t); } catch (_) { return v; }
    }
    return v;
  }

  // Free text must arrive byte for byte: "1.50", "false" or a JSON file body are content, not values.
  var TEXT_KEYS = /^(content|text|old|new|old_string|new_string|cmd|command|sh|code|message|title|query|pattern|replacement|stdin)$/;

  function parseParams(inner) {
    var params = {};
    var re = /<parameter\b([^>]*)>([\s\S]*?)<\/parameter\s*>/gi;
    var m, found = false;
    while ((m = re.exec(inner)) !== null) {
      var key = attrOf(m[1], 'name');
      if (!key) continue;
      found = true;
      var st = attrOf(m[1], 'string');
      // DSML marks strings explicitly (string="true"); honour it so "123" stays a string.
      params[key] = coerce(m[2], TEXT_KEYS.test(key) || (st != null && st.toLowerCase() === 'true'));
    }
    if (!found) {
      // <arg_name>value</arg_name> without the parameter wrapper
      var simple = /<([a-zA-Z_][\w]*)>([\s\S]*?)<\/\1>/g;
      while ((m = simple.exec(inner)) !== null) {
        if (/^(invoke|function_calls|parameter)$/i.test(m[1])) continue;
        params[m[1]] = unescapeXml(m[2]);
      }
    }
    return params;
  }

  function stripAntml(text) {
    return text.replace(/<(\/?)antml:/gi, '<$1');
  }

  // ---- XML / DSML extraction ----
  function extractXml(raw) {
    var original = normalizeQuotes(raw);
    var dsml = hasDsml(original);
    var text = stripAntml(dsmlToPlain(original));
    var out = [];

    var blockRe = /<function_calls\b[^>]*>([\s\S]*?)<\/function_calls\s*>/gi;
    var regions = [], bm;
    while ((bm = blockRe.exec(text)) !== null) regions.push({ inner: bm[1], index: bm.index });
    if (!regions.length) regions.push({ inner: text, index: 0 });

    for (var r = 0; r < regions.length && out.length < MAX_CALLS; r++) {
      var region = regions[r];
      var invRe = /<invoke\b([^>]*)>([\s\S]*?)<\/invoke\s*>/gi;
      var im, n = 0;
      while ((im = invRe.exec(region.inner)) !== null && n < MAX_CALLS) {
        n++;
        var rawName = attrOf(im[1], 'name');
        if (!rawName) {
          out.push(err('INVOKE_NO_NAME', 'invoke has no name attribute', 'Write <invoke name="TOOL_NAME"> with the tool name from list_tools.', {
            format: dsml ? 'dsml' : 'invoke', raw: im[0].slice(0, 400)
          }));
          continue;
        }
        var tool = mapToolName(rawName);
        var args = mapArgs(tool, parseParams(im[2]));
        var desc = args.description != null ? args.description : (args.desc != null ? args.desc : '');
        if (tool !== 'run_js') { delete args.description; delete args.desc; }
        out.push({
          obj: { tool: tool, description: String(desc).slice(0, 120), args: args },
          full: im[0],
          end: region.index + im.index + im[0].length,
          source: dsml ? 'dsml' : 'invoke',
          format: dsml ? 'dsml' : 'invoke',
          claudeName: rawName,
          renamed: tool !== rawName
        });
      }
      // A complete block with nothing parseable inside is a format mistake, not silence.
      if (n === 0 && regions[r].inner.trim() && /<function_calls\b/i.test(text)) {
        out.push(err('EMPTY_CALL_BLOCK', 'function_calls block contains no complete <invoke>', 'Put <invoke name="TOOL"> ... </invoke> inside <function_calls>, and close every tag.', {
          format: dsml ? 'dsml' : 'invoke', raw: region.inner.slice(0, 400)
        }));
      }
    }
    return out;
  }

  /** True while a call is still being written (open block/invoke/parameter). */
  function hasOpenCall(raw) {
    var text = stripAntml(dsmlToPlain(normalizeQuotes(raw)));
    var fo = (text.match(/<function_calls\b/gi) || []).length;
    var fc = (text.match(/<\/function_calls\s*>/gi) || []).length;
    if (fo > fc) return true;
    var io = (text.match(/<invoke\b/gi) || []).length;
    var ic = (text.match(/<\/invoke\s*>/gi) || []).length;
    if (io > ic) return true;
    var po = (text.match(/<parameter\b/gi) || []).length;
    var pc = (text.match(/<\/parameter\s*>/gi) || []).length;
    return po > pc;
  }

  // ---- fenced / bare JSON ----
  function parseJsonBody(body, format) {
    var text = String(body || '').trim().replace(/^json\s*\n/i, '');
    if (!text) return [err('EMPTY_TOOL_CALL', 'tool call block is empty', 'Use the invoke format (see example).', { format: format })];
    var parsed;
    try { parsed = JSON.parse(text); }
    catch (e) {
      var why = /,\s*[}\]]/.test(text) ? 'trailing comma' : (/\/\/|\/\*/.test(text) ? 'comments are not allowed' : (e && e.message ? e.message : 'invalid JSON'));
      return [err('JSON_PARSE_ERROR', 'Invalid JSON tool call: ' + why, 'Prefer the invoke format: no JSON escaping needed, and multi-line values are safe.', {
        format: format, raw: text.slice(0, 600)
      })];
    }
    var list = Array.isArray(parsed) ? parsed : [parsed];
    var out = [];
    list.forEach(function (o, i) {
      if (!o || typeof o !== 'object' || Array.isArray(o)) {
        out.push(err('NOT_OBJECT', 'each tool call must be an object with "tool" and "args"', 'Use the invoke format.', { format: format }));
        return;
      }
      if (typeof o.tool !== 'string' || !o.tool.trim() || /\s/.test(o.tool.trim())) {
        out.push(err('MISSING_TOOL', 'missing or invalid "tool" name', 'Call list_tools or tool.search to find the right name.', { format: format, receivedKeys: Object.keys(o) }));
        return;
      }
      var args = o.args == null ? {} : o.args;
      if (typeof args !== 'object' || Array.isArray(args)) {
        out.push(err('ARGS_NOT_OBJECT', '"args" must be an object (use {} when empty)', 'Use the invoke format.', { format: format }));
        return;
      }
      var tool = mapToolName(o.tool.trim());
      out.push({
        obj: { tool: tool, description: String(o.description || o.desc || '').slice(0, 120), args: mapArgs(tool, args) },
        full: JSON.stringify({ tool: tool, args: args }),
        end: 0, index: i, source: format, format: 'json', claudeName: o.tool.trim(), renamed: tool !== o.tool.trim()
      });
    });
    return out;
  }

  function extractFences(raw) {
    var text = normalizeQuotes(raw);
    var re = /```(?:invoke|dsml|tool_call)\b[^\n]*\r?\n([\s\S]*?)(?:\r?\n```|~~~```|^\s*end_tool_call\s*$)/gim;
    var out = [], m, n = 0;
    while ((m = re.exec(text)) !== null && n < MAX_CALLS) {
      n++;
      var body = m[1];
      var items = /<(?:antml:)?(?:function_calls|invoke)\b|DSML/i.test(body) ? extractXml(body) : parseJsonBody(body, 'fence');
      items.forEach(function (it) { it.end = m.index + m[0].length; out.push(it); });
    }
    return out;
  }

  function extractBareJson(raw) {
    var text = normalizeQuotes(raw)
      .replace(/```[a-z_]*\s*/gi, '\n')
      .replace(/TOOL_RESULT:\s*\{[\s\S]*?\}(?=\s*$|\s*\{|"tool")/g, ' ');
    var out = [], idx = 0, n = 0;
    while ((idx = text.indexOf('"tool"', idx)) !== -1 && n < 20) {
      var start = text.lastIndexOf('{', idx);
      if (start === -1) { idx += 6; continue; }
      var depth = 0, str = false, esc = false, end = -1;
      for (var i = start; i < text.length; i++) {
        var c = text.charAt(i);
        if (str) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') str = false; }
        else if (c === '"') str = true;
        else if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) { end = i; break; } }
      }
      if (end === -1) { idx += 6; continue; }
      var cand = text.slice(start, end + 1);
      var parsed = null;
      try { parsed = JSON.parse(cand); } catch (_) { /* not json */ }
      if (parsed && typeof parsed.tool === 'string' && parsed.tool.trim() && !/\s/.test(parsed.tool.trim())) {
        if (!(parsed.tool === 'run_js' && !(parsed.args && typeof parsed.args.code === 'string'))) {
          var items = parseJsonBody(cand, 'bare_json');
          items.forEach(function (it) { it.end = end + 1; out.push(it); });
          n++;
        }
      }
      idx = end + 1;
    }
    return out;
  }

  // ---- hints ----
  function err(code, message, hint, extra) {
    var e = { error: true, code: code, message: message, hint: hint, example: invokeExample('list_tools', {}) };
    if (extra) for (var k in extra) e[k] = extra[k];
    return e;
  }

  function xmlEsc(v) {
    return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  /** The exact invoke-fence rewrite of a call; long values are shortened (it is a format reminder). */
  function invokeExample(tool, args) {
    var lines = ['```invoke', '<function_calls>', '<invoke name="' + tool + '">'];
    var keys = Object.keys(args || {});
    for (var i = 0; i < keys.length; i++) {
      var v = args[keys[i]];
      var s = (v !== null && typeof v === 'object') ? JSON.stringify(v) : String(v);
      if (s.length > 160) s = s.slice(0, 157) + '...';
      lines.push('<parameter name="' + keys[i] + '">' + xmlEsc(s) + '</parameter>');
    }
    lines.push('</invoke>', '</function_calls>', '```');
    return lines.join('\n');
  }

  function formatHints(item) {
    var hints = [];
    if (!item || item.error || !item.obj) return hints;
    if (item.format === 'dsml') {
      hints.push({
        type: 'format',
        message: 'Your DSML call worked. Next time write it as an invoke fence (plain function_calls XML, no DSML markers) so it parses first try and renders as a chip:\n' +
          invokeExample(item.obj.tool, item.obj.args)
      });
    } else if (item.format === 'json') {
      hints.push({
        type: 'format',
        message: 'Your JSON call worked. Next time use the invoke fence instead of JSON (no escaping problems, safe for multi-line values):\n' +
          invokeExample(item.obj.tool, item.obj.args)
      });
    }
    if (item.renamed && item.claudeName) {
      hints.push({ type: 'alias', message: 'Tool "' + item.claudeName + '" was mapped to "' + item.obj.tool + '". Use catalog names (list_tools) to avoid surprises.' });
    }
    return hints;
  }

  /**
   * All tool calls in an assistant message. Order of trust: invoke/DSML XML, fenced blocks, bare JSON.
   * Each call carries .hints (format/alias notes for the model). Errors carry code/message/hint/example.
   */
  function extractAll(raw) {
    var text = String(raw == null ? '' : raw);
    var items = extractXml(text);
    if (!items.length) items = extractFences(text);
    if (!items.length) items = extractBareJson(text);
    items.forEach(function (it) { if (!it.error) it.hints = formatHints(it); });
    return items;
  }

  /** A message that starts a call but cannot be parsed yet because it is unfinished. */
  function incompleteError(raw) {
    var text = String(raw == null ? '' : raw);
    if (!hasOpenCall(text)) return null;
    return err('INCOMPLETE_CALL', 'a tool call was opened but never closed', 'Close every tag: </parameter>, </invoke>, </function_calls>, then the closing ``` fence. Keep one short call per block if output is long.', {
      format: hasDsml(text) ? 'dsml' : 'invoke', raw: text.slice(-400)
    });
  }

  return {
    extractAll: extractAll,
    extractXml: extractXml,
    hasOpenCall: hasOpenCall,
    hasDsml: hasDsml,
    incompleteError: incompleteError,
    invokeExample: invokeExample,
    mapToolName: mapToolName,
    mapArgs: mapArgs
  };
});
