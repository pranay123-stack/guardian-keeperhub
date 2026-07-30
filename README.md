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

**6 — Create the workflow, then stage and fire the demo.**

<!-- PHASE-2-PENDING: exact commands land here once schemas are read -->

```bash
cast send $POSITION_ADDRESS "increaseDebt(uint256)" 400000000000000000000 \
  --account guardian-deployer --rpc-url $SEPOLIA_RPC_URL
```

## Failure modes Guardian handles

<!-- PHASE-3-PENDING: confirm each against real get_execution output -->

| Failure | Guardian's response |
|---|---|
| Threshold not breached | Condition goes false; no transaction, no gas spent. Logged as a deliberate skip, not an error |
| Gas spike | Retry with backoff rather than overpaying into a temporary spike |
| Transaction reverts or is dropped | Retry; state re-read first, so a rescue that already landed is not duplicated |
| Missed / lagged event | Schedule trigger catches the breach on its next poll |
| Duplicate or reorged event | Fresh read finds a healthy position; condition false; skip |
| Org wallet out of gas | Write fails loudly and surfaces in the notification — the one case needing a human |

## Repository layout

```
src/MockLendingPosition.sol                  the demo target
test/MockLendingPosition.t.sol               14 tests incl. fuzz, covering the exact demo path
script/DeployMockLendingPosition.s.sol       forge deploy script
script/deploy.sh                             keystore-signed deploy + verify + balance precheck
script/verify.sh                             standalone Etherscan verification
abi/MockLendingPosition.json                 ABI for KeeperHub's web3 nodes
workflows/                                   exported KeeperHub workflow JSON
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

## License

MIT
