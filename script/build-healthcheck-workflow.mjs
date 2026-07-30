#!/usr/bin/env node
/**
 * Emits workflows/healthcheck.workflow.json — Guardian's read-only "position
 * health check", published to the KeeperHub marketplace behind a tiny x402 price.
 *
 * This is the paid, agent-callable side of Guardian. Guardian itself protects one
 * position; this exposes the *diagnosis* as a service any other agent can buy per
 * call: give it a MockLendingPosition address, get back the health factor, whether
 * the position is in danger, and how much collateral would restore it.
 *
 * Read-only by design. It reads state and spends no gas, which is what makes a
 * few-cents-per-call price honest.
 *
 * Usage: node script/build-healthcheck-workflow.mjs
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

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
const DEFAULT_POSITION = env.POSITION_ADDRESS;
if (!DEFAULT_POSITION) throw new Error('POSITION_ADDRESS not set (.env)');

const CHAIN_ID = '11155111';
const ABI = JSON.stringify(JSON.parse(readFileSync(join(ROOT, 'abi/MockLendingPosition.json'), 'utf8')));

const N = {
  trigger: { id: 'trigger-1', label: 'Trigger' },
  hf: { id: 'step-1', label: 'Read Health Factor' },
  danger: { id: 'step-2', label: 'Read In Danger' },
  collateral: { id: 'step-3', label: 'Read Collateral' },
  debt: { id: 'step-4', label: 'Read Debt' },
};

const ref = (n, field) => `{{@${n.id}:${n.label}.${field}}}`;

// Caller-supplied position address. Trigger inputs land at the TOP LEVEL of the
// trigger output (no `body`/`data` wrapper) and must be referenced via the
// trigger node's real id — not a bare `trigger` alias.
const POSITION_INPUT = ref(N.trigger, 'positionAddress');

const readNode = (n, fn, x) => ({
  id: n.id,
  type: 'action',
  position: { x, y: 0 },
  data: {
    type: 'action',
    label: n.label,
    description: `Read ${fn}() from the caller-supplied position.`,
    status: 'idle',
    config: {
      actionType: 'web3/read-contract',
      network: CHAIN_ID,          // NOT chainId — see docs/ONBOARDING_FRICTION.md #3
      contractAddress: POSITION_INPUT,
      abi: ABI,
      abiFunction: fn,
      functionArgs: '[]',
    },
  },
});

const nodes = [
  {
    id: N.trigger.id,
    type: 'trigger',
    position: { x: 0, y: 0 },
    data: {
      type: 'trigger',
      label: N.trigger.label,
      description: 'Invoked by an external agent via call_workflow.',
      status: 'idle',
      config: { triggerType: 'Manual' },
    },
  },
  readNode(N.hf, 'healthFactor', 260),
  readNode(N.danger, 'isInDanger', 520),
  readNode(N.collateral, 'collateral', 780),
  readNode(N.debt, 'debt', 1040),
];

const edges = [
  { id: 'e-trigger-1-step-1', source: N.trigger.id, target: N.hf.id },
  { id: 'e-step-1-step-2', source: N.hf.id, target: N.danger.id },
  { id: 'e-step-2-step-3', source: N.danger.id, target: N.collateral.id },
  { id: 'e-step-3-step-4', source: N.collateral.id, target: N.debt.id },
];

const workflow = {
  name: 'Position Health Check',
  description:
    'Read-only liquidation-risk check for a MockLendingPosition on Sepolia. Returns the ' +
    'current health factor, whether the position is inside the 1.2e18 danger band, and the ' +
    'raw collateral and debt figures. Spends no gas.',
  nodes,
  edges,
  enabled: false,
};

// Declared for the marketplace listing. inputSchema is what other agents read to
// learn how to call this; outputMapping is what they get back.
const listing = {
  slug: 'position-health-check',
  category: 'defi',
  chain: CHAIN_ID,
  workflowType: 'read',
  priceUsdcPerCall: '0.02',
  inputSchema: {
    type: 'object',
    properties: {
      positionAddress: {
        type: 'string',
        description: 'Address of the MockLendingPosition to inspect on Sepolia (0x...).',
        default: DEFAULT_POSITION,
      },
    },
    required: ['positionAddress'],
  },
  outputMapping: {
    healthFactor: ref(N.hf, 'result'),
    isInDanger: ref(N.danger, 'result'),
    collateral: ref(N.collateral, 'result'),
    debt: ref(N.debt, 'result'),
  },
};

writeFileSync(join(ROOT, 'workflows/healthcheck.workflow.json'), JSON.stringify(workflow, null, 2) + '\n');
writeFileSync(join(ROOT, 'workflows/healthcheck.listing.json'), JSON.stringify(listing, null, 2) + '\n');
console.log('wrote workflows/healthcheck.workflow.json');
console.log('wrote workflows/healthcheck.listing.json');
console.log(`  slug  : ${listing.slug}`);
console.log(`  price : $${listing.priceUsdcPerCall} USDC / call`);
console.log(`  nodes : ${nodes.length}`);
