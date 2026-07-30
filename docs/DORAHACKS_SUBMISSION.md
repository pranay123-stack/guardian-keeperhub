# DoraHacks submission — draft

**You submit this yourself.** Only three placeholders remain: the GitHub URL, the demo video
link, and team details. The contract, workflow and rescue transaction are live and filled in.
and repo URL. Nothing here is submitted by the agent.

---

## Project name

**Guardian — Autonomous Liquidation Protection**

## Tagline

An onchain agent that watches your lending position's health factor and rescues it before
liquidation — event-driven, fully audited, and it never holds your keys.

## Description

A leveraged lending position needs a babysitter. Health factor drifts with the market; cross
1.0 and you're liquidated, losing 5–10% of your collateral to the liquidator's bonus. The
window between "getting risky" and "liquidated" can be minutes.

Every existing answer is bad. Watch a dashboard forever. Set a price alert and hope you're
awake and near a laptop. Or hand your keys to a custodial bot and trust it.

**Guardian is the fourth option: an agent that holds a policy instead of your keys.**

Built entirely on KeeperHub, Guardian monitors a lending position on Sepolia and acts the
moment onchain state breaches its threshold:

1. **Blockchain Event trigger** on the position's `HealthCritical` event — low-latency
   reaction, in the same block range as the risk appearing. **Verified firing unattended.**
2. **Schedule trigger** configured as a backstop. It has never fired: KeeperHub's scheduler
   does not run cron triggers on this account. We proved this rather than assumed it, and we
   do not claim the backstop works — see "Autonomy, stated precisely" below.
3. **`web3/read-contract`** re-reads `healthFactor()` fresh from the contract.
4. **Condition node** evaluates `healthFactor < 1.2e18`.
5. **`web3/write-contract`** sends `addCollateral(700e18)` — a real transaction, signed by
   KeeperHub's non-custodial Turnkey wallet and relayed with sponsored gas.
6. **Notification** posts the tx hash, old vs new health factor, block, and explorer link.

**This is done, not planned.** Execution `di14v9q8b75ebeg0q5t08`, all 8 nodes `success` in
16.4 s:

