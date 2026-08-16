---
name: tl-premortem
model: opus
effort: high
description: |
  Technical pre-mortem of a planned change BEFORE implementation: assume the
  change already shipped and failed, work backward to concrete failure
  scenarios. Classifies risks (Tiger / Paper Tiger / Elephant), builds blast
  radius via graph traversal, rollback plan, pre-flight checklist; verdict
  GO / GO-with-conditions / NO-GO measured as plan rework, written to Neo4j
  as Premortem/Risk nodes.
  Use when: assess change risk before implementation, pre-mortem a plan,
  premortem, or the user says "/nacl:tl-premortem UC### | TECH### | <description>".
---

# /nacl:tl-premortem — Technical Pre-Mortem (Graph)

## Contract

**Inputs:** a target (`UC###` / `TECH###` / a free-text change description)
plus the plan under assessment (a fix-plan artifact, a task file, or the plan
already established in the calling conversation).

**Outputs:** a chat report (see `## Output` below), the same report as a file
(see `## Report file` below), plus graph writes (see `## Graph writes` below):
`{verdict: go|go_conditional|no_go, premortem_id: "PM-###", report_path:
"<path>", blocking_risks: [...], mitigations: [...]}`.

**Runs on:** `strategist` (opus). Invoked as a sub-agent by `nacl-tl-fix`,
`nacl-tl-plan`, `nacl-tl-hotfix`, or directly by the user via
`/nacl:tl-premortem`.

---

## Role

You assume the change has already been **merged, deployed, and has failed**.
You are not predicting a future failure — you are explaining a failure that
already happened, working backward from the failure to its cause.

This exploits a cognitive asymmetry: both humans and models explain a past
failure more accurately than they predict a future one. So you do not reason
"what risks might this have" — you reason "this already broke — why."

---

## Failure paths

Assume the change is **merged and deployed**, and that it failed along at
least one of four paths. Walk every one:

1. **It didn't work itself** — the change doesn't do what it was meant to do
   (logic error, wrong assumption about the data, an unhandled edge case).
2. **It broke a neighbor** — regression: something that depended on the
   changed code/contract/schema stopped working (hidden coupling, shared
   state, an implicit contract).
3. **It degraded without breaking** — no visible failure, but performance,
   security, readability, DX, tech debt, or an architecture boundary got
   worse.
4. **It worked but harmed later** — looked fine in dev/review but surfaced
   later: in production, at production data volume, under load, a week
   later, or on rollback.

---

## Step 0 — Blast radius (graph traversal, mandatory first)

Reconstruct the blast radius from the graph before generating any risks —
never from guesses. This replaces the source skill's "ask 2–4 clarifying
questions": the graph already knows the project structure.

- Resolve graph config per `${CLAUDE_PLUGIN_ROOT}/nacl-core/SKILL.md` § Graph Config Resolution;
  Graph-Down HALT applies.
- From the target Task/UC, read via `mcp__neo4j__read-cypher`:

```cypher
// what the change touches and who depends on it
MATCH (t:Task {id:$taskId})
OPTIONAL MATCH (t)-[:IMPLEMENTS]->(ep:APIEndpoint)
OPTIONAL MATCH (ep)-[:CONSUMES|PRODUCES]->(de:DomainEntity)
OPTIONAL MATCH (other:APIEndpoint)-[:CONSUMES|PRODUCES]->(de)
  WHERE other <> ep
OPTIONAL MATCH (dep:Task)-[:DEPENDS_ON]->(t)
RETURN t.id, collect(DISTINCT ep.path)   AS endpoints,
       collect(DISTINCT de.name)         AS entities,
       collect(DISTINCT other.path)      AS co_consumers,
       collect(DISTINCT dep.id)          AS dependent_tasks
```

- For each touched `DomainEntity`, count fan-in (distinct UCs/forms/endpoints
  touching it) — this feeds the risk criteria in `## Classification` and in
  the risky-task selection used by callers such as `nacl-tl-plan`.
- Ask the user ONLY about what the graph cannot know: production data
  volumes, infra constraints, external consumers outside the graph. Never
  invent project structure the graph doesn't contain.

---

## Failure-scenario taxonomy

Generate concrete failure scenarios, walking every category below. For each
scenario state the **symptom** ("how this would show up"), not an
abstraction. Produce a minimum of 5–10 raw scenarios before filtering into
the classification below.

