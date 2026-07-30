# Guardian — demo video script (4:00)

**Proof-led cut.** It opens on a transaction nobody sent, then earns it. The centrepiece is
something most agent demos cannot do: *proving* autonomy instead of asserting it.

A conservative 2:30 version is at [`DEMO_VIDEO_SCRIPT_SHORT.md`](DEMO_VIDEO_SCRIPT_SHORT.md).

---

## Why this structure

Every hackathon agent demo says "it runs autonomously." A judge has no way to tell that from a
button press off-camera. So this video spends 45 seconds *proving* it with on-chain evidence
that could not have been faked, and that is the segment they'll remember.

The three things worth their attention, in order:

1. **Autonomy you can verify** — six transactions, ~12 seconds apart, from an agent nobody touched.
2. **Idempotency by construction** — Guardian re-reads state before spending, so a replayed event can't double-spend.
3. **Rigour under adversity** — the platform's scheduler silently doesn't run, and we proved it rather than shipping a claim.

---

## Pre-flight checklist

- [ ] **`./script/reset-position.sh` — MANDATORY.** Autonomy testing inflated collateral to
      `2236e18`. From there `increaseDebt(400e18)` lands at HF `1.2422`, *above* the 1.2
      threshold — no `HealthCritical`, and Guardian correctly does nothing. Reset restores
      `1500/1000` so staging danger gives `1.0714`.
- [ ] Guardian workflow `9g9l8cvag0dictvllfvtw` **enabled**
- [ ] **Tab A** — Etherscan contract **Events** tab (this is the hero shot; the `+5.0` loop lives here)
      `https://sepolia.etherscan.io/address/0x675c1eced58e4f20f5d4ff49823a42055206abf8#events`
- [ ] **Tab B** — KeeperHub workflow graph
- [ ] **Tab C** — the rescue transaction
      `https://sepolia.etherscan.io/tx/0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68`
- [ ] Terminal, large font, in the repo root
- [ ] No funding needed — KeeperHub gas-sponsors the write

---

## 0:00 – 0:25 · Cold open

*Show:* **Tab C**, the rescue transaction, already loaded. Full screen. Say nothing for a beat.

> "This transaction moved collateral into a lending position on Sepolia, four seconds after
> that position became unsafe.
>
> I didn't send it. I wasn't at my desk. Nothing in my terminal ran.
>
> An agent called Guardian watched the position, decided it was in danger, and acted — and for
> the next four minutes I'm going to show you how it works, and then prove to you that it
> really is running on its own. Because every agent demo claims that, and almost none of them
> can show it."

*Why this works:* you've made a claim a judge will be sceptical of, and promised to settle it.
That buys attention for the whole video.

## 0:25 – 0:50 · The problem

> "A leveraged lending position needs a babysitter. Your health factor drifts with the market.
> Cross 1.0 and you're liquidated — you lose five to ten percent of your collateral to
> whoever liquidates you.
>
> The window between 'getting risky' and 'liquidated' can be a single block.
>
> Your options today are all bad. Watch a dashboard forever. Set a price alert and hope you're
> awake. Or hand your keys to a custodial bot and trust it."

*Show:* the contract on Etherscan, `healthFactor` reading `1500000000000000000`.

> "Guardian is a fourth option: an agent that holds a *policy* instead of your keys."

## 0:50 – 1:20 · How it works, and the one decision that matters

*Show:* **Tab B**, workflow graph. Trace with the cursor: trigger → read → condition → write → notify.

> "It's event-driven. A blockchain event trigger on the contract's `HealthCritical` event, so
> Guardian reacts in the same block range the risk appears in — not on a polling interval.
> Then it reads the health factor, checks it against a 1.2 threshold, and if we're in danger it
> sends `addCollateral`, signed by KeeperHub's non-custodial Turnkey wallet.
>
> Here's the decision I'd point at if you only remember one thing.
>
> The event *already contains* the health factor. Guardian ignores it. It goes back to the
> contract and reads the value fresh, and decides on that.
>
> That's not defensive boilerplate — it's what makes this safe to run unattended. A duplicate
> event, a log replayed from a reorged block, a stale queued trigger: all of them find a healthy
> position and correctly do nothing. The workflow is idempotent by construction rather than by
> lock. Events are a hint that something changed. The chain is the truth."

*Judges notice this.* It's the difference between a demo and something you'd point at real money.

## 1:20 – 2:05 · Live: break it, watch it recover

> "So let's break it."

*Run:*
```bash
./script/stage-danger.sh
```

> "I've added four hundred of debt. Health factor just fell from 1.5 to 1.07 — below the
> threshold — and the contract emitted `HealthCritical`.
>
> That's the last thing I do. From here Guardian is on its own."

*Show:* **Tab A**, Events tab, the fresh `DebtIncreased` and `HealthCritical` logs.

*Then:* **Tab B**, KeeperHub execution view populating. Call out each step as it lands:

> "Trigger fired. Reading the health factor — one point oh seven. Condition: true. And there's
> the write going out."

*Show:* the new transaction on Etherscan.

> "Real transaction, Sepolia, status success. There's the `CollateralAdded` log — that's the
> proof it reached my contract. And the position now reads 1.571. Back above the threshold.
> Rescued, with nobody in the loop."