| | |
|---|---|
| Rescue transaction | [`0xca6f6b40…f999e68`](https://sepolia.etherscan.io/tx/0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68) — on-chain status `1 (success)`, block `11380354` |
| Health factor | `1.0714` → **`1.5714`**, recovered above the 1.2 threshold |
| Collateral | `1500e18` → `2200e18` |
| Gas | `80274` units @ 1.087 gwei = `0.00008725 ETH` |

The inverse case is verified too: execution `m5d7l2dihya5wx6xg69so` ran the same workflow
against a healthy position — `condition: false`, `transactionHashes: []`, completed in 599 ms
having spent nothing. "Do not act" is a first-class outcome, recorded as a decision rather
than an error.

### Autonomy, stated precisely

Guardian's rescue is autonomous via its **event** trigger, and we verified that rather than
asserting it. A control workflow triggered on `CollateralAdded` self-retriggered in a loop —
collateral moved `2206 → 2211 → 2216 → 2226 → 2231e18` in `+5e18` steps with **zero manual
input**. Only a genuinely unattended event trigger produces that.

The **schedule** trigger does not work. Guardian's `*/5` cron never fired, and a
schedule-only control workflow (`*/2`, `enabled: true`) never fired across three consecutive
boundaries — while the *same* workflow executed manually succeeded immediately and landed a
real transaction. The action path is fine; KeeperHub's scheduler simply does not run cron on
this account. There is no error, warning, or plan-gating hint.

We could have quietly shipped "event-driven with a scheduled backstop" — it is in the
architecture and nothing would have contradicted it. Instead the backstop claim is withdrawn:
a missed event is currently **unrecovered**. The finding is written up as the most serious
entry in our friction log.

Establishing this was itself obstructed: KeeperHub exposes **no way to enumerate executions**
(no `list_executions`; `get_workflow` silently ignores `includeExecutions`), so platform-
triggered runs are invisible through the API. Every experiment above had to use on-chain state
as the signal.

### The design decision we're proudest of

**Guardian re-reads state before it writes.** The trigger event carries a health factor, but
Guardian doesn't trust it as the basis for spending money — it reads the contract fresh and
evaluates the condition against that.

This isn't defensive boilerplate; it's what makes the agent safe to operate. A duplicate
event, a replayed log from a reorged block, or a stale queued trigger all find a healthy
position and correctly do nothing. The workflow is idempotent by construction rather than by
lock. Events are treated as *hints that something changed*; the chain is the source of truth.

Any agent authorized to spend money needs this property, and it's the difference between a
demo and something you'd actually point at a real position.

### Gas sponsorship changes how you verify — and we handle it

KeeperHub relayed the rescue (`sponsored: true`), so on Etherscan the transaction's `from` is
a KeeperHub relayer and its `to` is a KeeperHub relay wrapper — **not** the position contract.
The org wallet's balance never moved. A naive `tx.to == positionAddress` check would conclude
the rescue never happened.

Guardian verifies via the `executedCall` frame, which recovers the real invocation by tracing
the transaction (`addCollateral(uint256)`, `amount: 700000000000000000000`, `reverted: false`,
target `0x675c1eced…`), and the audit renderer flags the sponsorship explicitly so a reviewer
is never misled. This behaviour is undocumented; we found it by reading the receipt.

### Auditability

When an agent can spend on your behalf, "it worked" is not good enough — you need to see
*why* it decided to act. Guardian renders a complete audit trail from KeeperHub's
`get_execution`: trigger → value read → condition outcome → transaction submitted → gas used
→ resulting health factor → timestamps.

Failure handling, with honest status labels rather than blanket claims:

| Failure | Response | Status |
|---|---|---|
| Threshold not breached | Condition false → skip, zero gas | **Verified** (`m5d7l2di…`) |
| Position in danger | `addCollateral` lands, health factor recovers | **Verified** (`di14v9q8…`) |
| Missed / lagged event | Intended backstop via Schedule trigger | **NOT handled** — scheduler never fires; documented rather than claimed |
| Duplicate / reorged event | Fresh read → healthy position → skip | **Verified** by the skip run |
| Duplicate execution request | `idempotency_key` returns the original result for 24 h | **Used** on the rescue run |
| Gas spike | KeeperHub retries with backoff | Documented — not reproducible on demand; Sepolia held ~1.1 gwei throughout |
| Reverted / dropped tx | Retry after re-reading state, so a landed rescue isn't duplicated | By construction |

One deliberate scope limit worth stating: reporting true `gasUsed` inside the workflow needs
an HTTP call to `eth_getTransactionReceipt`, and the `HTTP Request` action is gated behind
KeeperHub's paid Pro plan (`402 upgrade_required`). Rather than pay, Guardian reports gas in
its audit renderer, which reads the receipt over RPC — and reconciles it against the value
KeeperHub reported.

### The paid side: Guardian's diagnosis as a service

Guardian protects one position. Its *diagnosis* is published to the KeeperHub marketplace as
`position-health-check` — read-only, so it spends no gas, which is what makes a per-call price
honest.

| | |
|---|---|
| Slug | `position-health-check` (workflow `b4d23rawuyf6hj1nmgb8a`) |
| Price | **$0.02 USDC / call** |
| Inputs | `{ positionAddress }` — works against any MockLendingPosition, not just ours |
| Discovery | first of 83 listings under `search_workflows {"sort":"recent"}` |

Calling it returns a complete x402 v2 challenge (captured verbatim in
`workflows/x402-challenge.json`): `scheme: exact`, `network: eip155:8453`, real USDC,
`amount: 20000`. `call_workflow` deliberately does not auto-pay — it returns the challenge
with concrete settlement paths.

**Status, stated precisely:** the listing is live and priced, discovery works, and the full
discover → call → result loop is verified — we temporarily repriced to `0`, invoked it as an
external agent (execution `6jlqnhfjcp8psnssnrosh`), and restored `$0.02`. The one step not
exercised is the EIP-3009 signature itself, because settlement is on **Base mainnet in real
USDC** while the workflow reads Sepolia, and this build deliberately stayed at zero cost. The
challenge, the wallet (`0xC5E688437aE98A213e9A24120208ac7B0fB083E2`), and the code path are all
in place.

### Not coupled to the mock

`MockLendingPosition` is a legible, free-to-operate stand-in with the same shape as a real
position. Pointing Guardian at an Aave v3 position is a change of address, ABI, and
threshold — not of architecture.

## KeeperHub surfaces used

- **MCP server** — the entire workflow lifecycle is agent-driven: create, validate, execute,
  inspect
- **Blockchain Event trigger** — primary reaction path, verified firing unattended
- **Schedule trigger** — configured, but never fires on this account (documented, not claimed)
- **`web3/read-contract`** / **`web3/write-contract`** — read state, send the protective tx
- **Condition node** — threshold branching
- **Org wallet integration** — signs and pays gas without exposing user keys
- **`get_execution`** — the audit trail
- **x402 marketplace** — the health check published as a paid, agent-callable service
- **Gas sponsorship** — writes relayed by KeeperHub; the org wallet's balance never moved
- **`idempotency_key`** — replay protection on `execute_workflow`
- **ERC-8004 ReputationRegistry** — `call_workflow` responses carry an on-chain feedback
  prompt (agent id `31875`), so buyers can rate the service

## Chain

Ethereum Sepolia (chain id **11155111**)

## Links

| | |
|---|---|
| GitHub | TBD |
| Contract (Etherscan, verified) | https://sepolia.etherscan.io/address/0x675c1eced58e4f20f5d4ff49823a42055206abf8#code |
| **Guardian's rescue transaction** | https://sepolia.etherscan.io/tx/0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68 |
| Demo video | TBD |

Contract address: `0x675C1ecEd58e4f20f5d4FF49823a42055206abf8`
Rescue tx hash:  `0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68`
Workflow ID:     `9g9l8cvag0dictvllfvtw`

## Team

TBD

## Onboarding UX bounty

`docs/ONBOARDING_FRICTION.md` documents **11 findings**, every one reproduced first-hand from
a cold start through to a landed transaction, each with exact error text and a concrete
suggested fix. The three that cost the most:

1. **A Condition node that can never evaluate still passes `validate_workflow`
   (`valid: true`, `deepCheck: true`).** It failed only at execution, and took three runs to
   fix. Had the position been in danger on run 1, discovering it would have cost a real
   transaction — which is exactly what pre-flight validation should prevent. All the
   information needed to catch it statically is already present at validation time.
2. **`list_action_schemas` states the opposite of what the validator enforces.** Its tips say
   `chainId` is canonical and `network` deprecated; the API rejects `chainId` and requires
   `network`. Building against the documented guidance produces a guaranteed 422.
3. **A failed OAuth exchange is persisted as an apparent success** — a credential entry with
   an empty `accessToken`, surfaced as a generic "needs authentication" indistinguishable
   from never having tried.

Also: KeeperHub's own seeded sample workflow contains a field (`useKeeperHubApiKey`) that the
API rejects as unknown — the example is not creatable through the API that created it.

The log credits what works too: `create_workflow`'s errors are genuinely excellent
(machine-readable `code`, exact `parameterPath`, received value), and the runtime Condition
error told us the precise fix. The pattern is clear — KeeperHub's *runtime* diagnostics are
strong, while its *pre-flight* diagnostics and docs lag behind them.
