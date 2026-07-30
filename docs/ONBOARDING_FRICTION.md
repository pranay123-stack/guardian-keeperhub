# KeeperHub onboarding — friction log

Written while building Guardian, in the order the friction was hit, from a cold start
(no account) to a validated workflow. Aimed at the Onboarding UX bounty.

Every entry below is **reproduced first-hand**, with the exact error text and a concrete
suggested fix. Entries 1–11 cover the core agent (cold start → landed Sepolia transaction);
12–14 the paid x402 marketplace; 15–17 automation and observability — including the most
serious finding of the build, a Schedule trigger that reports healthy and never runs.

---

## 1. A failed OAuth token exchange is written to disk as a *success*

**Severity: high — this one cost the most time by far.**

**What happened.** `/mcp` → authenticate opened a browser. The consent page was never
completed (see #2 for why). Claude Code nonetheless wrote a credential entry:

```
entry keeperhub|8e16586b3829695f
  fields: accessToken, clientId, discoveryState, redirectUri, serverName, serverUrl
  accessToken: type=string len=0        ← empty
```

Client registration and discovery had both succeeded (`oauthMetadataFound: true`), so the
entry *looked* healthy. Only the token was empty. The surfaced symptom was a generic
`! Needs authentication`, identical to never having tried at all — so there was no signal
that a partial, corrupt state existed and needed clearing.

Diagnosing it required dumping `~/.claude/.credentials.json` and measuring the string
length. A successful re-auth writes a very different shape:

```
accessToken(269), refreshToken, expiresAt, scope, clientId, ...
```

**Suggested fix.** Never persist an OAuth entry with an empty `accessToken` — fail loudly
and leave no entry. Failing that, have `mcp list` distinguish *"never authenticated"* from
*"authentication incomplete — run /mcp to retry"*. The absence of `refreshToken`/`expiresAt`
is a reliable local tell that the exchange never finished.

## 2. `claude mcp add` defaults to project scope, so the server vanishes when you `cd`

**Severity: high — silent, and it misdirects the whole investigation.**

**What happened.** The documented command on KeeperHub's own connect-agent page is:

```
claude mcp add --transport http keeperhub https://app.keeperhub.com/mcp
```

This registers at **project scope**, keyed to the exact directory it ran in. Run from
`~/Desktop`, then open Claude Code in `~/Desktop/<project>/guardian` — the natural place to
work — and `/mcp` lists 9 servers with **no `keeperhub` at all**. Not "disconnected". Absent.

There is no warning, and the natural conclusion is that the earlier `add` silently failed,
which sends you off inspecting `~/.claude.json` by hand. It also explains #1: the OAuth flow
gets attempted from a directory where the server does not exist.

**Suggested fix.** KeeperHub's setup page should document:

```
claude mcp add --scope user --transport http keeperhub https://app.keeperhub.com/mcp
```

One flag, and the server follows the user across every directory. This is the single
highest-value one-character-class change to the onboarding docs. Upstream, `/mcp` could also
note "N servers registered in other scopes" so absence is visible rather than silent.

## 3. `list_action_schemas` states the opposite of what the validator enforces

**Severity: high — documented guidance actively produces an invalid workflow.**

`list_action_schemas` returns this in its own `tips` array:

> `chainId` is the canonical field for the target chain (e.g. 1 for Ethereum mainnet,
> 11155111 for Sepolia...). The legacy `network` field is still accepted as a **deprecated
> alias**.

Building against that — as instructed, against the live schema rather than assumptions —
produces a hard 422 on every web3 action node:

```
422 INVALID_ACTION_CONFIG
  UNKNOWN_FIELD          nodes[2].data.config.chainId
    Unknown field "chainId" for action "web3/read-contract".
  MISSING_REQUIRED_FIELD nodes[2].data.config.network
    Missing required field "network" for action "web3/read-contract".
```

So for action nodes the truth is exactly inverted: `network` is **required** and `chainId` is
**rejected**. Note the per-action `requiredFields` block is correct (`"network": "string
(chain ID)"`) — it is the `tips` array that contradicts it, and tips read as the more
authoritative summary.

**Suggested fix.** Delete or invert that tip. If `chainId` is the intended future field,
accept it as an alias *before* advertising it as canonical.

## 4. KeeperHub's own seeded sample workflow contains a field the API rejects

**Severity: medium — copying the platform's example is the obvious move, and it fails.**

The onboarding wizard seeds an "Aave Health Factor Monitor" workflow. Its email node:

```json
{ "actionType": "sendgrid/send-email", "useKeeperHubApiKey": true, ... }
```

Modelling Guardian's notify node on it fails:

```
UNKNOWN_FIELD nodes[7].data.config.useKeeperHubApiKey
  Unknown field "useKeeperHubApiKey" for action "sendgrid/send-email".
```

The seeded sample is therefore not creatable through the API that created it. Related: every
notify action (`discord/send-message`, `sendgrid/send-email`, `telegram/send-message`)
reports `requiresCredentials: false`, while `tips` says *"integrationId is required for
actions that need credentials (discord, sendgrid, database)"* — again contradictory, leaving
it unclear whether a notify node works without an integration.

**Suggested fix.** Round-trip the seeded templates through the public create/validate path in
CI. A sample that cannot be recreated by the API is worse than no sample. And make
`requiresCredentials` authoritative per action.

## 5. Paid-plan gating surfaces only at create time, with no signal in the schema

**Severity: medium — you design against it, build it, then discover it's unavailable.**

`list_action_schemas` lists `HTTP Request` with full field documentation and no indication of
plan tier. It was the correct tool for the job: `web3/write-contract` does not expose
`gasUsed`, and `web3/get-transaction` returns `gasLimit` (not `gasUsed`), so an HTTP call to
`eth_getTransactionReceipt` is the only way to report true gas consumption. Only on
`create_workflow` does this appear:

```
402 Payment Required
  { "code": "upgrade_required",
    "violations": [{ "featureId": "action.http-request",
                     "featureName": "HTTP Request action",
                     "requiredPlan": "pro" }] }
```

Note the schema *does* carry a `status` field for chains (`stable`/`experimental`/
`deprecated`) — so the pattern already exists; actions just lack the equivalent.

**Suggested fix.** Add `requiredPlan` (or reuse `status`) to each action in
`list_action_schemas`, so an agent can design within the caller's entitlements instead of
discovering them by rejection. Bonus: the 402 is clean and well-structured — the problem is
purely that it arrives too late.

## 6. `validate_workflow` cannot validate a workflow that does not exist yet

**Severity: low-medium — inverts the natural build order.**

Its own description says to use it *"before calling create_workflow"*, but the input schema
requires `workflowId` and the tool errors without one. There is no way to validate a
candidate definition pre-creation, so the real loop is create → validate → update, and every
malformed attempt leaves a workflow behind to clean up.

**Suggested fix.** Accept an inline `{nodes, edges}` payload as an alternative to
`workflowId`. This matters most for agents, which would otherwise litter an org with
half-valid drafts while iterating.

## 7. The documented Condition shape differs from the shape the platform emits

**Severity: low — but a mis-wired condition is a workflow that spends money on the wrong branch.**

`list_action_schemas` documents the visual builder under `optionalFields.conditionConfig`:

> `conditionConfig`: object — Visual condition builder config. Structure:
> `{ group: { id, logic, rules: [...] } }`

The seeded sample instead puts `group` at the **top level of `config`**, as a sibling of
`condition`, with no `conditionConfig` wrapper anywhere. Guardian follows the emitted shape,
which validates cleanly. Credit where due: the `sourceHandles: ["true","false"]` contract and
the `behavior: BRANCH` note are documented clearly and were correct first try.

**Suggested fix.** Align the doc with the emitted shape, or accept both.

## 8. `workflowType` is not settable through MCP, so write workflows warn permanently

**Severity: low — cosmetic, but unfixable, which is the annoying part.**

`validate_workflow` returns:

```
warning write-action-on-read-workflow
  workflowType is "read" but workflow contains a write-action node.
  Confirm this is intentional.
```

`update_workflow` accepts only `description, edges, enabled, name, nodes, projectId, tagId,
workflowId` — no `workflowType`. So the warning cannot be resolved through the MCP surface,
and a correct write workflow reports a warning forever. That trains agents to ignore
warnings, which is the real cost.

**Suggested fix.** Either derive `workflowType` from the node set at save time, or expose it
on `update_workflow`.

## 9. A Condition node that can never evaluate still passes `validate_workflow`

**Severity: high — this is the one that would have burned a real transaction.**

`list_action_schemas` documents the visual builder under `optionalFields.conditionConfig`,
while KeeperHub's own seeded sample puts `group` at the top level of `config` alongside a
hand-written `condition` string (see #7). Following the sample produced a workflow that
`create_workflow` accepted and that `validate_workflow` with `deepCheck: true` reported as:

```json
{ "ok": true, "result": { "valid": true, "nodeCount": 8 } }
```

At execution it failed unconditionally:

```
Unresolved template reference(s): {{@step-1:Read Health Factor.result}}
(Reference left in rendered config; resolver did not match.)
```

step-1 had already succeeded with output `{"result":"1500000000000000000","success":true}`
and the label matched exactly. It took **three runs** to land on the working combination:

| Attempt | Config | Result |
|---|---|---|
| 1 | top-level `group` + hand-written `condition`, long-form refs | `group` ignored; pre-write resolver failed; step-2 never ran |
| 2 | same, short `{{nodeId.field}}` refs | identical failure |
| 3 | `conditionConfig: { group }` + long-form `{{@nodeId:Label.field}}` refs | **works** |

So: supply `conditionConfig`, let KeeperHub generate the expression, and use long-form refs
inside it. Do not hand-write `condition`.

A workflow whose branch can never be evaluated is precisely what pre-flight validation
exists to catch — and this one is a *financial* branch. Had the position been in danger for
that first run, the failure would have cost a transaction to discover.

**Suggested fix.** Make `validate_workflow` resolve every template reference in every
Condition against the upstream node graph and its declared `outputFields`. All the
information needed is already present statically. Credit where due: attempt 3's runtime
error was excellent — it named the offending reference *and* told me the expected format
("Use stored format `{{@nodeId:Label.field}}`"). That message in `validate_workflow` would
have saved all three runs.

## 10. Gas sponsorship is undocumented and silently breaks naive verification

**Severity: medium-high — it makes a successful transaction look like it went to the wrong place.**

`web3/write-contract` returned `sponsored: true`. KeeperHub relayed the transaction, so on
Etherscan the rescue looks like this:

```
from  0x809D8252aa4f9b8F7D9bE7213855b289fe7D0444   ← KeeperHub relayer EOA (nonce 5047)
to    0x5aF5194B4b0909eB978e3Cf1e25333852277f07D   ← KeeperHub relay wrapper (3963 bytes)
```

Neither is the org wallet, and neither is the target contract. The org wallet's balance did
not move at all. Nothing in `list_action_schemas`, the wallet integration docs, or
`get_wallet_integration`'s response mentions that writes may be relayed or that gas may be
sponsored — it was discovered by reading the receipt after the fact.

The practical consequence: any verification of the form `tx.to == myContract` reports that
the action never happened. The correct check is the `executedCall` frame, which recovers the
real invocation by tracing the transaction, and which *is* documented — but its importance
isn't, because sponsorship isn't.

A secondary effect: this made an entire funding step unnecessary. Effort went into funding
the org wallet on the documented assumption that it pays for writes. It never spent anything.

**Suggested fix.** State plainly in the wallet-integration docs that writes may be
gas-sponsored on the free tier, and surface it on `get_wallet_integration` (e.g.
`gasSponsorship: "enabled"`). Then note in the `web3/write-contract` docs that
`executedCall` — not `tx.to` — is the correct basis for verification.

## 11. `gasUsedWei` reports gas units, not wei

**Severity: low — but it's a money field, and off by ~9 orders of magnitude.**

The execution record returns `"gasUsedWei": "80274"`. That is the gas *unit* count
(confirmed identical to `eth_getTransactionReceipt.gasUsed`), not wei. Actual cost was
`80274 × 1086962115 wei ≈ 0.0000873 ETH`.

The per-node output gets this right — it exposes both `gasUsedUnits` and
`effectiveGasPrice`. Only the execution-level field is mislabeled, and a caller trusting the
name would report cost wrong by a factor of ~10⁹.

**Suggested fix.** Rename to `gasUsedUnits` for consistency with the node output, or populate
it with actual wei (`gasUsed × effectiveGasPrice`).

## 12. `call_workflow` ignores the listing's `outputMapping`

**Severity: medium-high — it breaks the contract the marketplace advertises.**

`list_workflow` accepts an `outputMapping`, and `get_workflow_listing` confirms it is stored
faithfully:

```json
{ "healthFactor": "{{@step-1:Read Health Factor.result}}",
  "isInDanger":   "{{@step-2:Read In Danger.result}}",
  "collateral":   "{{@step-3:Read Collateral.result}}",
  "debt":         "{{@step-4:Read Debt.result}}" }
```

`search_workflows`' own description says it "Returns slug, description, inputSchema, and
price" so agents can learn the contract. But `call_workflow` returns only the **terminal
node's raw output**:

```json
{ "executionId": "6jlqnhfjcp8psnssnrosh", "status": "success",
  "output": { "result": "1400000000000000000000", "success": true, "addressLink": "..." } }
```

That `result` is `debt` — the last node in the chain — with no indication of which field it
is. The three other declared outputs are simply absent. A calling agent that reads
`outputMapping` and expects `{healthFactor, isInDanger, collateral, debt}` gets one unlabelled
number.

Worse, it is *silently* wrong: a caller parsing `output.result` as the health factor would
read `1400000000000000000000` and conclude the position is enormously healthy, when that
figure is actually its debt.

**Suggested fix.** Apply `outputMapping` when building the `call_workflow` response. If it is
intentionally advisory-only, remove it from `list_workflow`'s input — a stored-but-unused
schema field is worse than none, because agents will build against it.

## 13. `call_workflow` returns 503 "owner has disabled this workflow" for a listed workflow

**Severity: low — one-line fix, but the message misdirects.**

`create_workflow` defaults to `enabled: false` (correct and documented). `list_workflow` then
happily publishes it, `search_workflows` returns it, and `get_workflow_listing` shows
`isListed: true` with a price. Only on invocation:

```
503 Service Unavailable
{"error":"Workflow temporarily unavailable",
 "message":"The workflow owner has disabled this workflow."}
```

"Temporarily unavailable" and "the owner has disabled this" read like an outage or a
deliberate takedown, not "you never enabled it after creating it". Nothing in
`list_workflow`'s description mentions `enabled` as a prerequisite for publishing.

**Suggested fix.** Refuse to list a disabled workflow (or auto-enable read-only Manual-trigger
listings), and make the message say `enabled: false — call update_workflow with enabled: true`.

## 14. Free-text `search_workflows` misses obvious matches

**Severity: low.**

The parameter is documented as a "Natural-language search query", but it behaves like a strict
all-terms match:

| query | results |
|---|---|
| `lending position health factor liquidation risk` | **0** |
| `position health check` | 1 ✓ |
| `health` | 10 |
| `liquidation` | 6 |

The listing that scores 0 is titled "Position Health Check" and described as a
"liquidation-risk check". An agent phrasing a genuine natural-language need finds nothing,
while a two-word keyword works.

**Suggested fix.** Either relax to OR/BM25-style ranking, or relabel the parameter as a
keyword search so agents phrase queries accordingly.

## 15. Schedule triggers never fire

**Severity: critical — the workflow reports healthy and simply never runs.**

A Schedule trigger configured exactly as documented does not fire. Guardian's `*/5` cron
produced nothing across multiple boundaries while `enabled: true`. To rule out a
multi-trigger limitation, a **schedule-only** control workflow was created:

```json
{ "triggerType": "Schedule", "scheduleCron": "*/2 * * * *", "scheduleTimezone": "UTC" }
```

Single trigger, one write action, `enabled: true`, `deactivatedAt: null`. Across three
consecutive `*/2` boundaries it never fired. The **same workflow run manually succeeded
instantly** and landed a real transaction
(`0x2da2d8f8ef0a5aab29c1b722169327c722762536e8a637b26c4f8ae77aa8565e`), so the action, wallet,
ABI and network config are all correct. Only the scheduler is absent.

For contrast, an **Event** trigger control workflow fired unattended immediately and
repeatedly — collateral moved `2206 → 2211 → 2216 → 2226 → 2231e18` in `+5e18` steps with zero
manual input. So event automation works on this account; cron does not.

There is no error, no warning, no `402`, and no plan-gating hint. `create_workflow`'s own
description states that passing `enabled=true` makes "schedule/event/block/webhook triggers
fire immediately". Event does. Schedule does not.

**Why this is the most damaging finding here.** An agent whose entire purpose is unattended
operation reports every green light — `valid: true`, `enabled: true`, correct cron — and then
silently never runs. Anyone building a monitoring workflow would reasonably ship it believing
it was live.

**Suggested fix.** If cron is plan-gated, reject it at `create_workflow` with the same clean
`402 upgrade_required` used for `HTTP Request` — that pattern already exists and works well.
If it is a bug, surface scheduler registration state on `get_workflow` (e.g.
`nextScheduledRun`) so "armed" is observable rather than assumed.

## 16. Executions cannot be enumerated, so unattended runs are invisible

**Severity: high — you cannot verify that automation works.**

There is no `list_executions` tool among the 35 exposed. `get_workflow` accepts
`includeExecutions: true`, but the response contains **no `executions` key at all** — verified
against a workflow with a known, non-empty execution history:

```
keys: category, chain, createdAt, ..., workflowType     # no "executions"
executions field: None
```

`get_execution` works, but requires an id you can only obtain from `execute_workflow`'s
response — i.e. only for runs you started yourself. **Any run triggered by the platform is
undiscoverable through the API.**

This is what made finding #15 hard to establish: "did the schedule fire?" is unanswerable via
MCP, so every experiment above had to use on-chain state as a side channel. It also means an
agent cannot audit its own unattended behaviour, which undercuts the audit-trail story.

**Suggested fix.** Add `list_executions(workflowId, limit, since)`, or actually honour
`includeExecutions`. Either would have turned a multi-hour investigation into one call.

## 17. `delete_workflow` is blocked by execution history, with no way to clear it

**Severity: low — but it leaves permanent clutter.**

```
409 Conflict
{"error":"Workflow has execution history. Delete executions first before deleting the
  workflow.","hasExecutions":true}
```

No tool deletes executions. So any workflow that has ever run cannot be removed via MCP, and
throwaway or mistaken workflows accumulate in the org forever. Combined with #6
(`validate_workflow` requiring an existing workflow, so iteration creates drafts), an agent
iterating on a design leaves permanent debris it has no way to clean up.

**Suggested fix.** Support soft-delete/archive, cascade on explicit confirmation, or expose
execution deletion.

---

## What went well

Worth stating plainly, since a friction log skews negative:

- **`create_workflow` errors are excellent** — every failure returned a machine-readable
  `code`, an exact `parameterPath` (`nodes[2].data.config.chainId`), the received value, and a
  human-readable message. Two iterations took the workflow from invalid to `valid: true` with
  no guesswork. This is the best-designed part of the surface.
- **ABI auto-fetch for verified contracts** worked, and proxy auto-detection (EIP-1967/1822/
  Diamond) is documented up front.
- **Sepolia is marked `status: "stable"`**, which made it an easy call for a zero-cost demo.
- **Non-custodial Turnkey wallet** means the agent never touches key material — exactly the
  property an autonomous financial agent needs.
- **The 35-tool MCP surface is complete enough to drive the whole lifecycle** — discover,
  create, validate, execute, inspect, publish — with no dashboard visit required.

## Suggested PR

Ranked by (impact ÷ effort), the four cheapest fixes that would have saved this build the
most time — all four are documentation or a one-line schema addition:

1. **#2** — change the connect-agent snippet to `claude mcp add --scope user …`. One flag.
   Stops the server silently vanishing when a builder `cd`s into their own project.
2. **#3** — delete the `chainId is the canonical field` tip, or make the API accept it.
   Right now the documented guidance produces a guaranteed 422.
3. **#10** — one sentence that writes may be gas-sponsored, plus `gasSponsorship` on
   `get_wallet_integration`. Prevents concluding a successful rescue never happened.
4. **#5** — add `requiredPlan` to each action in `list_action_schemas`, mirroring the
   `status` field chains already have. Lets an agent design within its entitlements instead
   of discovering them by 402.

The highest-value *engineering* fix is **#9**: have `validate_workflow` statically resolve
template references in Condition nodes. Everything needed is already available at validation
time, and it is the difference between catching a dead branch for free and catching it with a
financial transaction.
