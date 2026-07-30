# Guardian — demo video script (SHORT, 2:30)

**This is the conservative cut.** For the stronger, proof-led 4-minute version see
[`DEMO_VIDEO_SCRIPT.md`](DEMO_VIDEO_SCRIPT.md). Shoot that one unless you are tight on time.

**Target: 2:30.** Two browser tabs (Etherscan on the contract, KeeperHub workflow view) and
one terminal. Stage everything before recording; the only live action is `increaseDebt`.

## Pre-flight checklist

- [ ] **`./script/reset-position.sh` — MANDATORY, not optional.** Trigger-autonomy testing
      inflated collateral to `2236e18`. From that state `increaseDebt(400e18)` lands at
      HF `1.2422`, which is *above* the 1.2 threshold — no `HealthCritical`, and Guardian
      correctly does nothing. Reset restores `1500/1000`, so staging danger gives HF `1.0714`
      and the demo works.
- [ ] Guardian workflow `9g9l8cvag0dictvllfvtw` **enabled** in KeeperHub
- [ ] Org wallet: no funding needed — KeeperHub gas-sponsors the write (`sponsored: true`)
- [ ] Etherscan tab open on the contract, **Events** sub-tab
- [ ] Terminal font large enough to read at 1080p
- [ ] Email inbox for the rescue notification visible on screen (`NOTIFY_EMAIL`)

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
> It's driven by a blockchain event trigger on the contract's `HealthCritical` event, so it
> reacts the moment the risk appears. Then it reads the health factor, checks it against a
> 1.2 threshold,
> and if we're in danger it sends `addCollateral` — onchain, signed by KeeperHub's
> non-custodial Turnkey wallet.
>
> Critically, Guardian never holds my keys. It holds a policy."

*Show:* KeeperHub workflow graph. Trace the path with the cursor: trigger → read →
condition → write → notify.

**Do not claim the schedule trigger provides a backstop.** It is present in the workflow but
never fires — KeeperHub's scheduler does not run cron on this account, which we proved with a
control experiment. The event trigger *is* verified to fire unattended. If a judge asks about
the second trigger node, that finding is a strength, not a gap: it is written up as the most
serious entry in `docs/ONBOARDING_FRICTION.md`.

## 0:45 – 1:05 · Stage the danger

> "Let's break it. I'll add $400 of debt to push the position into the danger zone."

*Run:*
```bash
./script/stage-danger.sh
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

> "Here's the transaction on Etherscan — status success, and there's the gas used. It called
> `addCollateral` with 700. This is a real transaction on Sepolia, not a simulation."

*Show:* the Etherscan page for the transaction **this run just produced** — take its hash from
the KeeperHub execution view, not from these notes. Highlight the success status, gas used, and
the `CollateralAdded` event in the logs.

Quote whatever block and gas *your* run reports rather than the numbers in this script; they
will differ. If the live run fails for any reason, the original verified rescue is
[`0xca6f6b40…f999e68`](https://sepolia.etherscan.io/tx/0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68)
(block `11380354`, gas `80274`) and can stand in — say so if you use it.

Do **not** say "sent by the org wallet" — KeeperHub relayed this with sponsored gas, so `from`
is a KeeperHub relayer and `to` is a relay wrapper. The `CollateralAdded` log is the clean
on-camera proof that the call reached our contract.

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

*Run:* (grab the execution id from the KeeperHub **Runs** tab first — KeeperHub has no
execution-listing API, so the id must come from the UI or from `execute_workflow`'s response)

```bash
node script/render-audit.mjs <executionId>
```

Have the id copied to your clipboard **before** recording. There is no "latest execution"
shortcut — the command errors without an id, and you do not want to discover that on camera.

*Show:* the rendered audit trail. Pause on the GAS block — it reconciles against
`eth_getTransactionReceipt` rather than trusting the reported value — and on the FAILURE
MODES list, where a filled dot marks what this run actually exercised and a hollow one what
is handled but untriggered. Nothing is over-claimed.

*Optional line, if you want to name the sponsorship subtlety:*

> "Worth pointing out — KeeperHub relayed this with sponsored gas, so on Etherscan the `to`
> address is a relay wrapper, not my contract. Guardian verifies by tracing the executed call
> frame instead. If you checked `tx.to` you'd wrongly think nothing happened."

## 2:20 – 2:30 · Close

> "Guardian: liquidation protection as an autonomous agent. Event-driven, verified firing
> with no human in the loop. Gas sponsored by KeeperHub. Full audit trail. And it never holds
> my keys.
>
> Contract and workflow JSON are in the repo. Thanks for watching."

---

## If a retake is needed

`resetPosition(1500e18, 1000e18)` returns the contract to the opening state. The workflow
needs no changes between takes.

## Optional B-roll (only if under time)

The x402 side — Guardian's diagnosis sold per call:

```bash
node script/kh.mjs call search_workflows '{"sort":"recent"}'
# -> position-health-check  $0.02  read   (first of 83 listings)

node script/kh.mjs call call_workflow '{"slug":"position-health-check","inputs":{"positionAddress":"0x675C1ecEd58e4f20f5d4FF49823a42055206abf8"}}'
# -> 402 Payment Required + full x402 v2 challenge
```

> "Guardian protects my position. Its diagnosis is also a product — listed on KeeperHub's
> marketplace at two cents a call. Any other agent can discover it and buy a health check.
> Here's the x402 challenge it hands back."

Be accurate about what you show: the listing is live and priced, discovery works, and the
call loop is verified — but settlement is Base mainnet in real USDC, so the signature step
was not exercised in this build. Say "here is the payment challenge", not "watch it pay".

Cut this first if you are over 2:30 — the rescue loop is the story.
