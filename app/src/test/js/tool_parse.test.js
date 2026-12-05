'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../../main/assets/tool_parse.js');

const inv = (body) => '```invoke\n<function_calls>\n' + body + '\n</function_calls>\n```';

test('canonical invoke fence parses with no hints', () => {
  const r = P.extractAll(inv('<invoke name="workspace.read">\n<parameter name="path">a.txt</parameter>\n</invoke>'));
  assert.equal(r.length, 1);
  assert.equal(r[0].obj.tool, 'workspace.read');
  assert.deepEqual(r[0].obj.args, { path: 'a.txt' });
  assert.equal(r[0].format, 'invoke');
  assert.deepEqual(r[0].hints, []);
});

test('multiple invokes in one block, parameter types', () => {
  const r = P.extractAll(inv(
    '<invoke name="shell"><parameter name="command">ls -la</parameter><parameter name="timeout_ms">5000</parameter></invoke>' +
    '<invoke name="memory.set"><parameter name="value">{"a":1}</parameter><parameter name="flag">true</parameter></invoke>'));
  assert.equal(r.length, 2);
  assert.deepEqual(r[0].obj.args, { cmd: 'ls -la', timeout_ms: 5000 });
  assert.deepEqual(r[1].obj.args, { value: { a: 1 }, flag: true });
});

test('canonical DSML is accepted and flagged, with an invoke rewrite hint', () => {
  const t = '<｜DSML｜function_calls>\n<｜DSML｜invoke name="shell">\n<｜DSML｜parameter name="command" string="true">echo hi</｜DSML｜parameter>\n</｜DSML｜invoke>\n</｜DSML｜function_calls>';
  const r = P.extractAll(t);
  assert.equal(r.length, 1);
  assert.equal(r[0].format, 'dsml');
  assert.equal(r[0].obj.tool, 'shell');
  assert.equal(r[0].obj.args.cmd, 'echo hi');
  assert.equal(r[0].hints[0].type, 'format');
  assert.match(r[0].hints[0].message, /```invoke/);
  assert.match(r[0].hints[0].message, /<invoke name="shell">/);
  assert.doesNotMatch(r[0].hints[0].message, /DSML｜/);
});

test('mangled DSML markers all parse', () => {
  const variants = [
    ['<||DSML||', '</||DSML||'],
    ['<|DSML|', '</|DSML|'],
    ['< | DSML | ', '</ | DSML | '],
    ['<｜DSML｜', '</｜DSML｜']
  ];
  for (const [o, c] of variants) {
    const t = `${o}tool_calls>${o}invoke name="workspace.ls">${o}parameter name="path">.${c}parameter>${c}invoke>${c}tool_calls>`;
    const r = P.extractAll(t);
    assert.equal(r.length, 1, 'variant ' + o);
    assert.equal(r[0].obj.tool, 'workspace.ls');
    assert.equal(r[0].obj.args.path, '.');
    assert.equal(r[0].format, 'dsml');
  }
});

test('DSML string="true" keeps numeric-looking strings as strings; string="false" is typed', () => {
  const t = '<｜DSML｜invoke name="memory.set"><｜DSML｜parameter name="key" string="true">123</｜DSML｜parameter><｜DSML｜parameter name="n" string="false">7</｜DSML｜parameter></｜DSML｜invoke>';
  const r = P.extractAll(t);
  assert.strictEqual(r[0].obj.args.key, '123');
  assert.strictEqual(r[0].obj.args.n, 7);
});

test('DSML inside an invoke fence still works', () => {
  const t = '```invoke\n<｜DSML｜invoke name="list_tools"></｜DSML｜invoke>\n```';
  const r = P.extractAll(t);
  assert.equal(r[0].obj.tool, 'list_tools');
  assert.equal(r[0].format, 'dsml');
});

test('Claude Code names map to catalog names, Edit becomes apply_patch edits', () => {
  const r = P.extractAll(inv(
    '<invoke name="Bash"><parameter name="command">pwd</parameter></invoke>' +
    '<invoke name="Edit"><parameter name="file_path">a.kt</parameter><parameter name="old_string">foo</parameter><parameter name="new_string">bar</parameter></invoke>'));
  assert.equal(r[0].obj.tool, 'shell');
  assert.ok(r[0].hints.some(h => h.type === 'alias'));
  assert.equal(r[1].obj.tool, 'workspace.apply_patch');
  assert.deepEqual(r[1].obj.args, { path: 'a.kt', edits: [{ old: 'foo', new: 'bar' }] });
});

test('legacy JSON executes with an invoke hint; broken JSON gives a specific error', () => {
  const ok = P.extractAll('```tool_call\n{"tool":"workspace.ls","args":{"path":"."}}\n~~~```');
  assert.equal(ok[0].obj.tool, 'workspace.ls');
  assert.equal(ok[0].format, 'json');
  assert.match(ok[0].hints[0].message, /invoke/);
  const bad = P.extractAll('```tool_call\n{"tool":"workspace.ls","args":{"path":".",}}\n~~~```');
  assert.equal(bad[0].error, true);
  assert.equal(bad[0].code, 'JSON_PARSE_ERROR');
  assert.match(bad[0].message, /trailing comma/);
  assert.match(bad[0].example, /```invoke/);
});

test('bare JSON object in prose is still picked up (compat) but flagged', () => {
  const r = P.extractAll('Sure.\n{"tool":"list_tools","args":{}}');
  assert.equal(r.length, 1);
  assert.equal(r[0].format, 'json');
});

test('open calls are detected while streaming and reported as INCOMPLETE_CALL', () => {
  const half = '<function_calls><invoke name="shell"><parameter name="command">ls';
  assert.equal(P.hasOpenCall(half), true);
  assert.equal(P.incompleteError(half).code, 'INCOMPLETE_CALL');
  assert.equal(P.hasOpenCall('<｜DSML｜function_calls><｜DSML｜invoke name="x">'), true);
  assert.equal(P.hasOpenCall(inv('<invoke name="x"></invoke>')), false);
  assert.equal(P.incompleteError('just prose'), null);
});

test('invoke without a name and empty blocks are explicit errors', () => {
  const a = P.extractAll(inv('<invoke><parameter name="x">1</parameter></invoke>'));
  assert.equal(a[0].code, 'INVOKE_NO_NAME');
  const b = P.extractAll('<function_calls>\n garbage \n</function_calls>');
  assert.equal(b[0].code, 'EMPTY_CALL_BLOCK');
});

test('values with markup round-trip through the example rewrite', () => {
  const ex = P.invokeExample('workspace.write', { path: 'a.html', content: '<b>x & y</b>' });
  assert.match(ex, /&lt;b&gt;x &amp; y&lt;\/b&gt;/);
  const back = P.extractAll(ex);
  assert.equal(back[0].obj.args.content, '<b>x & y</b>');
});

test('prose without calls yields nothing', () => {
  assert.deepEqual(P.extractAll('Here is how DSML works in general.'), []);
});
