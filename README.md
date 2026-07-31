# Guardian — an autonomous liquidation-protection agent on KeeperHub

**Agents Onchain Hackathon · Sepolia (chain id 11155111)**

Guardian watches a lending position's health factor onchain. When it drops into the
danger zone, Guardian executes a protective `addCollateral` transaction through
[KeeperHub](https://app.keeperhub.com) — autonomously, with retries, gas handling, and a
full audit trail for every decision it makes.

No human in the loop. The position gets rescued while you sleep.

## At a glance

| | |
|---|---|
| **Rescue transaction** | [`0xca6f6b40…f999e68`](https://sepolia.etherscan.io/tx/0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68) — block `11380354`, status `1`, gas `80274` |
| **Result** | health factor `1.0714` → `1.5714`, collateral `1500e18` → `2200e18` |
| **Contract** | [`0x675C1ecEd…206abf8`](https://sepolia.etherscan.io/address/0x675c1eced58e4f20f5d4ff49823a42055206abf8#code) — verified, Sepolia |
| **Autonomy** | Event trigger **proven firing unattended** ([how we proved it](#autonomy-measured)) |
| **Paid listing** | `position-health-check` — live on the KeeperHub marketplace at $0.02 USDC/call |
| **Tests** | 14 passing (incl. fuzz), `forge test`, no network required |
| **Platform feedback** | [17 findings](docs/ONBOARDING_FRICTION.md) · [focused teardown](docs/KEEPERHUB_FEEDBACK.md) |

Guardian never holds your keys. It holds a *policy*, and KeeperHub's non-custodial Turnkey
wallet signs on its behalf.

---

## The problem

A leveraged lending position is a liability that needs a babysitter. Health factor drifts
with the market; cross 1.0 and you're liquidated, typically losing 5–10% of collateral to
the liquidator's bonus. The window between "getting risky" and "liquidated" can be minutes.

Existing answers are all bad: watch a dashboard forever, set a price alert and hope you're
awake and near a laptop, or hand your keys to a custodial bot.

Guardian is the fourth option — an agent that holds a *policy*, not your keys, and acts on
that policy the instant onchain state breaches it.

## How it works

```
                    ┌─────────────────────────────────────────┐
                    │   MockLendingPosition.sol (Sepolia)     │
                    │   collateral / debt → healthFactor()    │
                    └──────────┬───────────────────┬──────────┘
                               │ emits             │ reads
                    HealthCritical(hf)             │
                               │                   │
                               ▼                   │
   ┌───────────────────────────────────────────────┴──────────────────────┐
   │                      KeeperHub workflow: Guardian                    │
   │                                                                      │
   │  ┌────────────────────┐      ┌────────────────────┐                  │
   │  │ Blockchain Event   │      │ Schedule trigger   │                  │
   │  │ trigger (primary)  │      │ (backstop poll)    │                  │
   │  └─────────┬──────────┘      └─────────┬──────────┘                  │
   │            └───────────────┬───────────┘                             │
   │                            ▼                                         │
   │                 ┌─────────────────────┐                              │
   │                 │ web3/read-contract  │  healthFactor() → uint256     │
   │                 └──────────┬──────────┘                              │
   │                            ▼                                         │
   │                 ┌─────────────────────┐                              │
   │                 │  Condition node     │  hf < 1.2e18 ?               │
   │                 └───┬─────────────┬───┘                              │
   │               true  │             │  false                           │
   │                     ▼             ▼                                  │
   │        ┌─────────────────────┐  ┌──────────────┐                     │
   │        │ web3/write-contract │  │ skip (no-op, │                     │
   │        │ addCollateral(700e18)│  │  logged)     │                     │
   │        └──────────┬──────────┘  └──────────────┘                     │
   │                   ▼                                                  │
   │        ┌─────────────────────┐                                       │
   │        │ Notify: tx hash,    │                                       │
   │        │ old→new HF, gas     │                                       │
   │        └─────────────────────┘                                       │
   └──────────────────────────────────────────────────────────────────────┘
```

**Two triggers were the intent. Only one of them actually runs.**

The Blockchain Event trigger on `HealthCritical` is **verified to fire unattended** — see
[Autonomy, measured](#autonomy-measured). Guardian reacts in the same block range as the risk
appearing, with no human and no polling involved.

The Schedule trigger (`*/5`) was designed as a backstop for missed events. **It has never
fired.** On this account KeeperHub's scheduler does not run cron triggers at all — proven with
a controlled experiment, not inferred. The node is left in the workflow because its
configuration is correct and it would work if the scheduler ran, but **Guardian's reliability
today rests entirely on the event trigger.** No backstop is claimed.

**Guardian re-reads before it writes.** The event carries a health factor, but Guardian
does not trust it as the basis for spending money. It reads `healthFactor()` fresh and
evaluates the condition against that. An event is a *hint that something changed*; the
contract is the source of truth. This makes the workflow idempotent under duplicate or
stale event delivery — a replayed `HealthCritical` from a reorged block finds a healthy
position and correctly skips.

## The demo path

| Step | Action | Health factor | State |
|---|---|---|---|
| 0 | Deploy `MockLendingPosition(1500e18, 1000e18)` | `1.500e18` | safe |
| 1 | Owner calls `increaseDebt(400e18)` | `1.071e18` | **danger** — emits `HealthCritical` |
| 2 | Guardian calls `addCollateral(700e18)` via KeeperHub | `1.571e18` | recovered |

Verified end-to-end against a local chain before touching Sepolia. `resetPosition()` returns
the contract to step 0 for repeat takes.

Note that `addCollateral` is deliberately **permissionless** — KeeperHub's org wallet is not
the position owner, so an owner-gated rescue function could never work. The demo-control
helpers (`increaseDebt`, `resetPosition`) *are* owner-gated, so only you can stage the demo.

## Contract

[`src/MockLendingPosition.sol`](src/MockLendingPosition.sol) — a self-contained lending
position. Values are 1e18-scaled; `healthFactor() = collateral / debt`.

| Member | Role |
|---|---|
| `healthFactor() → uint256` | What Guardian reads |
| `addCollateral(uint256)` | **The protective action.** Permissionless, so the org wallet can call it |
| `isInDanger() → bool` | Convenience read, `hf < DANGER_THRESHOLD` |
| `DANGER_THRESHOLD` | `1.2e18` — Guardian's action line |
| `LIQUIDATION_THRESHOLD` | `1.0e18` — where real liquidation would occur |
| `HealthCritical(uint256)` | Event that fires the primary trigger |
| `increaseDebt(uint256)` | Owner-only. Stages the demo |
| `resetPosition(uint256,uint256)` | Owner-only. Resets between takes |

Chosen to be a faithful *shape* of a real lending position while staying legible in a
2-minute video and free to operate. Guardian's logic is not coupled to this mock — pointing
it at a real Aave v3 `getUserAccountData` position is a change of address, ABI, and
threshold, not of architecture.

### Deployment (live on Sepolia)

| | |
|---|---|
| Address | [`0x675C1ecEd58e4f20f5d4FF49823a42055206abf8`](https://sepolia.etherscan.io/address/0x675c1eced58e4f20f5d4ff49823a42055206abf8#code) |
| Deploy tx | [`0xf6ac6faf7f768fa0d282203fc57bb590cabe2c2828f6327a4b84aea055013227`](https://sepolia.etherscan.io/tx/0xf6ac6faf7f768fa0d282203fc57bb590cabe2c2828f6327a4b84aea055013227) |
| Block | `11380145` |
| Deploy gas | `380606` @ 1.123 gwei = `0.000427579792304338 ETH` |
| Owner / deployer | `0xfC2Afe55439982238EB505eB94746F643D30f71c` |
| Constructor args | `collateral = 1500e18`, `debt = 1000e18` |
| Source verified | Yes — `v0.8.33+commit.64118f21`, optimizer 200 runs |

Confirmed on chain at deploy time: `healthFactor() = 1.5e18`, `isInDanger() = false`,
`DANGER_THRESHOLD = 1.2e18`, `LIQUIDATION_THRESHOLD = 1e18`, runtime code 1193 bytes.

## Zero-to-first-transaction quickstart

Assumes [Foundry](https://book.getfoundry.sh/getting-started/installation), Node 20+, and
`jq`.

```bash
git clone --recurse-submodules <this-repo> && cd guardian
forge test                     # 14 tests, no network needed
```

**1 — Configure.** `.env` holds no key material; signing goes through an encrypted Foundry
keystore.

```bash
cp .env.example .env
# set SEPOLIA_RPC_URL and ETHERSCAN_API_KEY
```

**2 — Create and fund a deployer.** Generates a fresh key directly into an encrypted
keystore — the private key is never printed or pasted.

```bash
cast wallet new ~/.foundry/keystores guardian-deployer   # prints the address only
cast wallet address --account guardian-deployer          # fund this with Sepolia ETH
```

**3 — Deploy + verify.** Refuses to run on a zero balance rather than wasting an attempt.

```bash
./script/deploy.sh
# → prints the address; copy it into POSITION_ADDRESS in .env
```

**4 — Connect KeeperHub.**

```bash
claude mcp add --transport http keeperhub https://app.keeperhub.com/mcp
/mcp        # in an interactive Claude Code session → select keeperhub → browser OAuth
```

**5 — Fund the org wallet.** This is a *separate* wallet from your deployer, and it is the
one that pays gas for `addCollateral`. Confirm it exists and has Sepolia ETH via
`get_wallet_integration` before building anything — a workflow against an unfunded org
wallet fails at the last step, after everything else looks correct.

**6 — Create the workflow.** Generated from `.env` + `abi/` so the address, ABI and
thresholds have one source of truth.

```bash
node script/build-workflow.mjs                       # -> workflows/guardian.workflow.json
node script/kh.mjs call create_workflow "$(cat workflows/guardian.workflow.json)"
# copy the returned id into KEEPERHUB_WORKFLOW_ID in .env
node script/kh.mjs call validate_workflow '{"workflowId":"<id>","deepCheck":true}'
```

**7 — Stage danger, fire Guardian, read the audit trail.**

```bash
./script/stage-danger.sh          # increaseDebt(400e18): hf 1.5 -> 1.0714, owner-only
node script/kh.mjs call execute_workflow '{"workflowId":"<id>"}'
node script/render-audit.mjs      # full audit trail for the latest execution
./script/reset-position.sh        # back to hf 1.5 for another take
```

Run `execute_workflow` **before** staging danger the first time. The position is healthy,
so the condition goes false and nothing is sent — which exercises the whole read/decide
path for free. That dry run is what caught the Condition misconfiguration described in
`docs/ONBOARDING_FRICTION.md`, before any money was at stake.

## Autonomy, measured

Every claim below is an observation, not a design statement.

| Trigger | Fires unattended? | Evidence |
|---|---|---|
| Blockchain Event | **Yes — verified** | A control workflow triggered on `CollateralAdded` self-retriggered in a loop: collateral moved `2206 → 2211 → 2216 → 2226 → 2231e18` in `+5e18` steps with zero manual input. Only an unattended event trigger can produce that. |
| Schedule (`*/5`) | **No — never fired** | See below. |

### How the schedule trigger was ruled out

Guardian's `*/5` cron produced nothing across multiple boundaries. That alone was ambiguous —
KeeperHub might arm only one trigger per workflow. So a **schedule-only** control workflow was
created (`*/2`, single Schedule trigger, `enabled: true`, one write action):

- Across three consecutive `*/2` boundaries it never fired.
- The **same workflow executed manually succeeded immediately** and landed a real transaction
  (`0x2da2d8f8ef0a5aab29c1b722169327c722762536e8a637b26c4f8ae77aa8565e`).

So the action path, wallet, ABI and network config are all fine. The scheduler simply does not
run. This is not a multi-trigger limitation — a lone Schedule trigger fails identically.

A detection trap worth knowing: KeeperHub exposes **no way to enumerate executions**. There is
no `list_executions`, and `get_workflow` accepts `includeExecutions: true` but silently omits
the field. Unattended runs are therefore invisible through the API, which is why every test
above uses **on-chain state** as the signal.

## Verified runs

Guardian has executed against Sepolia. Both branches are confirmed, not asserted.

### The rescue — `di14v9q8b75ebeg0q5t08`

| | |
|---|---|
| Transaction | [`0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68`](https://sepolia.etherscan.io/tx/0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68) |
| Block | `11380354` · on-chain status `1 (success)` |
| Health factor | `1.0714` → **`1.5714`** (recovered above the 1.2 threshold) |
| Collateral | `1500e18` → `2200e18` |
| Gas used | `80274` units @ `1.087 gwei` = `0.00008725 ETH` |
| Duration | 16.4 s, all 8 nodes `success` |

```
trigger-1  HealthCritical Event      ✓      0ms
trigger-2  Backstop Poll             ✓      3ms
step-1     Read Health Factor        ✓    101ms   → 1071428571428571428
step-2     Condition                 ✓     20ms   → true
step-3     Add Collateral            ✓  14483ms   → tx 0xca6f6b40…, gas 80274
step-4     Read Health Factor After  ✓    131ms   → 1571428571428571428
step-5     Confirm Transaction       ✓    183ms
step-6     Notify Rescue             ✓    139ms
```

### The skip — `m5d7l2dihya5wx6xg69so`

Same workflow, healthy position: `healthFactor = 1.5` → `condition: false` →
`transactionHashes: []`. Completed `success` in 599 ms having spent nothing. "Do not act"
is a first-class outcome, recorded as a decision rather than an error.

### Transactions are gas-sponsored — verify accordingly

`web3/write-contract` returned `sponsored: true`. KeeperHub relayed the transaction, so
on Etherscan:

- `from` is a KeeperHub relayer EOA (`0x809D8252…`), not your org wallet
- `to` is a KeeperHub relay wrapper contract (`0x5aF5194B…`), **not** `MockLendingPosition`

The call still reached the target — confirmed by the `executedCall` frame, which recovers
the real invocation by tracing the transaction:

```json
{ "functionSignature": "addCollateral(uint256)",
  "contractAddress": "0x675c1eced58e4f20f5d4ff49823a42055206abf8",
  "args": { "amount": "700000000000000000000" },
  "reverted": false, "sponsored": true }
```

Checking `tx.to == positionAddress` would wrongly conclude the rescue never happened. This
is undocumented, and `script/render-audit.mjs` calls it out explicitly for that reason.

## Failure modes Guardian handles

| Failure | Guardian's response | Status |
|---|---|---|
| Threshold not breached | Condition false; no transaction, zero gas. A deliberate skip, not an error | **Verified** — `m5d7l2di…` |
| Position in danger | Condition true; `addCollateral` lands; health factor recovers | **Verified** — `di14v9q8…` |
| Missed / lagged event | Intended: Schedule trigger catches it on the next poll | **NOT handled.** The scheduler never fires on this account, so a missed event is currently unrecovered until someone runs the workflow manually |
| Duplicate or reorged event | Fresh read finds a healthy position → condition false → skip | **Verified** by the skip run: the rescue path is only reachable when the *contract* says so |
| Gas spike | KeeperHub retries with backoff rather than overpaying a temporary spike | Documented; not reproducible on demand — Sepolia sat at ~1.1 gwei throughout |
| Transaction reverts or is dropped | Retry; state is re-read first, so an already-landed rescue is not duplicated | By construction (re-read + `idempotency_key`) |
| Duplicate execution request | `execute_workflow` accepts an `idempotency_key`; replaying it within 24 h returns the original result instead of sending again | Used on the rescue run (`guardian-rescue-run-1`) |
| Org wallet out of gas | Write fails loudly and surfaces in the notification | Not hit — sponsorship covered gas; wallet balance never moved |

## Live dashboard

A read-only web dashboard for watching Guardian work — built for the demo, but useful
generally.

```bash
node script/ui-server.mjs      # -> http://localhost:8791
```

- **Health factor** as a hero number with a threshold meter (1.0 liquidation / 1.2 danger),
  colour-coded and flashing green when it recovers
- **Health factor over time**, polled every 2s, with both thresholds drawn in
- **On-chain event log** — every `CollateralAdded`, `DebtIncreased` and `HealthCritical`,
  with amounts, resulting health factor, actor and a link to each transaction

State is read straight from the contract; the event feed comes from Etherscan (the public
Sepolia RPC rejects archive log ranges). The server holds no private key, exposes no write
path, and keeps the Etherscan key server-side, so it is safe to put on screen.

Scroll the event log back to blocks `11380781–11380795` to see the six `+5e18` entries from
the autonomy experiment — the agent acting six times, ~12 seconds apart, with nobody at the
keyboard.

## Audit trail

`script/render-audit.mjs` renders any execution from `get_execution` in the order a human
asks questions: what fired → what it read → what it decided → what it sent → what it cost
→ where the position ended up → when.

```bash
node script/render-audit.mjs                 # latest execution
node script/render-audit.mjs <executionId>   # a specific one
node script/render-audit.mjs <id> --json     # machine-readable
```

It reconciles gas against `eth_getTransactionReceipt` rather than trusting the reported
value — necessary because the execution-level `gasUsedWei` field actually contains gas
*units*, not wei.

## Paid marketplace listing (x402)

Guardian protects one position. The *diagnosis* is published as a service any other agent can
buy per call — read-only, so it spends no gas, which is what makes a per-call price honest.

| | |
|---|---|
| Slug | [`position-health-check`](https://app.keeperhub.com) |
| Workflow ID | `b4d23rawuyf6hj1nmgb8a` |
| Type | `read` (auto-derived — no write nodes) |
| Price | **$0.02 USDC / call** |
| Category / chain | `defi` / `11155111` |
| Inputs | `{ positionAddress: string }` |
| Declared outputs | `{ healthFactor, isInDanger, collateral, debt }` |

Built by [`script/build-healthcheck-workflow.mjs`](script/build-healthcheck-workflow.mjs);
definition and listing metadata are committed under `workflows/`.

### Discovery

```bash
node script/kh.mjs call search_workflows '{"sort":"recent"}'
# → position-health-check  $0.02  read      (first of 83 listings)
node script/kh.mjs call get_workflow_listing '{"slug":"position-health-check"}'   # public, no auth
```

### The x402 challenge

Calling a paid listing returns a 402 with a full x402 v2 challenge — captured verbatim in
[`workflows/x402-challenge.json`](workflows/x402-challenge.json):

```json
{ "scheme": "exact",
  "network": "eip155:8453",
  "asset":   "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  "amount":  "20000",
  "payTo":   "0xb68385296fb45ae10ff51138331c1e5339d27b18",
  "maxTimeoutSeconds": 300,
  "extra": { "name": "USD Coin", "version": "2" } }
```

`call_workflow` deliberately does **not** auto-pay; it hands back the challenge with concrete
next steps. Settlement is `@keeperhub/wallet`'s `paymentSigner.fetch(url, { paymentHint:
'x402' })`.

**Note the settlement network: `eip155:8453` is Base mainnet, and the asset is real USDC** —
even though the workflow itself reads Sepolia. A tiny price is still real money, so budget for
it deliberately.

### Agentic wallet

```bash
npx -p @keeperhub/wallet keeperhub-wallet skill install
npx -p @keeperhub/wallet keeperhub-wallet add
```

| | |
|---|---|
| subOrgId | *(redacted — an account identifier, and yours will differ)* |
| Address | `0xC5E688437aE98A213e9A24120208ac7B0fB083E2` |
| Config | `~/.keeperhub/wallet.json` |

To settle a call it needs ≥ `0.02` USDC on Base mainnet. The `exact` scheme with
`extra.version: "2"` signs an EIP-3009 authorisation, so the payer needs USDC but not ETH for
gas.

### Invocation verified

The full discover → call → result loop is confirmed working. The listing was temporarily
repriced to `0`, invoked, then restored to `$0.02`:

```json
{ "executionId": "6jlqnhfjcp8psnssnrosh", "status": "success",
  "output": { "result": "1400000000000000000000", "success": true } }
```

Two things that response reveals:

- **`outputMapping` is stored but not applied.** The listing declares four named outputs;
  `call_workflow` returns only the terminal node's raw value. Here `result` is *debt* — a
  caller parsing it as the health factor would read a wildly healthy position. Documented as
  finding #12.
- **ERC-8004 reputation is wired in.** The response carries a `feedback` prompt pointing at
  the ReputationRegistry (agent id `31875`), so callers can rate a workflow on-chain.

## Repository layout

```
src/MockLendingPosition.sol                  the demo target
test/MockLendingPosition.t.sol               14 tests incl. fuzz, covering the exact demo path
script/DeployMockLendingPosition.s.sol       forge deploy script
script/deploy.sh                             keystore-signed deploy + verify + balance precheck
script/verify.sh                             standalone Etherscan verification
script/kh.mjs                                KeeperHub MCP client (scriptable, no editor needed)
script/build-workflow.mjs                    generates the workflow JSON from .env + abi/
script/render-audit.mjs                      renders the audit trail from get_execution
script/ui-server.mjs                         local read-only dashboard server
ui/index.html                                the live dashboard
script/fund-org-wallet.sh                    top the org wallet up from the deployer
script/stage-danger.sh                       increaseDebt(400e18) — pushes into danger
script/reset-position.sh                     back to hf 1.5 between demo takes
abi/MockLendingPosition.json                 ABI for KeeperHub's web3 nodes
workflows/guardian.workflow.json             the Guardian workflow definition
workflows/healthcheck.workflow.json          the paid read-only health-check service
workflows/healthcheck.listing.json           its marketplace listing metadata
workflows/x402-challenge.json                the verbatim x402 v2 challenge
script/build-healthcheck-workflow.mjs        generates the health-check workflow + listing
docs/KEEPERHUB_FEEDBACK.md                   platform feedback: scheduler + execution visibility
docs/ONBOARDING_FRICTION.md                  full build log, 17 findings
docs/DEMO_VIDEO_SCRIPT.md                    proof-led 4:00 demo script
docs/DEMO_VIDEO_SCRIPT_SHORT.md              conservative 2:30 cut
docs/DORAHACKS_SUBMISSION.md                 submission draft
```

## KeeperHub surfaces used

| Surface | Use |
|---|---|
| MCP server | Entire workflow lifecycle driven by an agent: create, validate, execute, inspect |
| Blockchain Event trigger | Primary reaction to `HealthCritical` — verified firing unattended |
| Schedule trigger | Configured as a backstop; never fired on this account (see Autonomy, measured) |
| `web3/read-contract` | Fresh `healthFactor()` read before acting |
| `web3/write-contract` | The protective `addCollateral` transaction |
| Condition node | Threshold branch on `hf < 1.2e18` |
| Org wallet integration | Signs and pays gas for the write |
| `get_execution` audit trail | Per-step provenance rendered by `script/render-audit.mjs` |
| x402 / MPP | Position health check published as a paid agent-callable service |
| Gas sponsorship | Writes relayed by KeeperHub; the org wallet's balance never moved |
| `idempotency_key` | Replay protection on `execute_workflow` |

## License

MIT
