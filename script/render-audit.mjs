#!/usr/bin/env node
/**
 * Renders Guardian's audit trail for one execution, straight from KeeperHub's
 * get_execution, in the order a human actually asks questions:
 *
 *   what fired -> what it read -> what it decided -> what it sent -> what it cost
 *   -> what the position looks like now -> when.
 *
 * When an agent is authorised to spend money on your behalf, "it worked" is not
 * enough — you need to see *why* it decided to act. That is what this prints.
 *
 * True gas cost is reconciled against the on-chain receipt over RPC, because
 * KeeperHub's execution-level `gasUsedWei` actually reports gas UNITS, and under
 * gas sponsorship the transaction's top-level `to` is a relay wrapper rather than
 * the target contract — so naive verification is misleading.
 *
 * Usage:
 *   node script/render-audit.mjs <executionId>
 *   node script/render-audit.mjs <id> --json     # machine-readable
 *
 * executionId is required: KeeperHub has no execution-listing API.
 */
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { KeeperHub, loadToken } from './kh.mjs';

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
const RPC = env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com';
const EXPLORER = 'https://sepolia.etherscan.io';
const DANGER_THRESHOLD = 1200000000000000000n;

// --- formatting -------------------------------------------------------------

const DIM = '\x1b[2m', B = '\x1b[1m', R = '\x1b[0m';
const GREEN = '\x1b[32m', RED = '\x1b[31m', YELLOW = '\x1b[33m', CYAN = '\x1b[36m';
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (useColor ? `${code}${s}${R}` : String(s));

/** 1e18-scaled integer -> human decimal, e.g. 1071428571428571428 -> "1.0714". */
function fmt18(v, dp = 4) {
  if (v === null || v === undefined) return '—';
  const n = BigInt(v);
  const whole = n / 10n ** 18n;
  const frac = (n % 10n ** 18n).toString().padStart(18, '0').slice(0, dp);
  return `${whole}.${frac}`;
}

const ms = (v) => (v === null || v === undefined ? '—' : `${Number(v).toLocaleString()}ms`);
const short = (h, n = 10) => (h ? `${h.slice(0, n)}…${h.slice(-6)}` : '—');

function statusMark(s) {
  if (s === 'success') return c(GREEN, '✓');
  if (s === 'error') return c(RED, '✗');
  if (s === 'running') return c(YELLOW, '◐');
  return c(DIM, '·');
}

// --- RPC --------------------------------------------------------------------

