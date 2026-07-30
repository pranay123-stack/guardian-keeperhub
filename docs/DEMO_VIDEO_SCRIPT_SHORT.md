##
[0:00 — Screen: KeeperHub workflow canvas, Guardian's 8 nodes]

"Most agent demos stop at a decision — the agent figures out something's wrong and sends an alert. But an alert doesn't save a position from liquidation. 

Someone still has to act. 


This is Guardian: an autonomous agent that doesn't just detect a failing onchain position — it executes the rescue transaction itself, onchain, through KeeperHub."



"Here's how it's built. An onchain event triggers the workflow. It reads the position's health factor, checks it against a liquidation threshold, and branches: 
if the position is safe, it stops. If it's in danger, it adds collateral to rescue it — and logs everything. No human in the loop."





##
[0:35 — Screen: terminal]

"Let me run it live. First, the current state of the position."

[run: healthFactor() read]

"Health factor is one-point-five. Anything above one is solvent, and our danger threshold is one-point-two — so this position is healthy. Now here's a detail I want to show first, because it matters: a good agent has to know when not to act."













##
[1:00 — Screen: KeeperHub, manually show a run on the healthy position, land on the skip/false branch]

"When I run Guardian against this healthy position, it reads the health factor, evaluates the condition — false — and stops. Zero transactions. No collateral added, no gas spent. Guardian only acts when acting is correct. That skip path is as important as the rescue, and it's verified."






##
[1:30 — Screen: terminal, increaseDebt]

"Now let's create a real crisis. The borrower takes on more debt, pushing the position toward liquidation."

[run: increaseDebt(400e18)]

[run: healthFactor() read]

"One-point-zero-seven. We've crossed below the one-point-two threshold — the position is now in danger. And critically, that same transaction emitted a HealthCritical event onchain. That event is Guardian's trigger. I'm not going to click anything. Watch it react on its own."




##
[2:00 — Screen: KeeperHub Runs tab, the fresh unattended execution]

"There it is. Guardian just fired — triggered purely by the onchain event, with no manual input. It re-read the health factor, hit the danger branch, and executed an addCollateral transaction. Eight nodes, start to finish, in about sixteen seconds — fully autonomous."




##
[2:25 — Screen: Etherscan, rescue tx page]

"And this is the part that matters most — the proof onchain. Here's the rescue transaction on Sepolia. Status: success. Real gas used. Submitted through KeeperHub's execution layer, with its gas estimation and retry handling behind it. This is not a mock or a simulation. It's a real transaction, sent by the agent."




##
[2:50 — Screen: terminal, final health read]

"Let me confirm the outcome."

[run: healthFactor() read]

"One-point-five-seven. The position is back to safety — pulled out of the danger zone automatically, in the same block the risk appeared."



##
[3:05 — Screen: audit renderer output (render-audit.mjs)]

"And because reliability means being able to prove what happened, Guardian produces a full audit trail for every run: the trigger, the value it read, the decision it made, the transaction it submitted, the gas it used, and the final outcome — with a timeline. Every claim I've made is reconstructable from onchain data."




##
[3:25 — Screen: Etherscan Events tab, the six +5.0 entries]

"This also isn't a one-time fluke. Here's a run of consecutive rescues Guardian executed completely unattended — each one a real onchain transaction, no human involved. That's the unforgeable signal that it's genuinely autonomous."



##
[3:40 — Screen: honesty beat — back on the canvas, or a slide]

"One honest note: I tested a scheduled polling backstop as a second safety net, and I found KeeperHub's schedule trigger doesn't fire unattended today — I proved it with a controlled experiment and documented it. But for liquidation protection, event-driven is actually the right design, not a fallback: a polling agent leaves a window where a position can cross from safe to liquidated between checks. Guardian reacts in the same block the risk appears. There is no window."



##
[3:55 — Screen: x402 marketplace listing]

"Finally — Guardian is also published as a paid service on KeeperHub's marketplace. Other agents can call its health check over x402 for two cents a call. So it's both a consumer of onchain execution and a provider of it."



##
[4:10 — Screen: title card or canvas]

"Guardian: an agent that reads onchain, decides, and — the hard part — actually executes onchain to protect real value. Verified autonomous. Fully auditable. Running on KeeperHub."


##
[End — ~4:10]