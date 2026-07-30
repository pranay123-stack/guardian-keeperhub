#!/usr/bin/env node
/**
 * Minimal KeeperHub MCP client over streamable HTTP.
 *
 * Exists for two reasons:
 *   1. Scripted, reproducible access to KeeperHub from CI or a plain shell —
 *      no editor and no interactive MCP client required.
 *   2. It powers script/render-audit.mjs, which renders Guardian's audit trail
 *      straight from get_execution.
 *
 * Auth bootstraps from the OAuth token Claude Code already stored, then maintains
 * its own rotating token in ~/.keeperhub/kh-cli-token.json — KeeperHub rotates
 * refresh tokens, so refreshing against Claude's copy would invalidate it. Nothing
 * secret lives in this repo. Override with KEEPERHUB_TOKEN for a clean environment.
 *
 * Usage:
 *   node script/kh.mjs list-tools
 *   node script/kh.mjs call <tool_name> '<json-args>'
 *
 * Examples:
 *   node script/kh.mjs call get_wallet_integration '{}'
 *   node script/kh.mjs call list_action_schemas '{}'
 *   node script/kh.mjs call get_execution '{"executionId":"..."}'
 */
import { readFileSync, writeFileSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const MCP_URL = process.env.KEEPERHUB_MCP_URL ?? 'https://app.keeperhub.com/mcp';

const TOKEN_ENDPOINT = process.env.KEEPERHUB_TOKEN_ENDPOINT ?? 'https://app.keeperhub.com/api/oauth/token';

function readStoredEntry() {
  const path = join(homedir(), '.claude', '.credentials.json');
  let creds;
  try {
    creds = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    throw new Error(
      `Could not read ${path}. Set KEEPERHUB_TOKEN=<token> instead, or authenticate ` +
      `with: claude mcp add --scope user --transport http keeperhub ${MCP_URL}`,
    );
  }
  const entry = Object.entries(creds.mcpOAuth ?? {}).find(([k]) => /keeperhub/i.test(k));
  if (!entry) {
    throw new Error('No KeeperHub OAuth entry found. Run /mcp (or /keeperhub:login) and authenticate.');
  }
  return entry[1];
}

// Our own token cache, deliberately NOT ~/.claude/.credentials.json.
//
// Two reasons this file exists:
//   1. That file holds the user's Claude credentials; a scripted tool has no
//      business rewriting it.
//   2. KeeperHub ROTATES refresh tokens — each refresh consumes the old one and
//      issues a replacement. So refreshing "read-only" against Claude's copy
//      silently invalidates it and breaks Claude Code's own MCP connection. We
//      therefore bootstrap from Claude's credentials ONCE, then maintain our own
//      access/refresh pair here and never touch theirs again.
const CACHE_PATH = join(homedir(), '.keeperhub', 'kh-cli-token.json');

function readCache() {
  try {
    return JSON.parse(readFileSync(CACHE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function writeCache(tok) {
  try {
    mkdirSync(dirname(CACHE_PATH), { recursive: true });
    writeFileSync(CACHE_PATH, JSON.stringify(tok, null, 2) + '\n', { mode: 0o600 });
  } catch (e) {
    // Non-fatal: we still have a usable in-memory token for this run.
    console.error(`WARN: could not persist token cache (${e.message})`);
  }
}

const isFresh = (t) => t?.accessToken && t.expiresAt && Date.now() < Number(t.expiresAt) - 30_000;

/** Exchange a refresh token for a new pair. The response's refresh token replaces the old one. */
async function refreshAccessToken(refreshToken, clientId) {
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      ...(clientId ? { client_id: clientId } : {}),
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`token refresh rejected (HTTP ${res.status}): ${text.slice(0, 200)}`);
  }
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`token refresh returned non-JSON: ${text.slice(0, 160)}`); }
  if (!json.access_token) throw new Error(`token refresh returned no access_token: ${text.slice(0, 160)}`);
  return {
    accessToken: json.access_token,
    // Rotation: keep the NEW refresh token, falling back to the old one if the
    // server did not rotate.
    refreshToken: json.refresh_token ?? refreshToken,
    expiresAt: Date.now() + (Number(json.expires_in ?? 3600) * 1000),
    clientId,
  };
}

const REAUTH_HINT =
  'Re-authenticate once: run `claude` then `/mcp` -> keeperhub -> Authenticate ' +
  '(or `/keeperhub:login`). This CLI then keeps its own rotating token in ' +
  `${CACHE_PATH} and will not disturb Claude Code's credentials again.`;

/** Returns a usable access token, refreshing and persisting transparently. */
async function loadToken() {
  if (process.env.KEEPERHUB_TOKEN) return process.env.KEEPERHUB_TOKEN;

  // 1. Our cache, still valid.
  const cached = readCache();
  if (isFresh(cached)) return cached.accessToken;

  // 2. Our cache, expired but refreshable.
  if (cached?.refreshToken) {
    try {
      const tok = await refreshAccessToken(cached.refreshToken, cached.clientId);
      writeCache(tok);
      return tok.accessToken;
    } catch (e) {
      console.error(`WARN: cached refresh failed (${e.message}); falling back to Claude Code credentials.`);
    }
  }

  // 3. Bootstrap from Claude Code's stored credentials.
  const entry = readStoredEntry();
  if (!entry.accessToken && !entry.refreshToken) {
    throw new Error(`KeeperHub OAuth entry holds no tokens — a failed exchange. ${REAUTH_HINT}`);
  }
  if (isFresh({ accessToken: entry.accessToken, expiresAt: entry.expiresAt })) {
    // Adopt it without refreshing, so their refresh token stays unconsumed.
    writeCache({
      accessToken: entry.accessToken,
      refreshToken: entry.refreshToken,
      expiresAt: Number(entry.expiresAt),
      clientId: entry.clientId,
    });
    return entry.accessToken;
  }
  if (!entry.refreshToken) {
    throw new Error(`KeeperHub access token expired and no refresh token available. ${REAUTH_HINT}`);
  }
  try {
    const tok = await refreshAccessToken(entry.refreshToken, entry.clientId);
    writeCache(tok);
    return tok.accessToken;
  } catch (e) {
    throw new Error(`${e.message}\n${REAUTH_HINT}`);
  }
}

/** The server may answer either application/json or an SSE stream; accept both. */
function parseBody(text, contentType) {
  if (!text) return null;
  if (contentType.includes('text/event-stream')) {
    // Take the last `data:` payload that parses as JSON-RPC.
    const payloads = text
      .split(/\r?\n/)
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).trim())
      .filter(Boolean);
    for (const p of payloads.reverse()) {
      try {
        return JSON.parse(p);
      } catch { /* keep looking */ }
    }
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text };
  }
}