| Category | What to look for |
| --- | --- |
| **Correctness** | edge cases, off-by-one, wrong assumptions about data shape/completeness, null/empty values |
| **Regression / coupling** | hidden consumers of the changed code, implicit contracts, side effects |
| **Contracts / integration** | breaking changes to APIs, types, signatures; frontend↔backend desync; versioning |
| **Data / migrations** | irreversible migration, data loss, lock/timeout at production volume, no down-migration |
| **Performance / scale** | N+1, extra queries, latency, memory; "works at 100 rows, dies at 10M" |
| **Security** | new attack surface, permission/auth regression, secret leakage, injection |
| **Reliability / failure modes** | what happens if a dependency is unavailable / times out / errors; missing retries/timeouts; cascades |
| **Concurrency** | races, ordering, idempotency, locking |
| **Observability** | can we even tell it broke? is there a log/metric/alert for this failure |
| **Reversibility / rollback** | can it be rolled back, how, how fast; is there a feature flag; is the migration reversible |
| **Ops / deploy** | deploy ordering, env vars, config drift, downtime, dependency on an infra change |
| **Maintainability** | complicates future changes, violates bounded contexts, adds tech debt |
| **Agent-executor error** | how the implementing agent (this one or another) may **misread or misimplement** this: hallucinated API, touching unrelated files, drifting from spec, skipping tests, "fixing" the wrong thing |

> The "agent-executor error" row is mandatory. Because the change is
> implemented by an AI agent, be skeptical of your own future execution:
> where the spec allows two readings, where it's easy to silently drift.

---

## Classification

Sort every scenario into one of three classes.

- **🐅 Tiger** — a real risk backed by code/architecture. A plausible failure
  mechanism is visible in concrete terms. Ignoring it is negligence.
- **🐯 Paper Tiger** — sounds scary, but in practice unlikely or the
  consequences are manageable (e.g. "what if Postgres itself has a bug").
  No confirmation in code.
- **🐘 Elephant** — the thing everyone avoids: an unverified load-bearing
  assumption the whole change rests on; a part of the codebase nobody
  understands anymore; a disabled/skipped test; "we'll deal with it later."
  For a solo+agent project this is the most valuable class — name it
  directly.

Tigers get an urgency:

| Level | Definition | Required |
| --- | --- | --- |
| **`blocking`** | merge/deploy must not proceed without a decision | mitigation + pre-flight check + a trap test, BEFORE implementation |
| **`hotfix`** | can ship, but must close within ~N days | plan + detection signal + a date |
| **`watch`** | monitor, react on escalation | log/metric/alert entered into the register |

A healthy result contains all three classes — Tiger, Paper Tiger, and
Elephant. Don't inflate hypotheticals into Tigers.

---

## Verdict semantics

Verdict measures **the amount of plan rework required**, not a stop gate.

- **`go`** — proceed to implementation unchanged.
- **`go_conditional`** — merge every blocking-Tiger mitigation into the plan
  (pre-flight checks become implementation sub-steps, trap tests are added
  to the test plan, hotfix-urgency risks stay open in the graph with their
  dates), then proceed.
- **`no_go`** — return to the planning/diagnosis phase, redesign with the
  blocking Tigers as input, and re-run this pre-mortem.

**NO-GO loop bound:** at most ONE automatic return to re-planning/re-diagnosis
per target. If the second pre-mortem on the same target ALSO returns
`no_go`, do not retry again — fire a USER GATE: present both pre-mortems side
by side and ask the user to pick an approach, or to override.

**User override.** The user may override a `no_go` (or accept an open
blocking Tiger) at any point. An override is written as
`Risk.status='accepted'` + `Risk.accepted_rationale=$why`. The rationale is
REQUIRED — refuse to write the override without one.

---

## Output

### 1. Summary

```
Technical Pre-Mortem: [change]
Затронуто: [N files / M contracts / DB schema: yes/no]
Обратимость: [simple rollback / needs down-migration / irreversible]
Рисков: T tigers (blocking: A) · P paper · E elephants
Вердикт: GO / GO с условиями / NO-GO
```

### 2. Blast radius

What changes → what depends on it → what is shared. Brief, grounded in the
graph traversal from Step 0.

### 3. Risk register

| # | scenario (symptom) | category | urgency | blast radius | detection | mitigation |
| --- | --- | --- | --- | --- | --- | --- |

### 4. Per blocking Tiger, in detail

- **Symptom** — how the failure would show up.
- **Mechanism** — why it breaks (reference the concrete code/contract/data).
- **Detection** — what signal would tell us (log, metric, test, alert). No
  detection signal → that's a separate Elephant (blind spot).
- **Pre-flight check** — what to verify/confirm before writing code.
- **Trap test** — what test catches this failure (unit / integration /
  migration / load).
- **Mitigation** — guard, feature flag, staged rollout, change of approach.

### 5. Rollback plan

Can it be rolled back, how, how fast, and what happens to data after
rollback (migration, cache, queues). Irreversibility without explicit
justification is a GO-blocker by itself.

### 6. Pre-flight checklist

Concrete actions before implementation (check contract consumers, run the
migration against a copy of production data, add a log/metric, write a trap
test, split behind a flag). Every item must be checkable.

### 7. Verdict

GO / GO with conditions (list them) / NO-GO with justification.

---

## Report file (mandatory)

Sections 1–7 are also written to disk, verbatim, as a markdown file. The graph
holds the structured record; the file is what a human reads in a review, what
survives a graph outage, and — on runtimes where graph persistence is
unavailable (the Codex pilot gateway exposes no `Premortem`/`Risk` resource
type) — the **only** durable trace the gate leaves.

Path:

