# KeeperHub: two findings from building an autonomous agent

**Context:** built "Guardian", a liquidation-protection agent, on KeeperHub during the Agents
Onchain Hackathon. Cold start (no account) through to a landed Sepolia transaction. Most of the
platform worked well — the MCP surface covers the whole workflow lifecycle, `create_workflow`'s
validation errors are among the best I've used, and gas sponsorship meant the rescue cost
nothing.

Two findings cost hours and are worth fixing, because they compound: one makes automation
silently not run, and the other makes that impossible to notice.

Everything below is reproducible. Workflow IDs and transaction hashes are real.

---

## Finding 1 — Schedule triggers never fire

### What I expected

From `list_action_schemas`:

```json
{ "triggerType": "Schedule",
  "description": "Time-based scheduled trigger using cron expressions",
  "requiredFields": {
    "scheduleCron": "string - Cron expression (e.g., \"*/5 * * * *\" for every 5 minutes ...)" },
  "optionalFields": { "scheduleTimezone": "string - Timezone (e.g., \"UTC\")" } }
```

And from `create_workflow`'s description:

> Workflows are created disabled by default; pass `enabled=true` to make **schedule**/event/
> block/webhook triggers fire immediately.

So: set `scheduleCron`, set `enabled: true`, and the workflow runs on a cron. My agent used
`*/5 * * * *` — the schema's own example.

### What happened

It never ran. No error, no warning, no execution record, no `402`. `get_workflow` reported
`enabled: true`, `deactivatedAt: null`, and the cron stored exactly as written.

### The controlled experiment

The first hypothesis was my own mistake — my workflow had *two* trigger nodes (Event +
Schedule), so perhaps only one gets armed. Ruling that out took three configurations:

| # | Configuration | Result |
|---|---|---|
| 1 | `*/5 * * * *` Schedule **+** Event trigger, both → same action | Never fired |
| 2 | `*/2 * * * *` Schedule **only**, single trigger, one write action | Never fired across 3 consecutive boundaries |
| 3 | `56 * * * *` Schedule only — *hourly form*, matching KeeperHub's own seeded "Aave Health Factor Monitor" (`0 * * * *`), timed to fire ~4 min out | Never fired; watched 5 min past the boundary |

All three had `enabled: true`, `deactivatedAt: null`, valid stored cron, and
`scheduleTimezone: "UTC"`.

