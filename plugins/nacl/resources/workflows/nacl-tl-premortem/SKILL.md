---
name: nacl-tl-premortem
description: |
  Technical pre-mortem of a planned change before implementation: assume the
  change already shipped and failed, work backward to concrete failure
  scenarios, classify risks (Tiger / Paper Tiger / Elephant), build blast
  radius from the graph, and return a GO / GO-with-conditions / NO-GO
  verdict. Use when assessing change risk before implementation, when a
  calling skill's premortem gate fires, or when the user says
  `/nacl-tl-premortem`.
---

# NaCl TL Pre-Mortem For Codex

Read `../nacl-tl-core/SKILL.md` and `../nacl-tl-core/references/tl-codex-contract.md` before executing this workflow.

Assess a planned change **before** implementation. Invoked directly by the
user, or as the premortem gate inside `nacl-tl-fix`, `nacl-tl-plan`, and
`nacl-tl-hotfix` for a risky target (`UC###`, `TECH###`, or a free-text
change description) plus the plan under assessment.

## Role: explain a failure that already happened

Assume the change has already been merged, deployed, and has failed. Do not
predict a future risk — reason backward from a completed failure to its
cause. This is deliberate: both humans and models explain a past failure more
accurately than they predict a future one.

Walk every one of these failure paths before generating scenarios:

1. **It didn't work itself** — logic error, wrong data assumption, unhandled
   edge case.
2. **It broke a neighbor** — regression through hidden coupling, shared
   state, or an implicit contract.
3. **It degraded without breaking** — no visible failure, but performance,
   security, readability, or an architecture boundary got worse.
4. **It worked but harmed later** — fine in dev/review, surfaced later at
   production volume, under load, or on rollback.

## Step 0 — Blast radius (mandatory first)

Reconstruct the blast radius from the graph before generating any risks —
never from guesses. Resolve graph config per `../nacl-core/SKILL.md`; a
Graph-Down condition halts the workflow.

From the target Task/UC, read the endpoints it implements, the domain
entities those endpoints consume or produce, every other endpoint that
touches the same entities (co-consumers), and any task that depends on the
target. For each touched domain entity, note its fan-in (how many other
UCs/forms/endpoints touch it) — high fan-in raises the risk floor. Ask the
user only about what the graph cannot know (production data volumes, infra
constraints, external consumers outside the graph); never invent project
structure the graph doesn't contain.

## Failure-scenario taxonomy

Generate at least 5-10 raw scenarios before filtering, walking every
category. State the symptom ("how this would show up"), not an abstraction.

| Category | What to look for |
| --- | --- |
| Correctness | edge cases, off-by-one, wrong data-shape assumptions, null/empty values |
| Regression / coupling | hidden consumers, implicit contracts, side effects |
| Contracts / integration | breaking API/type/signature changes, frontend/backend desync |
| Data / migrations | irreversible migration, data loss, lock/timeout at production volume |
| Performance / scale | N+1, extra queries, latency, memory at real data volume |
| Security | new attack surface, permission/auth regression, secret leakage, injection |
| Reliability | unavailable/timeout/erroring dependency, missing retries, cascades |
| Concurrency | races, ordering, idempotency, locking |
| Observability | is there a log/metric/alert for this failure at all |
| Reversibility / rollback | can it be rolled back, how fast, is the migration reversible |
| Ops / deploy | deploy ordering, env vars, config drift, downtime |
| Maintainability | complicates future changes, violates bounded contexts, adds debt |
| Agent-executor error | this agent (or another) misreading the spec, touching unrelated files, drifting silently, skipping tests |

The agent-executor-error row is mandatory: because the change is implemented
by an AI agent, be skeptical of the implementing agent's own future
execution wherever the spec allows two readings.

## Classification

Sort every scenario into exactly one class:

- **Tiger** — a real risk backed by code/architecture; a plausible failure
  mechanism is visible in concrete terms. Ignoring it is negligence.
- **Paper Tiger** — sounds scary but is unlikely or manageable in practice,
  with no confirmation in code.
