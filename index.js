/**
 * Host half of dsh-system-notification.
 *
 * It owns three small things:
 *
 * - the fixed built-in notification modules and their persisted enabled state;
 * - the public Host-plugin API (`ctx.systemNotifications`) and its caller
 *   registry, whose caller-supplied identity is shown read-only in settings;
 * - an owner-only HTTP surface used by the Client half: state, module toggles,
 *   and the Server-Sent Events stream carrying notification requests.
 *
 * The actual system notification is created by the Client half with the
 * Web Notifications API. This Host process never touches Electron: DSH runs
 * Host plugins in a Node-mode child, where the Electron notification module
 * is unavailable. The Client is the only supported delivery point.
 *
 * @module index
 */

import { randomUUID } from 'node:crypto';

import {
  ENTRY_ID as STATE_ENTRY_ID,
  MODULE_IDS,
  readState,
  writeState,
} from './state.js';

/** Stable Loader identity; equals the bundle patch id. */
export const ENTRY_ID = STATE_ENTRY_ID;

/** Cordis service name offered to other DSH Host plugins. */
export const SERVICE_NAME = 'systemNotifications';

/** Owner-only API prefix shared by Host and Client halves. */
export const API_PREFIX = '/dsh-system-notification/api';

/** Longest accepted notification title, in UTF-16 code units. */
export const MAX_TITLE_LENGTH = 200;

/** Longest accepted notification body, in UTF-16 code units. */
export const MAX_BODY_LENGTH = 2000;

/** Caller-info field length limits. */
export const CALLER_FIELD_LIMITS = Object.freeze({
  id: 160,
  displayName: 120,
  version: 64,
  description: 500,
});

/** Largest JSON request body accepted by the settings route. */
const MAX_JSON_BODY_BYTES = 32 * 1024;

/**
 * Read a required, trimmed, bounded string.
 * @param value - candidate value.
 * @param field - field name for diagnostics.
 * @param max - maximum UTF-16 length.
 * @returns The normalized string.
 */
function readRequiredText(value, field, max) {
  if (typeof value !== 'string') throw new TypeError(`${field} must be a string`);
  const text = value.trim();
  if (text === '') throw new TypeError(`${field} must not be empty`);
  if (text.length > max) throw new TypeError(`${field} must be at most ${max} characters`);
  return text;
}

/**
 * Validate and normalize a notification title/body payload.
 * @param input - caller-provided payload.
 * @returns `{ title, body }`, both trimmed strings; body defaults to ''.
 */
export function normalizeNotification(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('notification must be an object');
  }
  const title = readRequiredText(input.title, 'title', MAX_TITLE_LENGTH);
  let body = '';
  if (input.body !== undefined && input.body !== null) {
    if (typeof input.body !== 'string') throw new TypeError('body must be a string');
    body = input.body.trim();
    if (body.length > MAX_BODY_LENGTH) throw new TypeError(`body must be at most ${MAX_BODY_LENGTH} characters`);
  }
  return { title, body };
}

/**
 * Validate caller registration information. Callers are not authenticated by
 * Cordis service dispatch; these fields remain caller-supplied and are shown
 * as such in the settings page.
 * @param input - caller-provided identity.
 * @returns A frozen identity object with exactly the four accepted fields.
 */
export function normalizeCallerInfo(input) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('caller info must be an object');
  }
  const info = {
    id: readRequiredText(input.id, 'id', CALLER_FIELD_LIMITS.id),
    displayName: readRequiredText(input.displayName, 'displayName', CALLER_FIELD_LIMITS.displayName),
    version: readRequiredText(input.version, 'version', CALLER_FIELD_LIMITS.version),
    description: readRequiredText(input.description, 'description', CALLER_FIELD_LIMITS.description),
  };
  if (/\s/u.test(info.id)) throw new TypeError('id must not contain whitespace');
  return Object.freeze(info);
}

/**
 * Whether a session is a delegated subagent rather than a user-facing session.
 * @param session - Session-like object with a header.
 * @returns True for subagent sessions.
 */
export function isSubagentSession(session) {
  const header = session?.header;
  if (header?.origin === 'subagent') return true;
  return typeof header?.delegationDepth === 'number' && header.delegationDepth > 0;
}

/**
 * Send a JSON response without throwing into the route handler.
 * @param res - Node response object.
 * @param status - HTTP status.
 * @param payload - JSON-serializable payload.
 */
function sendJson(res, status, payload) {
  try {
    res.statusCode = status;
    res.setHeader?.('Content-Type', 'application/json; charset=utf-8');
    res.setHeader?.('Cache-Control', 'no-store');
    res.end?.(JSON.stringify(payload));
  } catch {
    // A disconnected browser must not affect plugin lifecycle.
  }
}

/**
 * Admit only the owner principal for this plugin's routes.
 * DSH 0.3 hands the already-admitted peer to a Web route. The connection
 * fallback keeps carriers without a Web-server peer working.
 * @param ctx - Host context with `connection`.
 * @param req - Node request.
 * @param peer - Peer admitted by the Web server, when present.
 * @returns `{ ok: true }` or an HTTP rejection status.
 */
