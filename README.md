# Guardian — an autonomous liquidation-protection agent on KeeperHub

**Agents Onchain Hackathon · Sepolia (chain id 11155111)**

Guardian watches a lending position's health factor onchain. When it drops into the
danger zone, Guardian executes a protective `addCollateral` transaction through
[KeeperHub](https://app.keeperhub.com) — autonomously, with retries, gas handling, and a
full audit trail for every decision it makes.

No human in the loop. The position gets rescued while you sleep.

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

**Two triggers, on purpose.** The Blockchain Event trigger on `HealthCritical` gives
low-latency reaction — Guardian moves in the same block range as the risk appearing. The
Schedule trigger is a backstop: if an event is missed (reorg, indexer lag, an RPC hiccup,
or a health-factor decay that never emits an event because no transaction touched the
position), the poll still catches the breach. Event-driven for speed, polling for
guaranteed eventual correctness.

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
| Missed / lagged event | Schedule trigger catches the breach on its next poll | **Verified** — both triggers wired and firing |
| Duplicate or reorged event | Fresh read finds a healthy position → condition false → skip | **Verified** by the skip run: the rescue path is only reachable when the *contract* says so |
| Gas spike | KeeperHub retries with backoff rather than overpaying a temporary spike | Documented; not reproducible on demand — Sepolia sat at ~1.1 gwei throughout |
| Transaction reverts or is dropped | Retry; state is re-read first, so an already-landed rescue is not duplicated | By construction (re-read + `idempotency_key`) |
| Duplicate execution request | `execute_workflow` accepts an `idempotency_key`; replaying it within 24 h returns the original result instead of sending again | Used on the rescue run (`guardian-rescue-run-1`) |
| Org wallet out of gas | Write fails loudly and surfaces in the notification | Not hit — sponsorship covered gas; wallet balance never moved |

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
script/fund-org-wallet.sh                    top the org wallet up from the deployer
script/stage-danger.sh                       increaseDebt(400e18) — pushes into danger
script/reset-position.sh                     back to hf 1.5 between demo takes
abi/MockLendingPosition.json                 ABI for KeeperHub's web3 nodes
workflows/guardian.workflow.json             the Guardian workflow definition
docs/                                        demo script, submission draft, friction log
```

## KeeperHub surfaces used

| Surface | Use |
|---|---|
| MCP server | Entire workflow lifecycle driven by an agent: create, validate, execute, inspect |
| Blockchain Event trigger | Primary, low-latency reaction to `HealthCritical` |
| Schedule trigger | Backstop poll for missed events |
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
