const test = require('node:test');
const assert = require('node:assert');
const UI = require('../../main/assets/agent_ui.js');
const P = require('../../main/assets/tool_parse.js');

const call = '<function_calls><invoke name="shell"><parameter name="cmd">ls</parameter></invoke></function_calls>';

test('a call that ends the reply is not treated as an example', () => {
  assert.strictEqual(UI.hasTrailingProse('Let me look.\n' + call), false);
  assert.strictEqual(UI.hasTrailingProse('```invoke\n' + call + '\n```'), false);
  assert.strictEqual(UI.hasTrailingProse('{"tool":"shell","args":{}}\nend_tool_call'), false);
  assert.strictEqual(UI.hasTrailingProse('<｜DSML｜invoke name="a"></｜DSML｜invoke>'), false);
  assert.strictEqual(UI.hasTrailingProse('no call at all'), false);
});

test('a call followed by prose is held for approval', () => {
  assert.strictEqual(UI.hasTrailingProse('Example: ' + call + ' but do not run it'), true);
  assert.strictEqual(UI.hasTrailingProse('{"tool":"workspace.rm","args":{}} would delete it'), true);
});

test('unwrapResult keeps one copy of data, plus error and hints', () => {
  const ok = UI.unwrapResult({ ok: true, data: { stdout: 'x' }, requestId: 'r', tool: 't', meta: {}, hints: [1] });
  assert.deepStrictEqual(ok, { data: { stdout: 'x' }, error: null, hints: [1] });
  const flat = UI.unwrapResult('{"ok":true,"path":"a","bytes":2}');
  assert.deepStrictEqual(flat.data, { path: 'a', bytes: 2 });
  const bad = UI.unwrapResult({ ok: false, error: { code: 'X', hint: 'h' } });
  assert.strictEqual(bad.error.hint, 'h');
  assert.strictEqual(bad.data, null);
  assert.strictEqual(UI.unwrapResult({ ok: false, error: 'nope' }).error.message, 'nope');
  assert.strictEqual(UI.unwrapResult('plain').data, 'plain');
});

test('formatDetail prefers shell output and is bounded', () => {
  assert.strictEqual(UI.formatDetail({ stdout: 'a', stderr: 'b' }), 'a\nb');
  assert.match(UI.formatDetail('x'.repeat(50), 10), /40 more characters/);
  assert.strictEqual(UI.formatDetail(null), '');
  assert.strictEqual(UI.formatElapsed(65000), '1m 5s');
});

test('free-text parameters are not converted to other types', () => {
  const xml = '<invoke name="workspace.write"><parameter name="path">a.json</parameter>' +
    '<parameter name="content">{\n  "v": 1.50\n}</parameter></invoke>' +
    '<invoke name="shell"><parameter name="cmd">false</parameter></invoke>';
  const [w, sh] = P.extractAll(xml);
  assert.strictEqual(w.obj.args.content, '{\n  "v": 1.50\n}');
  assert.strictEqual(sh.obj.args.cmd, 'false');
});