function admitOwner(ctx, req, peer) {
  if (peer !== undefined) {
    return peer.principal?.kind === 'owner' ? { ok: true } : { ok: false, status: 403 };
  }
  try {
    const admission = ctx.connection.admit(req);
    if (admission !== null && typeof admission === 'object' && 'rejection' in admission) {
      return { ok: false, status: admission.rejection === 401 ? 401 : 403 };
    }
    if (admission?.peer?.principal?.kind !== 'owner') return { ok: false, status: 403 };
    return { ok: true };
  } catch {
    return { ok: false, status: 401 };
  }
}

/**
 * Read one JSON object body.
 * @param req - Node request.
 * @returns The parsed object; `{}` for an empty body.
 */
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
    size += buffer.length;
    if (size > MAX_JSON_BODY_BYTES) throw new Error('request body is too large');
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  const parsed = JSON.parse(text);
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('request body must be a JSON object');
  }
  return parsed;
}

/**
 * Log a Host-side warning without failing activation or a request.
 * @param ctx - Host context.
 * @param message - diagnostic text.
 */
function warn(ctx, message) {
  try {
    ctx.logger?.warn?.(`system-notification: ${message}`);
  } catch {
    // Logging must never affect the notification path.
  }
}

/**
 * Mount the Host half.
 * @param ctx - Host plugin context.
 */
