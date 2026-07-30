#!/usr/bin/env node
/**
 * Emits workflows/guardian.workflow.json — the Guardian workflow definition.
 *
 * Kept as a generator rather than hand-written JSON so the contract address and
 * ABI come from one source of truth (.env + abi/), and so the numeric thresholds
 * are computed instead of typed. A mistyped threshold here means Guardian either
 * never fires or spends money when it shouldn't.
 *
 * Usage: node script/build-workflow.mjs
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
const POSITION = env.POSITION_ADDRESS;
if (!POSITION) throw new Error('POSITION_ADDRESS not set (.env)');

const WALLET_INTEGRATION_ID = env.KEEPERHUB_WALLET_INTEGRATION_ID ?? 'mmv58zm9s49rt4auwj1w5';
const NOTIFY_EMAIL = env.NOTIFY_EMAIL ?? 'pranaygaurav4555@gmail.com';


const CHAIN_ID = '11155111';
const DANGER_THRESHOLD = (12n * 10n ** 17n).toString();   // 1.2e18
const RESCUE_AMOUNT = (700n * 10n ** 18n).toString();     // 700e18

const ABI = JSON.stringify(JSON.parse(readFileSync(join(ROOT, 'abi/MockLendingPosition.json'), 'utf8')));

// Node ids and labels are referenced inside templates, so define them once.
const N = {
  eventTrigger: { id: 'trigger-1', label: 'HealthCritical Event' },
  scheduleTrigger: { id: 'trigger-2', label: 'Backstop Poll' },
  read: { id: 'step-1', label: 'Read Health Factor' },
  cond: { id: 'step-2', label: 'Condition' },
  write: { id: 'step-3', label: 'Add Collateral' },
  readAfter: { id: 'step-4', label: 'Read Health Factor After' },
  receipt: { id: 'step-5', label: 'Confirm Transaction' },
  notify: { id: 'step-6', label: 'Notify Rescue' },
};

const ref = (n, field) => `{{@${n.id}:${n.label}.${field}}}`;

const HF_BEFORE = ref(N.read, 'result');
const HF_AFTER = ref(N.readAfter, 'result');
const TX_HASH = ref(N.write, 'transactionHash');
const TX_BLOCK = ref(N.receipt, 'blockNumber');
const TX_LINK = ref(N.receipt, 'transactionLink');

const nodes = [
  // --- Primary trigger: react in the same block range as the risk appearing.
  {
    id: N.eventTrigger.id,
    type: 'trigger',
    position: { x: 0, y: -120 },
    data: {
      type: 'trigger',
      label: N.eventTrigger.label,
      description: 'Fires when MockLendingPosition emits HealthCritical.',
      status: 'idle',
      config: {
        triggerType: 'Event',
        // `network`, not `chainId` — see the note on the read node below.
        network: CHAIN_ID,
        contractAddress: POSITION,
        contractABI: ABI,
        eventName: 'HealthCritical',
      },
    },
  },
  // --- Backstop trigger: catches breaches whose event was missed or never emitted.
  {
    id: N.scheduleTrigger.id,
    type: 'trigger',
    position: { x: 0, y: 120 },
    data: {
      type: 'trigger',
      label: N.scheduleTrigger.label,
      description: 'Polls every 5 minutes in case an event is missed (reorg, indexer lag, silent decay).',
      status: 'idle',
      config: {
        triggerType: 'Schedule',
        scheduleCron: '*/5 * * * *',
        scheduleTimezone: 'UTC',
      },
    },
  },
  // --- Read fresh state. The event carries a health factor, but Guardian does
  //     not trust it as the basis for spending money; the contract is truth.
  {
    id: N.read.id,
    type: 'action',
    position: { x: 260, y: 0 },
    data: {
      type: 'action',
      label: N.read.label,
      description: 'Re-read healthFactor() from the contract. Makes the run idempotent under duplicate or reorged events.',
      status: 'idle',
      config: {
        actionType: 'web3/read-contract',
        // NOTE: action nodes require `network`, NOT `chainId` — the reverse of what
        // list_action_schemas' own tips claim ("chainId is the canonical field...
        // network is a deprecated alias"). The validator rejects chainId outright
        // here. Trigger nodes do accept chainId. See docs/ONBOARDING_FRICTION.md.
        network: CHAIN_ID,
        contractAddress: POSITION,
        abi: ABI,
        abiFunction: 'healthFactor',
        functionArgs: '[]',
      },
    },
  },
  {
    id: N.cond.id,
    type: 'action',
    position: { x: 520, y: 0 },
    data: {
      type: 'action',
      label: N.cond.label,
      description: `Act only when healthFactor < ${DANGER_THRESHOLD} (1.2e18).`,
      status: 'idle',
      config: {
        actionType: 'Condition',
        condition: `${HF_BEFORE} < ${DANGER_THRESHOLD}`,
        group: {
          id: 'group-danger',
          logic: 'AND',
          rules: [
            {
              id: 'rule-hf-below-danger',
              leftOperand: HF_BEFORE,
              operator: '<',
              rightOperand: DANGER_THRESHOLD,
            },
          ],
        },
      },
    },
  },
  // --- THE PROTECTIVE ACTION. This is the transaction that must land onchain.
  {
    id: N.write.id,
    type: 'action',
    position: { x: 800, y: -80 },
    data: {
      type: 'action',
      label: N.write.label,
      description: `Rescue the position by adding ${RESCUE_AMOUNT} (700e18) collateral.`,
      status: 'idle',
      config: {
        actionType: 'web3/write-contract',
        // NOTE: action nodes require `network`, NOT `chainId` — the reverse of what
        // list_action_schemas' own tips claim ("chainId is the canonical field...
        // network is a deprecated alias"). The validator rejects chainId outright
        // here. Trigger nodes do accept chainId. See docs/ONBOARDING_FRICTION.md.
        network: CHAIN_ID,
        contractAddress: POSITION,
        abi: ABI,
        abiFunction: 'addCollateral',
        functionArgs: JSON.stringify([RESCUE_AMOUNT]),
        integrationId: WALLET_INTEGRATION_ID,
      },
    },
  },
  {
    id: N.readAfter.id,
    type: 'action',
    position: { x: 1060, y: -80 },
    data: {
      type: 'action',
      label: N.readAfter.label,
      description: 'Confirm recovery by reading healthFactor() again after the write.',
      status: 'idle',
      config: {
        actionType: 'web3/read-contract',
        // NOTE: action nodes require `network`, NOT `chainId` — the reverse of what
        // list_action_schemas' own tips claim ("chainId is the canonical field...
        // network is a deprecated alias"). The validator rejects chainId outright
        // here. Trigger nodes do accept chainId. See docs/ONBOARDING_FRICTION.md.
        network: CHAIN_ID,
        contractAddress: POSITION,
        abi: ABI,
        abiFunction: 'healthFactor',
        functionArgs: '[]',
      },
    },
  },
  // Confirms the tx landed and yields block number + explorer link.
  //
  // Ideally this would be an HTTP Request to eth_getTransactionReceipt, because
  // that is the only way to get true gasUsed — web3/write-contract does not expose
  // it and web3/get-transaction returns gasLimit, not gasUsed. But the HTTP Request
  // action is gated behind KeeperHub's paid Pro plan (402 upgrade_required), so on
  // the free tier exact gasUsed is reported by script/render-audit.mjs, which reads
  // the receipt over RPC locally instead.
  {
    id: N.receipt.id,
    type: 'action',
    position: { x: 1320, y: -80 },
    data: {
      type: 'action',
      label: N.receipt.label,
      description: 'Confirm the rescue transaction and capture block number + explorer link.',
      status: 'idle',
      config: {
        actionType: 'web3/get-transaction',
        network: CHAIN_ID,
        transactionHash: TX_HASH,
      },
    },
  },
  {
    id: N.notify.id,
    type: 'action',
    position: { x: 1580, y: -80 },
    data: {
      type: 'action',
      label: N.notify.label,
      description: 'Report tx hash, old vs new health factor, and gas used.',
      status: 'idle',
      config: {
        actionType: 'sendgrid/send-email',
        // `useKeeperHubApiKey` is rejected as UNKNOWN_FIELD even though KeeperHub's
        // own seeded "Aave Health Factor Monitor" sample sets it. Omitted here.
        emailTo: NOTIFY_EMAIL,
        emailSubject: 'Guardian rescued the position',
        emailBody: [
          'Guardian detected a health factor breach and executed a protective addCollateral.',
          '',
          `Health factor before : ${HF_BEFORE}`,
          `Danger threshold     : ${DANGER_THRESHOLD} (1.2e18)`,
          `Health factor after  : ${HF_AFTER}`,
          '',
          `Collateral added     : ${RESCUE_AMOUNT} (700e18)`,
          `Transaction hash     : ${TX_HASH}`,
          `Block                : ${TX_BLOCK}`,
          `Etherscan            : ${TX_LINK}`,
          '',
          `Contract             : ${POSITION}`,
          `Fired at             : {{@__system:System.isoTimestamp}}`,
        ].join('\n'),
      },
    },
  },
];

