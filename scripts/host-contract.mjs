/**
 * Host-half contract probe for dsh-system-notification.
 *
 * It mounts the real Host half against a small Cordis-shaped stub, then drives
 * its owner-only HTTP surface with fake Node requests/responses. The probe
 * proves the fixed module ids, caller registration/read-only state, SSE
 * delivery, the two trigger paths, and their persisted enable/disable toggles.
 *
 * @module scripts/host-contract
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runProbe } from './lib/probe-runner.mjs';

/** Build a minimal Node-like response that records JSON and SSE output. */
function response() {
  return {
    statusCode: 0,
    headers: Object.create(null),
    body: '',
    chunks: [],
    headersSent: false,
    ended: false,
    setHeader(name, value) {
      this.headers[name.toLowerCase()] = value;
    },
    flushHeaders() {},
    write(value) {
      this.chunks.push(String(value));
      return true;
    },
    end(value) {
      if (value !== undefined) this.body += String(value);
      this.ended = true;
    },
    once() {},
  };
}

/** Build a minimal Node-like request, optionally with a JSON body. */
function request(url, method, body) {
  return {
    url,
    method,
    async *[Symbol.asyncIterator]() {
      if (body !== undefined) yield Buffer.from(JSON.stringify(body), 'utf8');
    },
    once() {},
  };
}

/** Parse SSE `data:` frames recorded in a response. */
function frames(res) {
  return res.chunks.join('').split('\n\n').flatMap((frame) => {
    const data = frame.split('\n').filter((line) => line.startsWith('data: '));
    return data.map((line) => JSON.parse(line.slice(6)));
  });
}

/**
 * Assert the Host-half contract.
 * @param context - `{ root, patchId, check }`.
 * @returns `{ identity }` — the Loader entry id.
 */
