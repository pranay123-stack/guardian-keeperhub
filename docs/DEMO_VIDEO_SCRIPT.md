# Guardian — demo video script

**Target: 2:30.** Two browser tabs (Etherscan on the contract, KeeperHub workflow view) and
one terminal. Stage everything before recording; the only live action is `increaseDebt`.

## Pre-flight checklist

- [ ] Position reset to safe: `cast send $POSITION_ADDRESS "resetPosition(uint256,uint256)" 1500000000000000000000 1000000000000000000000 --account guardian-deployer --rpc-url $SEPOLIA_RPC_URL`
- [ ] Guardian workflow **enabled** in KeeperHub
- [ ] Org wallet funded with Sepolia ETH (check `get_wallet_integration`)
- [ ] Etherscan tab open on the contract, **Events** sub-tab
- [ ] Terminal font large enough to read at 1080p
- [ ] Notification channel (Discord/Telegram) visible on screen

---

## 0:00 – 0:20 · The problem

> "This is a lending position with $1,500 of collateral against $1,000 of debt. Health
> factor: 1.5. Comfortable.
>
> But health factors move. If this one crosses 1.0, the position gets liquidated and I lose
> a chunk of collateral to whoever liquidates me. The window between 'getting risky' and
> 'liquidated' can be minutes — and I am not going to be watching a dashboard at 4am."

*Show:* Etherscan contract read tab, `healthFactor` returning `1500000000000000000`.

## 0:20 – 0:45 · What Guardian is

> "So I built Guardian — an autonomous agent on KeeperHub that watches this position and
> rescues it for me.
>
> It has two triggers. A blockchain event trigger on the contract's `HealthCritical` event,
> for speed. And a schedule trigger polling every few minutes as a backstop, in case an
> event is ever missed. Then it reads the health factor, checks it against a 1.2 threshold,
> and if we're in danger it sends `addCollateral` — onchain, signed by the KeeperHub org
> wallet.
>
> Critically, Guardian never holds my keys. It holds a policy."

*Show:* KeeperHub workflow graph. Trace the path with the cursor: triggers → read →
condition → write → notify.

## 0:45 – 1:05 · Stage the danger

> "Let's break it. I'll add $400 of debt to push the position into the danger zone."

*Run:*
```bash
cast send $POSITION_ADDRESS "increaseDebt(uint256)" 400000000000000000000 \
  --account guardian-deployer --rpc-url $SEPOLIA_RPC_URL
```

> "Health factor just dropped from 1.5 to 1.07. That's below the 1.2 danger threshold, and
> the contract emitted `HealthCritical`. I haven't touched Guardian — it's on its own now."

*Show:* Etherscan Events tab, the fresh `DebtIncreased` and `HealthCritical` logs.

## 1:05 – 1:35 · Guardian acts

> "And there it goes."

*Show:* KeeperHub execution view populating step by step. Pause on each:

- Trigger fired — `HealthCritical`
- Read `healthFactor()` → `1071428571428571428`
- Condition `hf < 1.2e18` → **true**
- Write `addCollateral(700e18)` → tx hash

> "Notice it re-read the health factor from the contract instead of trusting the number in
> the event. An event tells Guardian something changed; the contract is the source of truth.
> That's what makes this safe to replay — a duplicate or reorged event finds a healthy
> position and correctly does nothing."

## 1:35 – 2:00 · Proof onchain

> "Here's the transaction on Etherscan. Sent by the KeeperHub org wallet, calling
> `addCollateral` with 700. Gas used, right there. This is a real transaction on Sepolia —
> not a simulation."

*Show:* Etherscan transaction page. Highlight From (org wallet), the decoded input, gas used,
and the `CollateralAdded` event.

> "And the position: health factor 1.571. Back above the threshold. Rescued, with no human
> in the loop."

*Show:* `healthFactor` read → `1571428571428571428`.

## 2:00 – 2:20 · Audit trail

> "Every decision is auditable. This is Guardian's own execution record, rendered from
> KeeperHub's API — trigger, the value it read, the branch it took, the transaction it sent,
> gas used, resulting health factor, timestamps.
>
> When an agent is authorized to spend money on my behalf, 'it worked' isn't good enough. I
> need to see *why* it decided to act."

*Run:*
```bash
node script/render-audit.mjs <executionId>
```

*Show:* the rendered audit trail.

## 2:20 – 2:30 · Close

> "Guardian: liquidation protection as an autonomous agent. Event-driven, with a polling
> backstop. Retries and gas handling from KeeperHub. Full audit trail. And it never holds my
> keys.
>
> Contract and workflow JSON are in the repo. Thanks for watching."

---

## If a retake is needed

`resetPosition(1500e18, 1000e18)` returns the contract to the opening state. The workflow
needs no changes between takes.

## Optional B-roll (only if under time)

The x402 side: an external agent calls Guardian's paid health-check workflow, gets a 402
challenge, auto-pays a few cents, receives the result. Cut this first if you're over 2:30 —
the core rescue loop is the story.
