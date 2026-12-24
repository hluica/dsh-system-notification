/**
 * Plugin-owned state for the system-notification bundle.
 *
 * The only user-changeable state is which of the fixed built-in notification
 * features are enabled. It lives in the DSH data directory, not in the profile
 * configuration:
 *
 *     $DSH_HOME/dsh-system-notification/state.json
 *     (default: ~/.dsh/dsh-system-notification/state.json)
 *
 * The file is validated field by field. A missing file means "use defaults";
 * an unreadable file falls back to defaults and returns a diagnostic error so
 * the Host can log it without making the plugin unusable.
 *
 * Only Node builtins are imported; the package therefore has no dependency
 * tree. Writes are atomic (temporary file + rename).
 *
 * @module state
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/** Loader entry id and plugin-owned data directory name. */
export const ENTRY_ID = 'dsh-system-notification';

/** Environment variable that overrides the default DSH home. */
export const DSH_HOME_ENV = 'DSH_HOME';

/** JSON state format version. */
export const STATE_VERSION = 1;

/**
 * The fixed built-in modules. No runtime registration can add or remove one.
 * The ids are shared with the Client page and the notification builders.
 */
export const MODULE_IDS = Object.freeze(['replyComplete', 'awaitingAttention']);

/** Default enabled state for the built-in modules. */
export const DEFAULT_MODULES = Object.freeze({
  replyComplete: true,
  awaitingAttention: true,
});

/**
 * Expand a leading `~` and resolve the path.
 * @param value - path that may start with `~`.
 * @returns An absolute path.
 */
function expandHome(value) {
  if (value === '~') return homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir(), value.slice(2));
  return resolve(value);
}

/**
 * Resolve the DSH data root with the same precedence as dsh-home-paths:
 * explicit path, then `$DSH_HOME`, then `~/.dsh`. A blank value is unset.
 * @param env - environment mapping.
 * @returns An absolute DSH home.
 */
export function resolveDshHome(env = process.env) {
  const raw = typeof env?.[DSH_HOME_ENV] === 'string' ? env[DSH_HOME_ENV].trim() : '';
  return raw === '' ? join(homedir(), '.dsh') : expandHome(raw);
}

/**
 * Resolve the absolute state file path.
 * @param env - environment mapping.
 * @returns The state file path.
 */
export function resolveStatePath(env = process.env) {
  return join(resolveDshHome(env), ENTRY_ID, 'state.json');
}

/**
 * Copy the defaults into a fresh plain object.
 * @returns A mutable default module map.
 */
export function defaultModules() {
  return {
    replyComplete: DEFAULT_MODULES.replyComplete,
    awaitingAttention: DEFAULT_MODULES.awaitingAttention,
  };
}

/**
 * Validate a requested module map. Known ids must be booleans; missing ids
 * take the default; unknown ids are dropped (only the fixed built-ins exist).
 * @param raw - candidate value, for example from the state file.
 * @returns `{ modules, changed }` where `changed` says an invalid value was seen.
 */
export function normalizeModules(raw) {
  const modules = defaultModules();
  let changed = false;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { modules, changed: raw !== undefined };
  }
  for (const id of MODULE_IDS) {
    if (!(id in raw)) continue;
    if (typeof raw[id] === 'boolean') modules[id] = raw[id];
    else changed = true;
  }
  for (const id of Object.keys(raw)) {
    if (!MODULE_IDS.includes(id)) changed = true;
  }
  return { modules, changed };
}

/**
 * Read the module state. A missing file is normal and means defaults; other
 * failures are returned as text for a Host warning.
 * @param env - environment mapping.
 * @returns `{ modules, exists, error }`.
 */
export function readState(env = process.env) {
  let text;
  try {
    text = readFileSync(resolveStatePath(env), 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return { modules: defaultModules(), exists: false, error: null };
    }
    return {
      modules: defaultModules(),
      exists: false,
      error: `cannot read notification state: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { modules: defaultModules(), exists: true, error: 'notification state is not a JSON object' };
    }
    const normalized = normalizeModules(parsed.modules);
    return {
      modules: normalized.modules,
      exists: true,
      error: normalized.changed ? 'notification state contains invalid module values; invalid values were reset to defaults' : null,
    };
  } catch (error) {
    return {
      modules: defaultModules(),
      exists: true,
      error: `notification state is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/**
 * Atomically persist the module state.
 * @param modules - full module map (the fixed built-ins only).
 * @param env - environment mapping.
 * @returns `{ ok: true }` or `{ ok: false, error }`.
 */
export function writeState(modules, env = process.env) {
  const normalized = normalizeModules(modules).modules;
  const path = resolveStatePath(env);
  let temporary;
  try {
    mkdirSync(dirname(path), { recursive: true });
    temporary = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ version: STATE_VERSION, modules: normalized }, null, 2)}\n`, 'utf8');
    renameSync(temporary, path);
    return { ok: true, modules: normalized };
  } catch (error) {
    if (temporary !== undefined) {
      try {
        rmSync(temporary, { force: true });
      } catch {
        // Best-effort cleanup; the write error is the useful result.
      }
    }
    return {
      ok: false,
      error: `cannot write notification state: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