**On camera, do not say "sent by the org wallet."** KeeperHub relayed this with sponsored gas,
so `from` is a KeeperHub relayer and `to` is a relay wrapper. Point at the `CollateralAdded`
log — that's the clean proof. Quote *your* run's block and gas, not the numbers in this script.

## 2:05 – 2:50 · The proof — this is the segment that wins

> "Now — everything you just saw, I started. I ran a script. A sceptical judge should not be
> convinced yet, and I wouldn't be either.
>
> So here's how I actually proved Guardian runs unattended.
>
> KeeperHub gives you no way to list executions through its API — so 'did it fire on its own?'
> is genuinely unanswerable there. I needed a witness that couldn't be faked. So I used the
> chain itself.
>
> I built a control workflow, triggered on the `CollateralAdded` event, whose action *emits*
> `CollateralAdded`. Deliberately self-retriggering. If event automation is real, it runs away.
> If it isn't, nothing happens."

*Show:* **Tab A**, Etherscan **Events** tab. Scroll to the run of `+5.0` events and let it sit.

> "It ran away.
>
> Six transactions. Blocks 11380781 through 11380795 — about twelve seconds apart. Each one
> adding five, health factor climbing 1.5793, 1.5829, 1.5864, 1.5900, 1.5936, 1.5971.
>
> I sent none of them. I touched nothing. The only thing I did was disable the workflow — and
> the chain went quiet.
>
> That's not a claim about autonomy. That's autonomy, on a public ledger, permanently, where
> anyone can check it."

*Why this lands:* it's visual, unforgeable, and it demonstrates experimental thinking rather
than feature-building — which is much rarer in a hackathon.

## 2:50 – 3:15 · Audit trail, and a trap we caught

> "When an agent can spend on your behalf, 'it worked' isn't good enough. You need to see *why*
> it decided to act."

*Run:* (id copied to clipboard beforehand — there is no "latest" shortcut)
```bash
node script/render-audit.mjs <executionId>
```

> "Trigger, the value it read, the branch it took, the transaction, gas reconciled against the
> actual receipt, the resulting health factor, timestamps."

*Show:* the rendered trail. Pause on the failure-modes block.

> "Filled dots are what this run actually exercised. Hollow ones are handled but untriggered.
> Nothing in here is over-claimed.
>
> And one trap worth flagging: KeeperHub sponsored the gas, which means on Etherscan this
> transaction's `to` address is a relay wrapper — not my contract. If you verified naively, by
> checking `tx.to`, you'd conclude the rescue never happened. Guardian verifies by tracing the
> executed call frame instead. That behaviour isn't documented anywhere; we found it by reading
> receipts."

## 3:15 – 3:40 · It's also a product

> "One more thing. Guardian protects my position — but the *diagnosis* is worth something to
> anyone else running one."

*Run:*
```bash
node script/kh.mjs call search_workflows '{"sort":"recent"}'
```

> "It's listed on KeeperHub's marketplace at two cents a call. Any other agent can discover it
> and buy a health check on any position."

*Run:*
```bash
node script/kh.mjs call call_workflow '{"slug":"position-health-check","inputs":{"positionAddress":"0x675C1ecEd58e4f20f5d4FF49823a42055206abf8"}}'
```

> "And there's the x402 payment challenge it hands back — exact scheme, USDC, price, pay-to
> address. That's the agent-to-agent payment rail, live."

**Accuracy:** say "here's the payment challenge", **not** "watch it pay". Settlement is Base
mainnet in real USDC and was deliberately not exercised. If asked, say so — it's a scoping
decision, not a gap.

## 3:40 – 4:00 · Close

> "Guardian: liquidation protection as an autonomous agent. Event-driven, and I showed you the
> receipts for that. Idempotent by construction, so it can't double-spend on a replayed event.
> Fully audited. Gas sponsored. And it never touches my keys.
>
> One last thing. Along the way I found that KeeperHub's scheduler doesn't fire cron triggers
> at all — I proved it across three configurations, and a workflow that reports every green
> light silently never runs. That, and sixteen other findings, are written up in the repo as
> feedback rather than complaints.
>
> I could have shipped 'event-driven with a polling backstop' and nobody would have caught it.
> I'd rather tell you exactly what works.
>
> Everything's on GitHub. Thanks for watching."

*Why end here:* honesty about a limitation, immediately after proving the core claim, reads as
confidence. It also plants the onboarding-UX bounty without pitching it.

---

## Retakes

`./script/reset-position.sh` returns the contract to `1500/1000`. The workflow needs no changes.

## If you run long

Cut in this order:

1. **3:15–3:40 (x402)** — strongest standalone segment, weakest link to the core story.
2. **2:50–3:15 (audit trail)** — keep the sponsorship trap line, drop the render walkthrough.
3. Tighten **0:25–0:50** — judges know what liquidation is.

**Never cut 2:05–2:50.** The proof segment is the reason this video beats a generic agent demo.

## The one number to get right on camera

If you fluff a figure, fluff any of them except this: **six transactions, ~12 seconds apart,
that you did not send.** That's the whole argument.
