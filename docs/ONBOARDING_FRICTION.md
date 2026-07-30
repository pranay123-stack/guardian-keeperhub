# KeeperHub onboarding — friction log

Written while building Guardian, in the order the friction was hit, from a cold start
(no account) to a validated workflow. Aimed at the Onboarding UX bounty.

Every entry below is **reproduced first-hand**, with the exact error text and a concrete
suggested fix. Ranked by how much time each cost.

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

The cheapest high-impact fix is #2 plus #3: one flag in the connect-agent docs
(`--scope user`) and one corrected tip in `list_action_schemas`. Both are small, both are
purely documentation, and together they remove the two failures most likely to stop a new
builder before their first transaction.