async function rpc(method, params) {
  const res = await fetch(RPC, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = await res.json();
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result;
}

// --- main -------------------------------------------------------------------

async function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  let executionId = args.find((a) => !a.startsWith('--'));

  const kh = new KeeperHub(await loadToken());
  await kh.connect();

  if (!executionId) {
    // There is deliberately no "latest execution" lookup here.
    //
    // KeeperHub's MCP surface exposes no way to enumerate executions: there is no
    // list_executions tool, and get_workflow accepts `includeExecutions: true` but
    // silently ignores it — the response contains no `executions` key at all, even
    // for a workflow with a known execution history. An earlier version of this
    // script relied on that field and would have reported "no executions found"
    // for a workflow that had run many times. Worse, it made unattended runs
    // undetectable through the API.
    //
    // So: executionId is required, and execute_workflow returns it.
    throw new Error(
      'An executionId is required.\n\n' +
      'KeeperHub exposes no execution-listing API (no list_executions; get_workflow\n' +
      'ignores includeExecutions), so "the latest execution" cannot be resolved.\n' +
      'Take the id from execute_workflow\'s response, or from the Runs tab in the UI:\n' +
      '  node script/kh.mjs call execute_workflow \'{"workflowId":"<id>"}\'\n' +
      '  node script/render-audit.mjs <executionId>',
    );
  }

  const rec = await kh.call('get_execution', { executionId });
  const exec = rec?.logs?.execution ?? {};
  const logs = [...(rec?.logs?.logs ?? [])].sort(
    (a, b) => new Date(a.startedAt) - new Date(b.startedAt),
  );
  const byId = Object.fromEntries(logs.map((l) => [l.nodeId, l]));

  // Identify roles by node TYPE, not by hardcoded ids, so the renderer keeps
  // working if the workflow is rewired.
  const triggers = logs.filter((l) => l.nodeType === 'trigger');
  const reads = logs.filter((l) => l.nodeType === 'web3/read-contract');
  const cond = logs.find((l) => l.nodeType === 'Condition');
  const write = logs.find((l) => l.nodeType === 'web3/write-contract');
  const notify = logs.find((l) => /send-email|send-message|send-webhook/.test(l.nodeType ?? ''));

  const hfBefore = reads[0]?.output?.result ?? null;
  const hfAfter = reads.length > 1 ? reads[reads.length - 1].output.result : null;
  const decided = cond?.output?.condition;
  const txHash = write?.output?.transactionHash ?? null;

  // Reconcile the reported gas against the actual receipt.
  let receipt = null;
  if (txHash) {
    try {
      receipt = await rpc('eth_getTransactionReceipt', [txHash]);
    } catch { /* RPC lag; fall back to the values KeeperHub reported */ }
  }

  const gasUnits = write?.output?.gasUsedUnits ?? write?.output?.gasUsed ?? null;
  const gasPrice = write?.output?.effectiveGasPrice ?? null;
  const receiptGas = receipt ? BigInt(receipt.gasUsed).toString() : null;
  const receiptPrice = receipt ? BigInt(receipt.effectiveGasPrice).toString() : null;
  const costWei = receiptGas && receiptPrice ? BigInt(receiptGas) * BigInt(receiptPrice) : null;
  const sponsored = write?.output?.sponsored === true;
  const call = write?.output?.executedCall ?? null;

  if (asJson) {
    console.log(JSON.stringify({
      executionId, runId: exec.runId, status: exec.status,
      startedAt: exec.startedAt, completedAt: exec.completedAt, durationMs: exec.duration,
      triggerSource: exec.triggerSource, triggers: triggers.map((t) => t.nodeName),
      healthFactorBefore: hfBefore, dangerThreshold: DANGER_THRESHOLD.toString(),
      conditionResult: decided ?? null, healthFactorAfter: hfAfter,
      transactionHash: txHash, sponsored, executedCall: call,
      gasUsedUnits: receiptGas ?? gasUnits, effectiveGasPrice: receiptPrice ?? gasPrice,
      gasCostWei: costWei?.toString() ?? null,
      onchainStatus: receipt ? (BigInt(receipt.status) === 1n ? 'success' : 'reverted') : null,
      steps: logs.map((l) => ({ nodeId: l.nodeId, name: l.nodeName, type: l.nodeType, status: l.status, durationMs: l.duration })),
    }, null, 2));
    return;
  }

  const ok = exec.status === 'success';
  const line = '─'.repeat(78);

  console.log();
  console.log(c(B, '  GUARDIAN — AUDIT TRAIL'));
  console.log(`  ${line}`);
  console.log(`  execution  ${c(CYAN, executionId)}   run ${c(DIM, exec.runId ?? '—')}`);
  console.log(`  status     ${ok ? c(GREEN, 'SUCCESS') : c(RED, String(exec.status ?? '?').toUpperCase())}`
    + `   duration ${ms(exec.duration)}   trigger source ${exec.triggerSource ?? '—'}`);
  console.log(`  started    ${exec.startedAt ?? '—'}`);
  console.log(`  completed  ${exec.completedAt ?? '—'}`);
  console.log();

  // 1. What fired
  console.log(c(B, '  ① TRIGGER'));
  for (const t of triggers) {
    const at = t.output?.data?.triggeredAt ?? '—';
    console.log(`     ${statusMark(t.status)} ${t.nodeName.padEnd(24)} fired at ${at}`);
  }
  console.log(c(DIM, '       event trigger verified firing unattended; the schedule trigger never fires'));
  console.log();

  // 2. What it read
  console.log(c(B, '  ② READ (fresh from chain, not trusted from the event)'));
  if (reads[0]) {
    console.log(`     ${statusMark(reads[0].status)} healthFactor() = ${c(B, hfBefore ?? '—')}`
      + `  (${fmt18(hfBefore)})   ${ms(reads[0].duration)}`);
  } else {
    console.log(c(DIM, '     no read recorded'));
  }
  console.log();

  // 3. What it decided
  console.log(c(B, '  ③ DECISION'));
  console.log(`     health factor      ${fmt18(hfBefore)}`);
  console.log(`     danger threshold   ${fmt18(DANGER_THRESHOLD)}`);
  if (decided === true) {
    console.log(`     condition          ${c(RED, 'TRUE')} — below threshold, rescue branch taken`);
  } else if (decided === false) {
    console.log(`     condition          ${c(GREEN, 'FALSE')} — position healthy`);
    console.log(c(DIM, '     outcome            deliberate skip: no transaction, zero gas'));
  } else {
    console.log(`     condition          ${c(YELLOW, 'not evaluated')} — ${cond?.error ?? 'n/a'}`);
  }
  console.log();

  // 4. What it sent
  if (write) {
    console.log(c(B, '  ④ PROTECTIVE ACTION'));
    console.log(`     ${statusMark(write.status)} ${call?.functionSignature ?? 'write-contract'}`
      + `   ${ms(write.duration)}`);
    if (call?.args) {
      for (const [k, v] of Object.entries(call.args)) {
        console.log(`       ${k} = ${v}  (${fmt18(v, 1)})`);
      }
    }
    console.log(`     tx        ${txHash ?? '—'}`);
    console.log(`     explorer  ${txHash ? `${EXPLORER}/tx/${txHash}` : '—'}`);
    if (call) {
      console.log(`     target    ${call.contractAddress}`);
      console.log(`     reverted  ${call.reverted ? c(RED, 'yes') : c(GREEN, 'no')}`);
    }
    if (sponsored) {
      console.log(`     ${c(YELLOW, 'sponsored')} relayed by KeeperHub — the tx's top-level "to" is a relay`);
      console.log(c(DIM, `                wrapper (${call?.topLevelTo ?? '?'}), NOT the target contract.`));
      console.log(c(DIM, '                Verify via the executed call frame above, not tx.to.'));
    }
    console.log();

    // 5. What it cost
    console.log(c(B, '  ⑤ GAS'));
    console.log(`     gas used             ${receiptGas ?? gasUnits ?? '—'} units`
      + (receiptGas && gasUnits && receiptGas !== String(gasUnits) ? c(YELLOW, '  (differs from reported)') : ''));
    console.log(`     effective gas price  ${receiptPrice ?? gasPrice ?? '—'} wei`);
    console.log(`     total cost           ${costWei !== null ? `${fmt18(costWei, 8)} ETH` : '—'}`);
    if (receipt) {
      console.log(`     on-chain status      ${BigInt(receipt.status) === 1n ? c(GREEN, 'success (1)') : c(RED, 'reverted (0)')}`
        + `   block ${BigInt(receipt.blockNumber)}`);
      console.log(c(DIM, '     reconciled against eth_getTransactionReceipt, not just reported'));
    } else {
      console.log(c(DIM, '     receipt unavailable (RPC lag) — showing values reported by KeeperHub'));
    }
    console.log();
  }

  // 6. Where the position ended up
  console.log(c(B, '  ⑥ OUTCOME'));
  if (hfAfter) {
    const rec2 = BigInt(hfAfter) >= DANGER_THRESHOLD;
    console.log(`     health factor before ${fmt18(hfBefore)}`);
    console.log(`     health factor after  ${c(B, fmt18(hfAfter))}`
      + `  ${rec2 ? c(GREEN, '✓ recovered, above threshold') : c(RED, '✗ still below threshold')}`);
  } else {
    console.log(c(DIM, '     position unchanged (no action taken)'));
  }
  if (notify) {
    console.log(`     ${statusMark(notify.status)} notification sent via ${notify.nodeType}`);
  }
  console.log();

  // Step timeline
  console.log(c(B, '  STEP TIMELINE'));
  console.log(`  ${line}`);
  console.log(c(DIM, '   #  node       name                        type                   status    time'));
  logs.forEach((l, i) => {
    console.log(`   ${String(i + 1).padStart(2)}  ${(l.nodeId ?? '').padEnd(10)} `
      + `${(l.nodeName ?? '').slice(0, 26).padEnd(27)} `
      + `${(l.nodeType ?? '').slice(0, 21).padEnd(22)} `
      + `${statusMark(l.status)} ${String(l.status ?? '').padEnd(7)} ${ms(l.duration).padStart(9)}`);
    if (l.status === 'error' && l.error) {
      console.log(c(RED, `       └─ ${l.error.slice(0, 100)}`));
    }
  });
  console.log(`  ${line}`);

  // Failure modes, annotated with what actually happened in THIS run.
  console.log();
  console.log(c(B, '  FAILURE MODES HANDLED'));
  const notes = [
    [decided === false, 'threshold not breached', 'condition false → skip, zero gas spent'],
    [decided === true && write?.status === 'success', 'rescue executed', 'write landed and was reconciled on chain'],
    [write?.status === 'error', 'write failed', 'KeeperHub retries with backoff; state is re-read first'],
    [sponsored, 'gas sponsorship active', 'verify via executed call frame, not tx.to'],
    // Deliberately NOT claimed as handled: KeeperHub's scheduler does not fire cron
    // triggers on this account (proven with a schedule-only control workflow), so the
    // backstop is configured but inert. See README "Autonomy, measured".
    [false, 'missed / lagged event', 'NOT handled — schedule trigger never fires; event trigger only'],
    [reads.length > 1, 'duplicate or reorged event', 'state re-read before write → replay finds a healthy position and skips'],
  ];
  for (const [active, label, detail] of notes) {
    const mark = active ? c(GREEN, '●') : c(DIM, '○');
    console.log(`     ${mark} ${label.padEnd(28)} ${c(DIM, detail)}`);
  }
  console.log(c(DIM, '     ● observed in this run   ○ handled but not exercised here'));
  console.log();
}

main().catch((e) => {
  console.error(`ERROR: ${e.message}`);
  process.exit(1);
});