export async function probeHost({ root, patchId, check }) {
  const mod = await import(pathToFileURL(join(root, 'index.js')).href);
  const state = await import(pathToFileURL(join(root, 'state.js')).href);

  check('exports apply()', typeof mod.apply === 'function');
  check('entry identity equals patch id', mod.ENTRY_ID === patchId, `${mod.ENTRY_ID} vs ${patchId}`);
  check('service name is stable', mod.SERVICE_NAME === 'systemNotifications');
  check('API prefix is stable', mod.API_PREFIX === '/dsh-system-notification/api');
  check('exactly two fixed module ids', JSON.stringify(state.MODULE_IDS) === JSON.stringify(['replyComplete', 'awaitingAttention']));
  check('both built-in modules default to enabled', state.DEFAULT_MODULES.replyComplete === true && state.DEFAULT_MODULES.awaitingAttention === true);
  check('caller identity requires the four fields', (() => {
    const valid = mod.normalizeCallerInfo({ id: 'probe.caller', displayName: 'Probe', version: '1.0.0', description: 'Probe caller' });
    let missing = false;
    try { mod.normalizeCallerInfo({ id: 'probe.caller' }); } catch { missing = true; }
    return valid.id === 'probe.caller' && missing;
  })());

  const workspace = mkdtempSync(join(tmpdir(), 'dsh-system-notification-probe-'));
  const previousHome = process.env.DSH_HOME;
  process.env.DSH_HOME = workspace;
  try {
    const cleanups = [];
    const handlers = new Map();
    const injections = [];
    let service;
    let route;
    const owner = { principal: { kind: 'owner' } };
    const ctx = {
      logger: { warn() {} },
      fiber: { name: 'probe' },
      get(name) {
        if (name === 'sessionTitle') return { get: (session) => ({ title: session.probeTitle ?? 'Probe session' }) };
        return undefined;
      },
      provide(name, value) {
        if (name === 'systemNotifications') service = value;
        return () => {};
      },
      effect(fn) {
        const cleanup = fn();
        if (typeof cleanup === 'function') cleanups.push(cleanup);
        return cleanup;
      },
      on(name, handler, options) {
        handlers.set(name, { handler, options });
        return () => {};
      },
      inject(dependencies, callback) {
        injections.push(dependencies);
        const apiCtx = {
          effect(fn) {
            const cleanup = fn();
            if (typeof cleanup === 'function') cleanups.push(cleanup);
            return cleanup;
          },
          webServer: {
            register(definition) {
              route = definition;
              return () => {};
            },
          },
          connection: {
            admit() { return { peer: owner }; },
          },
        };
        callback(apiCtx);
      },
    };

    mod.apply(ctx);
    check('provides ctx.systemNotifications', service !== undefined && typeof service.registerCaller === 'function');
    check('injects the owner-only web server surface', injections.some((deps) => deps.includes('webServer') && deps.includes('connection') && deps.includes('connection:authentication')));
    check('registers the session completion observer', handlers.has('session/event'));
    check('prepends approval observer before the UI answerer', handlers.get('approval/request')?.options?.prepend === true);
    check('prepends question observer before the UI answerer', handlers.get('user-questions/request')?.options?.prepend === true);
    check('mounts one prefix route', route?.kind === 'prefix' && route?.path === mod.API_PREFIX && typeof route?.handler === 'function');

    if (route !== undefined && service !== undefined) {
      let res = response();
      await route.handler(request(mod.API_PREFIX + '/state', 'GET'), res, owner);
      let payload = JSON.parse(res.body);
      check('state reports both modules enabled', payload.ok === true && payload.result.modules.replyComplete === true && payload.result.modules.awaitingAttention === true);

      const caller = service.registerCaller({
        id: 'probe.caller',
        displayName: 'Probe caller',
        version: '1.2.3',
        description: 'Caller registered by the contract probe.',
      });
      res = response();
      await route.handler(request(mod.API_PREFIX + '/state', 'GET'), res, owner);
      payload = JSON.parse(res.body);
      check('caller info is exposed read-only in state', payload.result.callers.length === 1 && payload.result.callers[0].displayName === 'Probe caller');

      const beforeAnyClient = caller.notify({ title: 'No window' });
      check('notify without a connected page reports no-window', beforeAnyClient.ok === false && beforeAnyClient.reason === 'no-window');

      const stream = response();
      await route.handler(request(mod.API_PREFIX + '/events', 'GET'), stream, owner);
      check('event stream starts', stream.statusCode === 200 && stream.chunks.join('').includes(': connected'));

      const sent = caller.notify({ title: 'Probe title', body: 'Probe body' });
      let messages = frames(stream);
      check('public API notify reaches the event stream', sent.ok === true && messages.length === 1 && messages[0].kind === 'custom' && messages[0].title === 'Probe title' && messages[0].body === 'Probe body');

      const session = { header: {}, probeTitle: 'Probe session' };
      handlers.get('session/event').handler(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
      messages = frames(stream);
      check('completed turn produces a built-in replyComplete message', messages.length === 2 && messages[1].kind === 'replyComplete' && messages[1].sessionTitle === 'Probe session');

      const sentinel = { outcome: 'allowed-once' };
      const approvalResult = await handlers.get('approval/request').handler(
        { agent: { session } },
        async () => sentinel,
      );
      messages = frames(stream);
      check('approval request delegates to next and notifies', approvalResult === sentinel && messages.length === 3 && messages[2].kind === 'awaitingAttention' && messages[2].reason === 'approval');

      const questionResult = await handlers.get('user-questions/request').handler(
        { agent: { session } },
        async () => sentinel,
      );
      messages = frames(stream);
      check('question request delegates to next and notifies', questionResult === sentinel && messages.length === 4 && messages[3].kind === 'awaitingAttention' && messages[3].reason === 'question');

      res = response();
      await route.handler(request(mod.API_PREFIX + '/module', 'POST', { id: 'replyComplete', enabled: false }), res, owner);
      payload = JSON.parse(res.body);
      check('module toggle updates state and persists', payload.ok === true && payload.result.modules.replyComplete === false && readFileSync(join(workspace, 'dsh-system-notification', 'state.json'), 'utf8').includes('"replyComplete": false'));

      handlers.get('session/event').handler(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
      messages = frames(stream);
      check('disabled replyComplete module does not emit', messages.length === 4);

      res = response();
      await route.handler(request(mod.API_PREFIX + '/module', 'POST', { id: 'awaitingAttention', enabled: false }), res, owner);
      await handlers.get('approval/request').handler({ agent: { session } }, async () => sentinel);
      messages = frames(stream);
      check('disabled awaitingAttention module does not emit', messages.length === 4);

      const rejected = response();
      await route.handler(request(mod.API_PREFIX + '/module', 'POST', { id: 'custom-module', enabled: true }), rejected, owner);
      check('unknown modules are rejected', rejected.statusCode === 400);

      const forbidden = response();
      await route.handler(request(mod.API_PREFIX + '/state', 'GET'), forbidden, { principal: { kind: 'other' } });
      check('non-owner peers are rejected', forbidden.statusCode === 403);

      caller.dispose();
      res = response();
      await route.handler(request(mod.API_PREFIX + '/state', 'GET'), res, owner);
      payload = JSON.parse(res.body);
      check('disposed caller disappears from state', payload.result.callers.length === 0);
    }

    for (const cleanup of cleanups) {
      try { cleanup(); } catch { /* cleanup is best-effort in the probe */ }
    }
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    rmSync(workspace, { recursive: true, force: true });
  }

  return { identity: mod.ENTRY_ID };
}

runProbe(import.meta.url, probeHost);