// Both triggers feed the same read -> condition path: event-driven for latency,
// schedule for guaranteed eventual correctness.
const edges = [
  { id: 'e-trigger-1-step-1', source: N.eventTrigger.id, target: N.read.id },
  { id: 'e-trigger-2-step-1', source: N.scheduleTrigger.id, target: N.read.id },
  { id: 'e-step-1-step-2', source: N.read.id, target: N.cond.id },
  // true = danger. The false handle is intentionally left unconnected: "threshold
  // not breached" is a deliberate no-op that costs zero gas and still shows up in
  // the execution record as condition=false.
  { id: 'e-step-2-step-3', source: N.cond.id, target: N.write.id, sourceHandle: 'true' },
  { id: 'e-step-3-step-4', source: N.write.id, target: N.readAfter.id },
  { id: 'e-step-4-step-5', source: N.readAfter.id, target: N.receipt.id },
  { id: 'e-step-5-step-6', source: N.receipt.id, target: N.notify.id },
];

const workflow = {
  name: 'Guardian — Autonomous Liquidation Protection',
  description:
    'Monitors MockLendingPosition on Sepolia and executes a protective addCollateral when the ' +
    'health factor drops below 1.2e18. Event-driven with a scheduled backstop; re-reads state ' +
    'before writing so duplicate or reorged events cannot cause a duplicate rescue.',
  nodes,
  edges,
  enabled: false,
};

const out = join(ROOT, 'workflows/guardian.workflow.json');
writeFileSync(out, JSON.stringify(workflow, null, 2) + '\n');
console.log(`wrote ${out}`);
console.log(`  contract        : ${POSITION}`);
console.log(`  chainId         : ${CHAIN_ID}`);
console.log(`  danger threshold: ${DANGER_THRESHOLD}`);
console.log(`  rescue amount   : ${RESCUE_AMOUNT}`);
console.log(`  wallet          : ${WALLET_INTEGRATION_ID}`);
console.log(`  nodes/edges     : ${nodes.length}/${edges.length}`);
