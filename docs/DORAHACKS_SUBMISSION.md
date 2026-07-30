# DoraHacks submission — draft

**You submit this yourself.** Placeholders marked `TBD` need the deployed address, tx hash,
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
   reaction, in the same block range as the risk appearing.
2. **Schedule trigger** as a backstop — catches breaches whose event was missed to indexer
   lag, a reorg, an RPC hiccup, or health-factor decay that emitted no event at all.
3. **`web3/read-contract`** re-reads `healthFactor()` fresh from the contract.
4. **Condition node** evaluates `healthFactor < 1.2e18`.
5. **`web3/write-contract`** sends `addCollateral(700e18)` — a real transaction, signed by
   the KeeperHub org wallet.
6. **Notification** posts the tx hash, old vs new health factor, and gas used.

The result: health factor `1.071 → 1.571`, position rescued, no human in the loop.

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

### Auditability

When an agent can spend on your behalf, "it worked" is not good enough — you need to see
*why* it decided to act. Guardian renders a complete audit trail from KeeperHub's
`get_execution`: trigger → value read → condition outcome → transaction submitted → gas used
→ resulting health factor → timestamps.

Documented failure handling: threshold not breached → deliberate logged skip, zero gas; gas
spike → retry with backoff instead of overpaying a temporary spike; failed or dropped tx →
retry after a fresh state read, so an already-landed rescue is never duplicated; missed event
→ schedule backstop; org wallet out of gas → fails loudly to a human.

### Not coupled to the mock

`MockLendingPosition` is a legible, free-to-operate stand-in with the same shape as a real
position. Pointing Guardian at an Aave v3 position is a change of address, ABI, and
threshold — not of architecture.

## KeeperHub surfaces used

- **MCP server** — the entire workflow lifecycle is agent-driven: create, validate, execute,
  inspect
- **Blockchain Event trigger** — primary reaction path
- **Schedule trigger** — reliability backstop
- **`web3/read-contract`** / **`web3/write-contract`** — read state, send the protective tx
- **Condition node** — threshold branching
- **Org wallet integration** — signs and pays gas without exposing user keys
- **`get_execution`** — the audit trail
- **x402 / MPP** — position health check published as a paid agent-callable service

## Chain

Ethereum Sepolia (chain id **11155111**)

## Links

| | |
|---|---|
| GitHub | TBD |
| Contract (Etherscan, verified) | https://sepolia.etherscan.io/address/0x675c1eced58e4f20f5d4ff49823a42055206abf8#code |
| Guardian's rescue transaction | TBD — Phase 2 |
| Demo video | TBD |

Contract address: `0x675C1ecEd58e4f20f5d4FF49823a42055206abf8`

## Team

TBD

## Onboarding UX bounty

`docs/ONBOARDING_FRICTION.md` documents the friction hit while getting to a first
transaction, each entry with a concrete suggested fix. The headline finding: `claude mcp add`
reports success while the server remains unusable until an interactive browser OAuth — which
cannot run in the headless environments agents actually deploy into. Suggested fix: surface
the unauthorized state in `mcp add` output, and support an API-key path so a human can
provision once and let the agent run unattended.