- **Elephant** — an unverified load-bearing assumption, a part of the
  codebase nobody understands anymore, a disabled/skipped test, "we'll deal
  with it later." Name it directly — this is the most valuable class for a
  solo+agent project.

Tigers additionally get an urgency: `blocking` (merge/deploy must not
proceed without a mitigation, pre-flight check, and a trap test, all before
implementation), `hotfix` (can ship, must close within days, needs a plan
and a detection signal), or `watch` (monitor, react on escalation, needs a
log/metric/alert). A healthy result contains all three classes; do not
inflate hypotheticals into Tigers.

## Verdict semantics

The verdict measures the amount of plan rework required, not a stop gate:

- **go** — proceed to implementation unchanged.
- **go_conditional** — merge every blocking-Tiger mitigation into the plan
  (pre-flight checks become implementation sub-steps, trap tests are added
  to the test plan, hotfix-urgency risks stay open with their dates), then
  proceed.
- **no_go** — return to planning/diagnosis, redesign with the blocking
  Tigers as input, and re-run this pre-mortem.

**NO-GO loop bound:** at most one automatic return to re-planning per
target. If a second pre-mortem on the same target also returns `no_go`, do
not retry again — present both pre-mortems side by side and ask the user to
pick an approach or override.

**User override.** The user may override a `no_go`, or accept an open
blocking Tiger, at any point. Recording an override requires a rationale;
refuse to record one without it.

## Output

Produce, in order: (1) a one-line summary (change, files/contracts/schema
touched, reversibility, risk counts by class, verdict); (2) the blast radius
from Step 0; (3) a risk register table (scenario/symptom, category, urgency,
blast radius, detection, mitigation); (4) per blocking Tiger, its symptom,
mechanism (referencing concrete code/contract/data), detection signal,
pre-flight check, trap test, and mitigation — a Tiger with no detection
signal is a separate Elephant (blind spot); (5) a rollback plan, including
what happens to data on rollback — irreversibility without explicit
justification blocks `go`; (6) a pre-flight checklist of concrete,
checkable actions; (7) the verdict with justification.

## Report file (mandatory)

Write sections (1)-(7) verbatim to a markdown file as well as to the chat:
`.tl/tasks/<TASK_ID>/premortem.md` when the assessment targets exactly one
Task or UseCase, otherwise `.tl/premortems/<YYYY-MM-DD>-<slug>.md`. Open the
file with an HTML comment carrying the date and verdict.

On this runtime the file is the **only** durable trace of the gate — graph
persistence is unavailable (see `Persisting the assessment`), so an assessment
that exists only in the chat transcript disappears the moment the session ends.
Re-running over the same target overwrites the file. If the workspace is not
writable, report the file `Status: NOT_RUN` with the reason; never claim a file
was written.

Close every report with the top-level `Status:` line from the TL Codex
contract alongside the verdict — e.g. `Status: VERIFIED, verdict: go_conditional`
when the assessment ran to completion, or `Status: BLOCKED` when the graph
was unreachable or an override was requested without a rationale.

## Persisting the assessment

The current Codex pilot gateway (workflow gateway map group
`tl-premortem-gap`, `gapCode: PREMORTEM_RESOURCE_UNAVAILABLE`) exposes
no `Premortem` or `Risk` resource type. Graph persistence of the assessment
is therefore **always unavailable through this gateway** — not conditional
on a runtime capability check. Report the assessment inline in the chat
report above and mark persistence `Status: NOT_RUN` on every run; never
claim a `Premortem` or `Risk` node was written.

The source Claude skill persists the pre-mortem so downstream gates
(release, hotfix, plan) can query it: a `Premortem` node carrying the
verdict, date, and target, linked to the assessed Task/UseCase; one `Risk`
node per scenario carrying scenario, category, classification, urgency,
detection, mitigation, and status (`open` by default), linked from the
`Premortem` and from each threatened Task/DomainEntity/APIEndpoint; a
materialized mitigation task links to its risk and closing it moves the
risk to `mitigated`; an override sets `accepted` with the required
rationale. This is preserved as the target methodology for a future gateway
revision that adds the resource type — do not attempt it against the
current pilot gateway.

