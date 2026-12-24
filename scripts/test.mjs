/**
 * Focused unit checks for pure Host-side helpers.
 * `npm run build` runs this through verify when `scripts.test` is declared.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = new URL('../', import.meta.url);
const state = await import(pathToFileURL(join(root.pathname, 'state.js')).href);
const mod = await import(pathToFileURL(join(root.pathname, 'index.js')).href);

let checks = 0;
const check = (name, fn) => {
  fn();
  checks += 1;
  console.log(`  ok  ${name}`);
};

check('notification title is trimmed and body is optional', () => {
  assert.deepEqual(mod.normalizeNotification({ title: '  hello  ', body: '  body  ' }), { title: 'hello', body: 'body' });
  assert.deepEqual(mod.normalizeNotification({ title: 'hello' }), { title: 'hello', body: '' });
});

check('notification rejects missing title, wrong body type and overlong values', () => {
  assert.throws(() => mod.normalizeNotification({}), /title/);
  assert.throws(() => mod.normalizeNotification({ title: 'x', body: 42 }), /body/);
  assert.throws(() => mod.normalizeNotification({ title: 'x'.repeat(mod.MAX_TITLE_LENGTH + 1) }), /at most/);
});

check('caller identity requires all four fields and no whitespace in id', () => {
  const info = mod.normalizeCallerInfo({ id: 'probe.caller', displayName: 'Probe', version: '1.0.0', description: 'Probe' });
  assert.equal(info.id, 'probe.caller');
  assert.throws(() => mod.normalizeCallerInfo({ id: 'probe.caller' }), /displayName/);
  assert.throws(() => mod.normalizeCallerInfo({ id: 'has space', displayName: 'P', version: '1', description: 'd' }), /whitespace/);
});

check('only subagent sessions are filtered from completion notifications', () => {
  assert.equal(mod.isSubagentSession({ header: {} }), false);
  assert.equal(mod.isSubagentSession({ header: { origin: 'side' } }), false);
  assert.equal(mod.isSubagentSession({ header: { origin: 'subagent' } }), true);
  assert.equal(mod.isSubagentSession({ header: { delegationDepth: 2 } }), true);
});

const workspace = mkdtempSync(join(tmpdir(), 'dsh-system-notification-test-'));
try {
  const env = { DSH_HOME: workspace };
  check('missing state file yields both modules enabled', () => {
    const read = state.readState(env);
    assert.equal(read.exists, false);
    assert.equal(read.error, null);
    assert.deepEqual(read.modules, state.defaultModules());
  });

  check('module state round-trips through the atomic writer', () => {
    const written = state.writeState({ replyComplete: false, awaitingAttention: true }, env);
    assert.equal(written.ok, true);
    const read = state.readState(env);
    assert.equal(read.exists, true);
    assert.deepEqual(read.modules, { replyComplete: false, awaitingAttention: true });
  });

  check('unknown module ids are dropped and invalid booleans reset to defaults', () => {
    const normalized = state.normalizeModules({ replyComplete: 'no', awaitingAttention: false, extra: true });
    assert.deepEqual(normalized.modules, { replyComplete: true, awaitingAttention: false });
    assert.equal(normalized.changed, true);
  });

  check('corrupt state falls back to defaults and reports an error', () => {
    const path = state.resolveStatePath(env);
    mkdirSync(join(workspace, 'dsh-system-notification'), { recursive: true });
    writeFileSync(path, '{ not json', 'utf8');
    const read = state.readState(env);
    assert.deepEqual(read.modules, state.defaultModules());
    assert.equal(read.exists, true);
    assert.match(read.error, /not valid JSON/);
  });
} finally {
  rmSync(workspace, { recursive: true, force: true });
}

console.log(`test: ${checks} checks passed`);
