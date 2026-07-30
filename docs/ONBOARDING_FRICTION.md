# KeeperHub onboarding — friction log

Written while building Guardian, in the order the friction was actually hit. Aimed at the
Onboarding UX bounty. Every entry is something that cost real time, with a concrete
suggested fix.

> **Status:** entries 1–2 are confirmed from this build. Entries below the divider are open
> questions to confirm or delete once the MCP connection is live — they are not yet claims.

---

## 1. `claude mcp add` succeeds headless, but the server is unusable until an interactive OAuth

**What happened.** `claude mcp add --transport http keeperhub https://app.keeperhub.com/mcp`
returned success and wrote to config. It looked done. It wasn't — every tool call fails until
a browser OAuth completes, and that flow cannot run in a non-interactive session. An agent
following the docs top-to-bottom gets a green checkmark and then a wall.

**Why it matters.** KeeperHub's whole pitch is agent-operated workflows. The most likely
first-run environment is therefore an agent session — CI, a headless container, a background
worker — which is exactly where the flow dead-ends. The failure also *reads* like a
capability problem rather than an auth problem, so the natural next move is to go looking for
the wrong bug.

**Suggested fix.** Have `mcp add` print the auth state it just created:

```
Added HTTP MCP server keeperhub → https://app.keeperhub.com/mcp
⚠ Not yet authorized. Run /mcp and complete browser sign-in before calling any tool.
```

Better, for headless use: support a `KEEPERHUB_API_KEY` env var as an alternative to OAuth,
so an agent can be provisioned once by a human and then run unattended. This is the single
highest-value onboarding change I'd make — it turns "agent-operated" from aspiration into
something that works in the environments agents actually run in.

## 2. `claude mcp list` health check races its own output

**What happened.** Immediately after adding the server, `claude mcp list | grep -i keeperhub`
returned nothing; a moment later the same command showed
`keeperhub: ... - ! Needs authentication`. The health check populates rows asynchronously, so
scripted checks are flaky.

**Why it matters.** Minor, but it briefly looked like the `add` had silently failed, which
sent me to inspect `~/.claude.json` by hand. (This is a Claude Code behavior rather than a
KeeperHub one — noted here for completeness, and worth flagging upstream.)

**Suggested fix.** Flush a row per server before the health probe resolves, or offer
`--json` with a deterministic `authStatus` field for scripting.

---

<!-- Below this line: to confirm against the live MCP connection, then keep or delete.
     Do not publish these as findings until verified. -->

## Open questions to verify once connected

- **Org wallet discoverability.** Is it obvious *before* building a workflow that write
  actions need a funded org wallet, distinct from any deploy wallet? If that requirement only
  surfaces as a runtime failure on the write node, that's a costly late discovery — and the
  fix is a create-time validation warning.
- **Schema discoverability.** Does `list_action_schemas` give enough to build
  `web3/write-contract` correctly on the first try — ABI format, argument encoding, how the
  network is specified? Any field whose format has to be reverse-engineered from a validation
  error is a doc gap.
- **Condition node handles.** Are the true/false `sourceHandles` documented, or discovered by
  trial? Mis-wiring a branch is silent and severe: a workflow that looks correct but sends
  money on the wrong condition.
- **`validate_workflow` coverage.** Does it catch unfunded wallets, bad ABIs, unwired
  handles, and unreachable nodes — or only structural errors? The more it catches
  pre-execution, the fewer wasted onchain attempts.
- **Event trigger backfill.** On enabling an event trigger, are historical events replayed?
  For a financial action that distinction is critical — a replayed `HealthCritical` from last
  week must not trigger a live rescue. Guardian defends against this by re-reading state, but
  the default behavior should be documented loudly.

## If any of these yields a real fix

Draft a PR against the KeeperHub repo — docs for the org-wallet prerequisite and event-trigger
backfill semantics are the most likely candidates, since both are cheap to fix and both can
cost a builder an onchain transaction to discover.