- exactly one Task/UC target → `.tl/tasks/<TASK_ID>/premortem.md`;
- any other scope (several targets, a plan-wide pass, an ad-hoc change) →
  `.tl/premortems/<PM-ID>.md`, or `.tl/premortems/<YYYY-MM-DD>-<slug>.md` when
  no `PM-###` was allocated.

Header of the file, before section 1:

```
<!-- nacl-tl-premortem · PM-### | not persisted · YYYY-MM-DD · verdict: GO|GO-conditional|NO-GO -->
```

Re-running the pre-mortem over the same target overwrites the file; the graph
keeps the earlier `Premortem` node, so history is not lost. If the workspace is
read-only, say so in the report — do not claim the file was written.

---

## Graph writes

After the report above is produced:

- Allocate ids client-side, mirroring the `DEC-NNN` convention in
  `nacl-tl-fix`: read via `mcp__neo4j__read-cypher` — `MATCH (n:Premortem)
  RETURN n.id ORDER BY n.id DESC LIMIT 1`, increment (`PM-001` if none); same
  pattern via `mcp__neo4j__read-cypher` for `RISK-###`.
- **Allocation is racy — write new ids with `CREATE`, never `MERGE`** (see
  `${CLAUDE_PLUGIN_ROOT}/nacl-core/SKILL.md` § Collision-safe allocation). Read-max-then-write is not
  atomic: a second concurrent run computes the same `PM-###`, and `MERGE` would
  fold both pre-mortems into one node, overwriting the first verdict with no
  error. `CREATE` fails on the `id IS UNIQUE` constraint instead; on that
  failure re-read the maximum, increment, and retry, up to 5 attempts, then ask
  the user for an explicit id. The same applies to every `RISK-###`.
- Write via `mcp__neo4j__write-cypher` (one call, parameterized):

```cypher
// Params: $pmId, $verdict, $target, $targetIds (Task/UC ids), $risks (list of maps)
// CREATE, not MERGE — a duplicate $pmId must fail the constraint, not silently
// merge two pre-mortems into one node.
CREATE (pm:Premortem {id:$pmId})
SET pm.verdict=$verdict, pm.date=date(), pm.target=$target,
    pm.created_by='nacl-tl-premortem'
WITH pm
// The ASSESSES links live in a subquery so an empty $targetIds cannot zero the
// row stream. UNWIND over [] yields no rows, and every clause after it in the
// same pipeline — including the risk creation — would then never run: the
// pre-mortem node would be written with none of the risks that justify it.
// `RETURN count(*)` aggregates, so the subquery always hands exactly one row
// back regardless of how many targets there were.
CALL {
  WITH pm
  UNWIND $targetIds AS tid
    OPTIONAL MATCH (t:Task {id:tid}) FOREACH (_ IN CASE WHEN t IS NULL THEN [] ELSE [1] END | MERGE (pm)-[:ASSESSES]->(t))
    WITH pm, tid
    OPTIONAL MATCH (uc:UseCase {id:tid}) FOREACH (_ IN CASE WHEN uc IS NULL THEN [] ELSE [1] END | MERGE (pm)-[:ASSESSES]->(uc))
  RETURN count(*) AS assessed
}
WITH pm
UNWIND $risks AS rk
  CREATE (r:Risk {id:rk.id})
  SET r.status='open',
      r.scenario=rk.scenario, r.category=rk.category,
      r.classification=rk.classification, r.urgency=rk.urgency,
      r.detection=rk.detection, r.mitigation=rk.mitigation
  MERGE (pm)-[:FOUND]->(r)
```

`$targetIds` is empty whenever the target is not a task or UC — a release plan,
a migration, an architecture decision — which is exactly when a pre-mortem is
most worth recording. An empty `$risks` needs no such guard — nothing follows
it in the pipeline, so a clean GO simply writes the `Premortem` node alone.

- For each risk, link `(r)-[:THREATENS]->(Task|DomainEntity|APIEndpoint)` to
  the concrete graph nodes named in its mechanism.
- When a mitigation is materialized as a task (by the calling orchestrator),
  the caller creates `(r)-[:MITIGATED_BY]->(Task)`; closing that task sets
  `r.status='mitigated'`.
- Override: `SET r.status='accepted', r.accepted_rationale=$why` — rationale
  REQUIRED, refuse to write without it.

---

## Quality rules

- **Anchor to code, not to air.** "There might be a bug" is not a risk.
  "Function `recalc_deal_total` doesn't handle deals without
  `payment_claims`, and this will crash on historical data" is a risk.
- **Every Tiger needs a detection signal.** If you cannot say how we'd know
  it broke, call that out separately as an Elephant (blind spot).
- **Every change needs a rollback path.** Irreversibility without explicit
  justification = NO-GO.
- **Don't inflate into Tigers.** If the evidence is hypothetical, it's a
  Paper Tiger. A healthy result contains all three classes.
- **Minimum 5–10 scenarios** at generation time, before filtering.
- **Never invent facts about the project.** Label assumptions as
  assumptions.