class KeeperHub {
  #token;
  #sessionId = null;

  constructor(token) {
    this.#token = token;
  }

  async #post(payload) {
    const headers = {
      Authorization: `Bearer ${this.#token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.#sessionId) headers['Mcp-Session-Id'] = this.#sessionId;

    const res = await fetch(MCP_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });

    const sid = res.headers.get('mcp-session-id');
    if (sid) this.#sessionId = sid;

    if (res.status === 401) {
      throw new Error('401 Unauthorized — KeeperHub token rejected. Re-authenticate via /mcp.');
    }
    const text = await res.text();
    const body = parseBody(text, res.headers.get('content-type') ?? '');
    if (!res.ok && !body) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
    return body;
  }

  /**
   * initialize -> notifications/initialized -> ready.
   * The server rejects tools/* before the notification, and requires these
   * strictly sequential rather than parallel.
   */
  async connect() {
    const init = await this.#post({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'guardian-kh-client', version: '1.0.0' },
      },
    });
    if (init?.error) throw new Error(`initialize failed: ${JSON.stringify(init.error)}`);
    await this.#post({ jsonrpc: '2.0', method: 'notifications/initialized' });
    return init?.result;
  }

  async listTools() {
    const r = await this.#post({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    if (r?.error) throw new Error(`tools/list failed: ${JSON.stringify(r.error)}`);
    return r?.result?.tools ?? [];
  }

  async call(name, args = {}) {
    const r = await this.#post({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name, arguments: args },
    });
    if (r?.error) throw new Error(`${name} failed: ${JSON.stringify(r.error)}`);
    return unwrap(r?.result);
  }
}

/** MCP wraps results as content[]; unwrap text parts and JSON-parse when possible. */
function unwrap(result) {
  if (!result) return result;
  const parts = result.content;
  if (!Array.isArray(parts)) return result;
  const texts = parts.filter((p) => p?.type === 'text').map((p) => p.text);
  if (texts.length === 0) return result;
  const joined = texts.join('\n');
  try {
    return JSON.parse(joined);
  } catch {
    return joined;
  }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const kh = new KeeperHub(await loadToken());
  await kh.connect();

  if (cmd === 'list-tools') {
    const tools = await kh.listTools();
    for (const t of tools) console.log(t.name);
    console.error(`\n(${tools.length} tools)`);
    return;
  }

  if (cmd === 'describe') {
    const tools = await kh.listTools();
    const want = new Set(rest);
    for (const t of tools) {
      if (want.size && !want.has(t.name)) continue;
      console.log(JSON.stringify({ name: t.name, description: t.description, inputSchema: t.inputSchema }, null, 2));
    }
    return;
  }

  if (cmd === 'call') {
    const [name, json] = rest;
    if (!name) throw new Error('usage: kh.mjs call <tool> \'<json-args>\'');
    const args = json ? JSON.parse(json) : {};
    console.log(JSON.stringify(await kh.call(name, args), null, 2));
    return;
  }

  console.error('usage: kh.mjs list-tools | describe [tool...] | call <tool> \'<json>\'');
  process.exit(2);
}

// Only act as a CLI when run directly — this module is also imported by
// render-audit.mjs, which must not trigger the argv parsing above.
const isEntry = process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
if (isEntry) {
  main().catch((e) => {
    console.error(`ERROR: ${e.message}`);
    process.exit(1);
  });
}

export { KeeperHub, loadToken };