export function apply(ctx) {
  const initial = readState();
  if (initial.error !== null) warn(ctx, initial.error);
  let modules = initial.modules;

  /**
   * Currently registered public-API callers, keyed by caller id.
   * @type {Map<string, { info: object, record: object, active: boolean }>}
   */
  const callers = new Map();

  /**
   * Connected Server-Sent Events responses.
   * @type {Set<object>}
   */
  const subscribers = new Set();
  let stopped = false;

  const currentState = () => ({
    modules: {
      replyComplete: modules.replyComplete,
      awaitingAttention: modules.awaitingAttention,
    },
    callers: [...callers.values()].map((entry) => ({ ...entry.info })),
  });

  /**
   * Push one notification request to every connected DSH page.
   * @param message - complete message object; title/body must already be set.
   * @returns Number of responses that accepted the write.
   */
  function publish(message) {
    if (stopped || subscribers.size === 0) return 0;
    const frame = `data: ${JSON.stringify(message)}\n\n`;
    let recipients = 0;
    for (const res of [...subscribers]) {
      try {
        res.write(frame);
        recipients += 1;
      } catch {
        subscribers.delete(res);
      }
    }
    return recipients;
  }

  /**
   * Title of a session for notification body text. Missing title is fine.
   * @param session - Session-like object.
   * @returns The title or null.
   */
  function titleOf(session) {
    try {
      const title = ctx.get('sessionTitle')?.get(session)?.title;
      return typeof title === 'string' && title.trim() !== '' ? title.trim() : null;
    } catch {
      return null;
    }
  }

  /**
   * Publish one fixed built-in notification.
   * @param kind - Module kind: replyComplete or awaitingAttention.
   * @param fields - Additional fields for the Client message builder.
   * @returns Whether any connected page accepted the message.
   */
  function publishBuiltin(kind, fields) {
    if (!MODULE_IDS.includes(kind)) return false;
    if (modules[kind] !== true) return false;
    return publish({ type: 'show', id: randomUUID(), kind, ...fields }) > 0;
  }

  // --- Public Host-plugin API -------------------------------------------------

  const service = {
    /**
     * Register a plugin as a notification caller.
     *
     * The returned handle is the caller's send capability. Registering another
     * caller with the same id replaces the previous entry and makes the old
     * handle inactive. Callers should dispose their handle from `ctx.effect`.
     *
     * @param rawInfo - `{ id, displayName, version, description }`.
     * @returns `{ info, notify(input), dispose() }`.
     */
    registerCaller(rawInfo) {
      const info = normalizeCallerInfo(rawInfo);

      const previous = callers.get(info.id);
      if (previous !== undefined) previous.active = false;

      const record = { info, active: true };
      callers.set(info.id, record);

      return {
        info,
        notify: (input) => {
          if (!record.active) return { ok: false, reason: 'superseded' };
          if (stopped) return { ok: false, reason: 'stopped' };
          const message = normalizeNotification(input);
          const recipients = publish({ type: 'show', id: randomUUID(), kind: 'custom', title: message.title, body: message.body });
          return recipients === 0
            ? { ok: false, reason: 'no-window' }
            : { ok: true, recipients };
        },
        dispose: () => {
          if (!record.active) return false;
          record.active = false;
          if (callers.get(info.id) === record) callers.delete(info.id);
          return true;
        },
      };
    },
  };

  // `ctx.provide` registers a fiber effect and removes the service on unload.
  ctx.provide(SERVICE_NAME, service);

  ctx.effect(() => () => {
    stopped = true;
    for (const res of subscribers) {
      try {
        res.end();
      } catch {
        // Already closed.
      }
    }
    subscribers.clear();
  }, 'system-notification: close SSE clients');

  // --- Built-in modules ------------------------------------------------------

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return;
    if (event.data?.reason?.kind !== 'completed') return;
    if (isSubagentSession(session)) return;
    try {
      publishBuiltin('replyComplete', { sessionTitle: titleOf(session) });
    } catch (error) {
      warn(ctx, `cannot publish reply-complete notification: ${error instanceof Error ? error.message : String(error)}`);
    }
  });

  /**
   * Build a prepended waterfall observer for one interactive pause.
   * It never owns the decision: it announces the pause and delegates to next.
   * @param reason - 'approval' or 'question'.
   * @returns A Cordis waterfall listener.
   */
  function attentionListener(reason) {
    return (request, next) => {
      try {
        if (modules.awaitingAttention === true) {
          const session = request?.agent?.session;
          publishBuiltin('awaitingAttention', {
            reason,
            sessionTitle: session === undefined ? null : titleOf(session),
          });
        }
      } catch (error) {
        warn(ctx, `cannot publish attention notification: ${error instanceof Error ? error.message : String(error)}`);
      }
      return next();
    };
  }

  // Prepend: the DSH UI answerers are waterfall listeners that may claim the
  // request without calling next, so an appended observer would never see it.
  ctx.on('approval/request', attentionListener('approval'), { prepend: true });
  ctx.on('user-questions/request', attentionListener('question'), { prepend: true });

  // --- Owner-only HTTP surface ----------------------------------------------

  /**
   * Handle one API request.
   * @param apiCtx - injected Host context.
   * @param req - Node request.
   * @param res - Node response.
   * @param peer - admitted Web-server peer.
   */
  async function serveApi(apiCtx, req, res, peer) {
    let url;
    try {
      url = new URL(req.url ?? '/', 'http://localhost');
    } catch {
      sendJson(res, 400, { ok: false, error: 'invalid url' });
      return;
    }
    if (!url.pathname.startsWith(API_PREFIX)) {
      sendJson(res, 404, { ok: false, error: 'not found' });
      return;
    }
    const admission = admitOwner(apiCtx, req, peer);
    if (!admission.ok) {
      sendJson(res, admission.status, { ok: false, error: 'unauthorized' });
      return;
    }
    const route = url.pathname.slice(API_PREFIX.length) || '/';

    if (route === '/state' && req.method === 'GET') {
      sendJson(res, 200, { ok: true, result: currentState() });
      return;
    }

    if (route === '/module' && req.method === 'POST') {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error instanceof Error ? error.message : String(error) });
        return;
      }
      if (typeof body.id !== 'string' || !MODULE_IDS.includes(body.id) || typeof body.enabled !== 'boolean') {
        sendJson(res, 400, { ok: false, error: 'unknown module or invalid enabled value' });
        return;
      }
      const next = { ...modules, [body.id]: body.enabled };
      const written = writeState(next);
      if (!written.ok) {
        sendJson(res, 500, { ok: false, error: written.error });
        return;
      }
      modules = written.modules;
      sendJson(res, 200, { ok: true, result: currentState() });
      return;
    }

    if (route === '/events' && req.method === 'GET') {
      if (stopped) {
        sendJson(res, 503, { ok: false, error: 'plugin stopping' });
        return;
      }
      res.statusCode = 200;
      res.setHeader?.('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader?.('Cache-Control', 'no-cache, no-transform');
      res.setHeader?.('Connection', 'keep-alive');
      res.setHeader?.('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      res.write?.('retry: 2000\n\n');
      res.write?.(': connected\n\n');
      subscribers.add(res);

      let cleaned = false;
      const heartbeat = setInterval(() => {
        try {
          res.write?.(': keepalive\n\n');
        } catch {
          cleanup();
        }
      }, 20000);
      heartbeat.unref?.();
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        clearInterval(heartbeat);
        subscribers.delete(res);
      };
      req.once?.('close', cleanup);
      res.once?.('close', cleanup);
      req.once?.('error', cleanup);
      res.once?.('error', cleanup);
      return;
    }

    const known = route === '/state' || route === '/module' || route === '/events';
    sendJson(res, known ? 405 : 404, { ok: false, error: known ? 'method not allowed' : 'not found' });
  }

  ctx.inject(['webServer', 'connection', 'connection.authentication'], (apiCtx) => {
    apiCtx.effect(() => apiCtx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: (req, res, peer) => serveApi(apiCtx, req, res, peer).catch((error) => {
        try {
          if (!res.headersSent) {
            sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
          } else {
            res.end();
          }
        } catch {
          // A disconnected browser must not affect plugin lifecycle.
        }
      }),
    }), 'system-notification: owner-only API and event stream');
  });
}
