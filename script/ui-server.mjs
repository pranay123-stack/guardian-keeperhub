#!/usr/bin/env node
/**
 * Local dashboard server for the Guardian demo.
 *
 * Serves ui/index.html and proxies two read-only APIs so the browser never needs
 * CORS access or an API key:
 *
 *   GET /api/state   -> current collateral / debt / healthFactor / isInDanger + block
 *   GET /api/events  -> recent CollateralAdded / DebtIncreased / HealthCritical logs
 *
 * Read-only by construction: no private key is loaded, no write path exists, and
 * the Etherscan key stays server-side. Safe to run on camera.
 *
 * Usage:  node script/ui-server.mjs      then open http://localhost:8791
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.UI_PORT ?? 8791);

function loadEnv() {
  const path = join(ROOT, '.env');
  const out = {};
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return { ...out, ...process.env };
}

const env = loadEnv();
const RPC = env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const POSITION = env.POSITION_ADDRESS;
const ETHERSCAN_KEY = env.ETHERSCAN_API_KEY ?? '';
if (!POSITION) throw new Error('POSITION_ADDRESS not set in .env');

// Function selectors, taken from `cast sig` — not guessed.
//   cast sig 'healthFactor()' 'collateral()' 'debt()' 'isInDanger()'
const SEL = {
  healthFactor: '0x22841f01',
  collateral: '0xd8dfeb45',
  debt: '0x0dca59c1',
  isInDanger: '0x0efbe54e',
};

// Event topics.
const TOPIC = {
  CollateralAdded: '0x11f8990ac38271f23dea447d5728e9914fca7cea2edda43af6c43c415f8bc30b',
  DebtIncreased: '0xf3a2c404b3362c4238317c3dad1020c2e9e984ba8df38a4a1ff18d57e92a242a',
  HealthCritical: '0xd24d339c473f0ea8158ac5a6f1e71c24c61555e2a7ea52d0e296f4840319af73',
};

let rpcId = 0;
async function rpc(method, params) {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

const call = (data) => rpc('eth_call', [{ to: POSITION, data }, 'latest']);
const big = (hex) => BigInt(hex || '0x0').toString();

async function getState() {
  const [hf, col, debt, danger, blk] = await Promise.all([
    call(SEL.healthFactor),
    call(SEL.collateral),
    call(SEL.debt),
    call(SEL.isInDanger),
    rpc('eth_blockNumber', []),
  ]);
  return {
    healthFactor: big(hf),
    collateral: big(col),
    debt: big(debt),
    isInDanger: BigInt(danger || '0x0') === 1n,
    block: Number(BigInt(blk)),
    at: new Date().toISOString(),
    position: POSITION,
  };
}

/**
 * Logs come from Etherscan rather than eth_getLogs: the public Sepolia RPC
 * rejects archive range queries ("Archive requests require a personal token").
 */
async function getEvents() {
  if (!ETHERSCAN_KEY) return { events: [], note: 'ETHERSCAN_API_KEY not set — event feed disabled' };
  const out = [];
  for (const [name, topic] of Object.entries(TOPIC)) {
    const url = `https://api.etherscan.io/v2/api?chainid=11155111&module=logs&action=getLogs`
      + `&address=${POSITION}&topic0=${topic}&fromBlock=0&toBlock=latest&apikey=${ETHERSCAN_KEY}`;
    try {
      const r = await (await fetch(url)).json();
      if (!Array.isArray(r.result)) continue;
      for (const l of r.result) {
        const d = l.data.slice(2);
        const words = d.match(/.{1,64}/g) ?? [];
        out.push({
          name,
          block: Number(BigInt(l.blockNumber)),
          tx: l.transactionHash,
          // CollateralAdded(by indexed, amount, newHF) -> data = [amount, newHF]
          // DebtIncreased(amount, newHF)               -> data = [amount, newHF]
          // HealthCritical(healthFactor)               -> data = [healthFactor]
          amount: name === 'HealthCritical' ? null : (words[0] ? BigInt('0x' + words[0]).toString() : null),
          healthFactor: name === 'HealthCritical'
            ? (words[0] ? BigInt('0x' + words[0]).toString() : null)
            : (words[1] ? BigInt('0x' + words[1]).toString() : null),
          by: name === 'CollateralAdded' && l.topics[1] ? '0x' + l.topics[1].slice(26) : null,
        });
      }
    } catch { /* one feed failing shouldn't blank the board */ }
  }
  out.sort((a, b) => b.block - a.block);
  return { events: out.slice(0, 40) };
}

const send = (res, code, body, type = 'application/json') => {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};

createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (url.pathname === '/api/state') return send(res, 200, await getState());
    if (url.pathname === '/api/events') return send(res, 200, await getEvents());
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return send(res, 200, readFileSync(join(ROOT, 'ui/index.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 500, { error: e.message });
  }
}).listen(PORT, () => {
  console.log(`Guardian dashboard  ->  http://localhost:${PORT}`);
  console.log(`  position ${POSITION}`);
  console.log(`  rpc      ${RPC.replace(/\/\/.*@/, '//')}`);
  console.log(`  events   ${ETHERSCAN_KEY ? 'Etherscan (key loaded)' : 'DISABLED (no ETHERSCAN_API_KEY)'}`);
});
