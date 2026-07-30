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
 * Auth reuses the OAuth token that Claude Code already stored, so there is no
 * second credential to manage and nothing secret in this repo. Override with
 * KEEPERHUB_TOKEN to run in an environment Claude Code never touched.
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
import { readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MCP_URL = process.env.KEEPERHUB_MCP_URL ?? 'https://app.keeperhub.com/mcp';

function loadToken() {
  if (process.env.KEEPERHUB_TOKEN) return process.env.KEEPERHUB_TOKEN;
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
  const token = entry?.[1]?.accessToken;
  if (!token) {
    throw new Error('No KeeperHub OAuth token found. Run /mcp (or /keeperhub:login) and authenticate.');
  }
  const expiresAt = entry[1].expiresAt;
  if (expiresAt && Date.now() > expiresAt) {
    throw new Error(`KeeperHub token expired at ${new Date(expiresAt).toISOString()}. Re-authenticate via /mcp.`);
  }
  return token;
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
  const kh = new KeeperHub(loadToken());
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