**The control that matters:** configuration 2, executed *manually*, succeeded immediately and
landed a real transaction —
[`0x2da2d8f8ef0a5aab29c1b722169327c722762536e8a637b26c4f8ae77aa8565e`](https://sepolia.etherscan.io/tx/0x2da2d8f8ef0a5aab29c1b722169327c722762536e8a637b26c4f8ae77aa8565e).
Same workflow, same wallet, same ABI, same network. The action path is fine; only the scheduler
is absent.

**Event triggers, by contrast, work perfectly.** A control workflow triggered on
`CollateralAdded` whose action emits `CollateralAdded` self-retriggered as designed — on-chain
collateral moved `2206 → 2211 → 2216 → 2226 → 2231e18` in `+5e18` steps with zero manual input.
Unattended event automation is real and fast.

**A second, independent signal.** `delete_workflow` refuses with `409 {"hasExecutions": true}`
for any workflow that has ever run. The two manually-executed test workflows hit that 409. The
hourly-form workflow, which only ever had a schedule, **deleted cleanly** — so the scheduler
never even produced a *failed* execution record. It isn't firing and erroring; it isn't firing.

### Why this one hurts

The whole value proposition is unattended operation. A monitoring workflow shows every green
light — `validate_workflow` returns `valid: true`, `enabled: true`, correct cron — and then
silently does nothing. A builder would reasonably ship it believing it was live, and only
discover otherwise when the thing it was watching for actually happened.

For an agent authorised to move money, "believed to be running" versus "running" is the whole
game.

### Proposed fixes

1. **If cron is plan-gated, say so at create time.** KeeperHub already does this beautifully
   elsewhere — asking for the `HTTP Request` action returns:

   ```json
   { "code": "upgrade_required",
     "violations": [{ "featureId": "action.http-request", "requiredPlan": "pro" }] }
   ```

   That is clear, machine-readable, and arrives before any work is wasted. Applying the same
   pattern to `trigger.schedule` would have made this a five-second discovery.

2. **Make scheduler state observable.** Add `nextScheduledRun` (or `schedulerStatus`) to
   `get_workflow`, so "armed" is a fact you can check rather than an assumption. Today there is
   no way to distinguish *scheduled* from *silently inert*.

3. **Add `requiredPlan` to `list_action_schemas` entries**, mirroring the `status` field chains
   already carry (`stable` / `experimental` / `deprecated`). The pattern exists; triggers and
   actions just lack the equivalent, so an agent cannot design within its entitlements.

---

## Finding 2 — Executions cannot be enumerated, so unattended runs are invisible

### What I expected

`get_workflow` accepts `includeExecutions: true`. I expected execution history back — the
obvious way to answer "did my scheduled workflow run?"

### What happened

The response contains **no `executions` key at all**. Not an empty array — absent. Verified
against a workflow with a known, non-empty execution history:

```
keys: category, chain, createdAt, ..., workflowType     # no "executions"
executions field: None
```

There is no `list_executions` tool among the 35 exposed. `get_execution` works, but requires an
`executionId` you can only obtain from `execute_workflow`'s response — that is, **only for runs
you started yourself**.

Consequence: any run the *platform* triggers is undiscoverable through the API.

### Why the two findings compound

Finding 1 is hard to diagnose precisely *because* of finding 2. "Did the schedule fire?" is the
first question anyone asks, and it is unanswerable through the API. My audit tooling initially
polled `includeExecutions` and reported zero — which was indistinguishable from "no runs
happened", and would have read the same way for a workflow running perfectly.

I ultimately had to use **on-chain state as a side channel**: give each test workflow a write
action with a distinctive amount (`+3e18`, `+5e18`, `+7e18`) and watch the contract. That works,
but it requires a workflow that writes on-chain — a purely read-only or notification workflow
has no observable signal at all, and its unattended behaviour cannot be verified by any means.

It also undercuts the audit-trail story. An agent that can spend on your behalf should be able
to audit its own unattended actions, and right now it cannot see them.

### Proposed fixes

1. **Honour `includeExecutions`**, or add `list_executions(workflowId, limit, since, status)`.
   Either turns a multi-hour investigation into one call.
2. **Silent parameter drops are worse than errors.** `includeExecutions` is accepted and
   ignored. Rejecting unknown/unsupported parameters — as `create_workflow` already does so
   well with `UNKNOWN_FIELD` — would have flagged this instantly.

---

## Smaller related note

`delete_workflow` returns `409 {"error": "Workflow has execution history. Delete executions
first...", "hasExecutions": true}`, but no tool deletes executions. Combined with
`validate_workflow` requiring an already-created workflow (so iterating on a design creates
drafts), an agent refining a workflow accumulates permanent debris it has no way to clear.
Soft-delete/archive, or cascade on explicit confirmation, would fix it.

---

## Where a PR would go

The two highest-value fixes are documentation-only and low-risk:

- **Trigger plan-gating + scheduler observability** — the `list_action_schemas` payload, adding
  `requiredPlan` to trigger/action entries, and `nextScheduledRun` on `get_workflow`. Server-side.
- **`includeExecutions`** — either implement it or drop it from the accepted parameter set.

If schedule triggers are working as intended and this is account- or plan-specific, then the
whole thing reduces to a documentation fix: state the entitlement in `list_action_schemas` and
return `upgrade_required` at create time, exactly as the `HTTP Request` action already does.

Happy to open a PR against whichever repo owns the MCP schema payload if that is useful —
flagging here first rather than sending an unsolicited change.

---

## Reproduction summary

| | |
|---|---|
| Chain | Ethereum Sepolia (`11155111`) |
| Contract | [`0x675C1ecEd58e4f20f5d4FF49823a42055206abf8`](https://sepolia.etherscan.io/address/0x675c1eced58e4f20f5d4ff49823a42055206abf8#code) (verified) |
| Schedule control, manual run | [`0x2da2d8f8…8565e`](https://sepolia.etherscan.io/tx/0x2da2d8f8ef0a5aab29c1b722169327c722762536e8a637b26c4f8ae77aa8565e) — succeeded |
| Schedule control, unattended | Never fired (`*/2`, `*/5`, and hourly form) |
| Event control, unattended | Fired repeatedly, `2206 → 2231e18` in `+5e18` steps |
| Agent's own rescue tx | [`0xca6f6b40…f999e68`](https://sepolia.etherscan.io/tx/0xca6f6b40630612ffe249fe06238f80cede4cde51b2e9823672dd2f130f999e68) |

Full build log of every rough edge hit, including the eight that preceded these:
[`ONBOARDING_FRICTION.md`](ONBOARDING_FRICTION.md).