## Quality rules

- Anchor every risk to code, not to air: name the concrete function, table,
  or contract; a risk without a mechanism is not a risk.
- Every Tiger needs a detection signal, or it is an Elephant (blind spot).
- Every change needs a rollback path; irreversibility without explicit
  justification blocks `go`.
- Don't inflate hypotheticals into Tigers — a healthy result has all three
  classes.
- Generate a minimum of 5-10 scenarios before filtering.
- Never invent facts about the project; label assumptions as assumptions.

## Capabilities

### May Do

- Read graph, task, and code state to build the blast radius and ground
  scenarios.
- Generate, classify, and report failure scenarios and a verdict.
- Record a user override with its required rationale in the chat report.
- Write the pre-mortem report file described in `Report file` when the
  workspace is writable.

### Must Not Do

- Invent project structure, dependencies, or consumers the graph doesn't
  contain.
- Mark a Tiger mitigated, or a risk `accepted`, without an explicit
  mitigation task or a recorded rationale.
- Retry a `no_go` loop more than once automatically.
- Implement the assessed change as part of this skill.
- Attempt to write a `Premortem` or `Risk` node, or claim persistence
  succeeded: the pilot gateway has no resource type for either (see
  `Persisting the assessment`).

### Conditional Tools And Actions

- Graph reads require an available graph connection; Graph-Down halts
  blast-radius reconstruction.
- Graph persistence of the pre-mortem and its risks is unconditionally
  unavailable through the pilot gateway (`tl-premortem-gap`,
  `PREMORTEM_RESOURCE_UNAVAILABLE`) — not a capability check, always skip
  it and report `NOT_RUN`.
- Writing the report file requires a writable workspace; without one report
  the file step `NOT_RUN` and state that the assessment has no durable trace.
- A second automatic `no_go` re-plan requires the first pre-mortem's
  blocking Tigers as explicit input.

### Blocked Or Unverified Reporting

- Use `BLOCKED` when the graph is unreachable, the target cannot be
  resolved, or an override is requested without a rationale.
- Use `NOT_RUN` for the persistence step on every run (pilot-gateway gap,
  not an intentional skip by the caller).
- Use `PARTIALLY_VERIFIED` when the assessment ran but blast-radius data or
  scenario coverage is incomplete.
- Use `UNVERIFIED` when the available evidence cannot support a confident
  classification for one or more scenarios.
- Use `FAILED` when a required input (target, plan under assessment) cannot
  be resolved at all.

## Source Comparison

- Source Claude skill path: `../../nacl-tl-premortem/SKILL.md`

### Preserved Methodology

- Backward-reasoning role framing (failure already happened).
- The four failure paths and full failure-scenario taxonomy, including the
  mandatory agent-executor-error category.
- Tiger / Paper Tiger / Elephant classification with urgency tiers.
- Verdict semantics (go / go_conditional / no_go), the NO-GO loop bound, and
  the mandatory-rationale user override.
- Risk register, per-Tiger detail, rollback plan, and pre-flight checklist
  output shape.
- The mandatory report file, which on this runtime replaces graph persistence
  as the only durable record.

### Removed Claude Mechanics

- Runtime routing fields (`model`, `effort`) in frontmatter.
- Literal Cypher query text and `mcp__neo4j__*` tool names — replaced with
  the label/relationship/property-level description above.
- Assumed sub-agent invocation via the Claude Agent tool.

### Codex Replacement Behavior

- Describe graph reads/writes in terms of labels, relationships, and
  properties instead of literal query syntax.
- Report the closed `Status:` value alongside the verdict, per the TL Codex
  contract.
- Report the pilot gateway's persistence gap plainly (`NOT_RUN` on every
  run) instead of assuming a sub-agent will materialize the write, or
  implying persistence is conditional on a capability that never appears
  in the pilot's `read-preflight` tool set.
