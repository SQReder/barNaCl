# Design: `nacl-tl-premortem` — technical pre-mortem gate for the NaCl pipeline

Date: 2026-08-15
Status: approved (design), pending implementation plan
Source: adapted from the standalone `~/technical-premortem.md` skill

## Purpose

Extend the NaCl methodology with a technical pre-mortem: before a risky change
is implemented, an agent assumes the change has already shipped and failed,
works backward to concrete failure scenarios, classifies them
(Tiger / Paper Tiger / Elephant), and feeds the findings back into the plan.

The verdict is **not a stop gate** — it measures how much plan rework is
needed before implementation:

- **GO** — no plan changes; proceed to implementation.
- **GO with conditions** — the plan is sound but has gaps; mitigations are
  merged into the plan (task sub-steps, new TECH tasks, trap tests,
  down-migrations) and implementation proceeds on the updated plan.
- **NO-GO** — the approach itself is broken (e.g. irreversible migration with
  uncontrolled external consumers); return to the planning/diagnosis phase,
  design a different approach, re-run the pre-mortem on it. A user may
  explicitly override; the override is recorded in the graph as an accepted
  risk with rationale.

## 1. New skill: `nacl-tl-premortem/SKILL.md`

Adaptation of the source skill, made graph-first:

- **Step 0 — blast radius — is a Cypher traversal, not guesswork.** From the
  target Task/UC: `IMPLEMENTS` → APIEndpoint, form–domain mapping,
  DomainEntity and their consumers, `DEPENDS_ON` chains, shared entities'
  fan-in. The source skill's "ask 2–4 questions if context is missing"
  becomes "query the graph first; ask only about what the graph cannot know"
  (prod data volumes, infra constraints, external consumers outside the
  graph).
- **Failure-scenario taxonomy is carried over verbatim** (correctness,
  regression/coupling, contracts, data/migrations, performance, security,
  reliability, concurrency, observability, reversibility, ops/deploy,
  maintainability), including the mandatory **agent-executor error** category
  (the implementing agent misreading the spec, hallucinating APIs, touching
  unrelated files, skipping tests).
- **Tiger / Paper Tiger / Elephant classification** and the urgency ladder
  for Tigers (blocking / hotfix-required / watch) carried over. Quality
  rules carried over: every risk anchored to code or graph facts; every
  Tiger has a detection signal (a Tiger without one spawns an Elephant);
  every change has a rollback path; minimum 5–10 raw scenarios before
  filtering; assumptions labeled as assumptions.
- **Output**: summary block, blast radius, risk register table, per-blocking-
  Tiger detail (symptom / mechanism / detection / pre-flight check / trap
  test / mitigation), rollback plan, pre-flight checklist, verdict — reported
  to chat AND written to the graph (section 2).
- **Agent tier**: runs on the `strategist` agent (opus tier) — cross-layer
  analysis and quality judgment. Invoked as a sub-agent by orchestrators, or
  directly by the user: `/nacl-tl-premortem UC### | TECH### | <free-text
  description of a planned change>`.

## 2. Graph schema extension (`graph-infra/schema/tl-schema.cypher`)

Two new node types (TL layer grows 3 → 5):

```
Risk {
  id: "RISK-###",            // unique, sequential per project
  scenario: string,          // symptom-level description
  category: string,          // taxonomy row (correctness | regression | ...)
  classification: "tiger" | "paper" | "elephant",
  urgency: "blocking" | "hotfix" | "watch",   // Tigers only, else NULL
  detection: string,         // log / metric / test / alert that reveals it
  mitigation: string,        // planned counter-measure
  status: "open" | "mitigated" | "accepted",
  accepted_rationale: string // required when status = accepted (override)
}

Premortem {
  id: "PM-###",
  verdict: "go" | "go_conditional" | "no_go",
  date: date,
  target: string             // UC### / TECH### / free-text change label
}
```

Relationships:

```
(Premortem)-[:ASSESSES]->(Task|UseCase)
(Premortem)-[:FOUND]->(Risk)
(Risk)-[:THREATENS]->(Task|DomainEntity|APIEndpoint)
(Risk)-[:MITIGATED_BY]->(Task)   // mitigation materialized as a task;
                                 // closing the task closes the risk
```

Constraints/indexes follow the existing tl-schema conventions (unique id,
index on `Risk.status`, `Risk.urgency`).

## 3. Pipeline gates

Auto-trigger criteria ("risky change"), evaluated from the graph and the
plan under review:

- DB schema migration
- API contract change (breaking or shape-changing)
- DomainEntity with high consumer fan-in (≥3 distinct consumers among
  UCs/forms/endpoints, counted via graph traversal)
- L2/L3 fix level
- hotfix targeting main
- dependency upgrade

Hook points:

- **`nacl-tl-fix`** — between Phase A (diagnostician produces the fix plan)
  and Phase B (execution). For L2/L3: run pre-mortem on the fix plan.
  `go_conditional` → merge mitigations into the Phase B plan;
  `no_go` → return to Phase A for re-diagnosis with the found Tigers as
  input.
- **`nacl-tl-plan`** — after task generation: tasks matching the risk
  criteria get a pre-mortem; mitigations become task sub-steps or separate
  TECH tasks placed into waves.
- **`nacl-tl-hotfix`** — always runs a compact pre-mortem (it is an
  emergency change to main by definition).
- Manual invocation stays available for any planned change.

Ordinary UC tasks that match no criterion skip the pre-mortem — the pipeline
does not grow a mandatory step for trivial work.

Out of scope (v1): a gate in `nacl-sa-feature`. At the SA stage there is no
code yet and the blast radius is speculative; the feature's tasks will be
pre-mortemed in `nacl-tl-plan` anyway.

## 4. Closing the loop (downstream enforcement)

- **`nacl-tl-release`** pre-merge gate adds one Cypher check: no
  `Risk {classification:"tiger", urgency:"blocking", status:"open"}`
  attached (via `THREATENS` or `MITIGATED_BY`) to tasks in the release.
  An open blocking Tiger surfaces as a release blocker, same style as the
  existing verification-evidence gap.
- Hotfix-urgency risks with their dates appear in the release report as
  reminders.
- Without this, the risk register is write-only noise; with it, one cheap
  query makes the register enforceable.

## 5. Registry & docs touchpoints

- `nacl-core/SKILL.md` — add `nacl-tl-premortem` to the Graph Skills
  Registry (TL layer), update the TL node-type count.
- `docs/graph-schema.md` — document `Risk` / `Premortem`.
- `docs/skills-reference.md` (+ ru) — skill entry.
- Plugin manifests (`plugin/`, `.claude-plugin/`, `skills-for-codex/`) —
  register the new skill following the existing packaging conventions.

## Non-goals

- No automatic pre-mortem for every task (only risk-criteria matches).
- No separate markdown risk artifact — the graph is the single source of
  truth; the chat report is the human-readable rendering.
- No SA-layer gate in v1.
