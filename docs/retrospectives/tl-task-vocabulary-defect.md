# Defect 5 — the TL `Task` vocabulary has no owner

**Status:** RESOLVED upstream, 2026-08-19 (branch `merge/tracker-x-upstream`).
`docs/graph-schema.md` now owns the `Task.type` and `Task.status` vocabularies;
`$type` is defined at its write site in `nacl-tl-plan` Step 2.4; the dead
`'todo'` value is dropped and `ready_for_review`/`approved` join the actionable
set in `tl-queries.cypher`, `nacl-tl-next`, `nacl-tl-status`, `nacl-tl-full`;
`tl_progress_by_wave` buckets are exhaustive (plus an `off_vocabulary` bucket);
schema-conformance queries added to `graph-infra/queries/validation-queries.cypher`
(catches 5c-style wrong-endpoint edges and undeclared TL synonyms).
**Found:** 2026-08-17, while restoring the `togetgo` project graph
**Class:** Status / Artifact Drift (see `nacl-postmortems-synthesis.md:89,157,171`)
**Affects:** `nacl-tl-plan`, `nacl-tl-next`, `graph-infra/queries/tl-queries.cypher`,
`docs/graph-schema.md`

## Summary

Three properties of the `Task` node — `type`, `status`, and the `Task`→`UseCase`
relationship — are each declared in more than one place, and the declarations
disagree. No single file owns any of the three. The result is that a task can be
written by `nacl-tl-plan` exactly as specified and still be invisible to
`/nacl-tl-next`, with no error anywhere: the writer and the reader simply use
different words for the same thing.

This is not a discipline problem. It reproduces on a clean run of the documented
workflow.

## 5a — `Task.type` is written but never defined

`nacl-tl-plan/SKILL.md:482` sets the property:

```cypher
SET t.title = $title,
    t.type = $type,
```

`$type` is not defined anywhere in `nacl-tl-plan/SKILL.md`. Grep for `$type` in
that file returns exactly one hit — the line above, its only use.

The authoritative property list in `docs/graph-schema.md:212` omits `type`
entirely:

> `Task` | A development task with phase tracking | `id`, `title`, `status`,
> `wave`, `priority`, `phase_be`, `phase_fe`, `phase_sync`, `phase_review_be`,
> `phase_review_fe`, `phase_qa`, `created`, `updated`

`graph-infra/queries/tl-queries.cypher` never filters or returns `t.type`.

The only vocabulary declaration in the methodology lives in a *consumer* skill,
`nacl-tl-next/SKILL.md:168-170`:

> - `--be`: keep only tasks where `t.type = 'be'`
> - `--fe`: keep only tasks where `t.type = 'fe'`
> - `--tech`: keep only tasks where `t.type = 'tech'`

So the producer writes an undefined parameter, the schema does not acknowledge
the property, the shared query library ignores it, and the sole consumer asserts
a three-value vocabulary that nothing enforces.

**Observed consequence.** The `togetgo` graph holds seven distinct values across
98 `Task` nodes: `uc-be`, `uc-fe`, `uc`, `fe`, `tech`, `bug`, `feature`. Exactly
one node matches the vocabulary `/nacl-tl-next` filters on. `--be` returns
nothing; `--fe` returns one task out of 22 frontend tasks.

**Secondary gap.** Even the consumer's vocabulary is incomplete. Bug-fix tasks
(from QA batches) and standalone feature tasks have no type in `be|fe|tech`.
`togetgo` invented `bug` (31 nodes) and `feature` (2 nodes) to fill it. There is
no correct value to use, so a project either invents one or mislabels the task.

## 5b — `Task.status` vocabulary forks between the schema and the queries

`docs/graph-schema.md:218` declares:

> `status` values: `pending`, `in_progress`, `ready_for_review`, `approved`, `done`

`graph-infra/queries/tl-queries.cypher` filters on a different set. Both
`tl_actionable_tasks:80` and `tl_task_scoring:164`:

```cypher
WHERE t.status IN ['todo', 'pending']
```

and `tl_status_summary:69` sorts by a `'todo'` bucket.

`'todo'` is not in the declared vocabulary and is never written by any skill —
grep across `nacl-tl-plan/SKILL.md`, `tl-queries.cypher` and `graph-schema.md`
finds it only in read positions. It is a dead value in every query that filters
on it.

The reverse gap is the damaging one: `ready_for_review` and `approved` are
declared, are written by the dev and review skills, and match **no** actionable
filter. A task parked in `ready_for_review` is therefore invisible to
`/nacl-tl-next` while being, in fact, the single most actionable thing in the
project.

`tl_progress_by_wave:125-127` inherits the same fork. It buckets `done`,
`in_progress`, and `todo|pending`, and reports `total` as `count(t)`. Tasks in
`ready_for_review` or `approved` are counted in `total` and in no bucket, so the
buckets silently fail to sum to the total and `progress_pct` understates
progress.

**Observed consequence.** In `togetgo`, `FR025-UC058-FE` and `FR026-UC058-FE` sit
at `ready_for_review` — the only unfinished work in the project. `/nacl-tl-next`
reports zero actionable tasks and offers no explanation, because the two tasks
fall through every filter.

## 5c — `IMPLEMENTS` is declared for one target and used for another

`docs/graph-schema.md:234` declares:

> `IMPLEMENTS` | `Task` → `APIEndpoint` | Task implements endpoint

`docs/graph-schema.md:274` separately declares the Task↔UseCase link:

> `GENERATES` | `UseCase` → `Task` | SA use case generates TL tasks

and `nacl-tl-plan/SKILL.md:502-503` writes exactly that:

```cypher
MATCH (uc:UseCase {id: $ucId})
MERGE (uc)-[:GENERATES]->(t)
```

**Observed consequence.** The `togetgo` graph carries 30 `IMPLEMENTS`
`Task`→`UseCase` edges alongside 24 `GENERATES` `UseCase`→`Task` edges. The
former violate the declared target type; they encode the same fact in the
reverse direction under a name reserved for a different relationship. Because
`tl_task_with_uc_context` traverses `GENERATES` only, the SA enrichment
(`entity_names`, `form_names`, `step_count`) that `/nacl-tl-next` advertises is
silently empty for every task linked the wrong way.

The same shape appears for wave membership: `IN_WAVE` (declared,
`graph-schema.md:232`) coexists in `togetgo` with 30 `PART_OF_WAVE` and 2
reversed `CONTAINS_TASK` edges, neither of which is declared anywhere. Those two
are not traceable to a NaCl skill and are likely project-local, but the fact that
an undeclared synonym can accumulate to a third of the edge population without
any check firing is the same structural hole.

## Why this class is invisible

Each of 5a/5b/5c fails *open*. A vocabulary mismatch does not raise: the query
returns fewer rows, the enrichment returns empty, the progress bar reads low. The
methodology's own gates check totals (`nacl-tl-conductor` P-S1–P-S6), never
vocabulary, so a graph can be structurally sound, pass every gate, and still be
unusable for recommendation.

## Suggested direction

Not filed as a patch — `nacl-*` skills are edited centrally.

1. Give each of the three a single owning file. `docs/graph-schema.md` is the
   natural owner; it already owns the `status` and `Decision.status` vocabularies.
2. Add `type` to the `Task` property table with an enumerated vocabulary that
   covers bug and feature work, and define `$type` at its write site in
   `nacl-tl-plan` Step 2.4.
3. Reconcile the actionable filter with the declared `status` vocabulary. Either
   drop `'todo'` and add `ready_for_review`/`approved` to the actionable set, or
   declare explicitly which states are terminal for recommendation purposes and
   have `/nacl-tl-next` report parked tasks instead of hiding them.
4. Make `tl_progress_by_wave`'s buckets exhaustive so they sum to `total`.
5. Add a schema-conformance query to `graph-infra` that fails on any relationship
   whose endpoint labels do not match its declaration. That single check catches
   5c and the `PART_OF_WAVE`/`CONTAINS_TASK` accumulation together.

## Evidence

All line references verified against `/home/sqreder/NaCl` @ `main`, 2026-08-17.
Graph observations come from the shared `nacl-neo4j` instance, `togetgo` project,
98 `Task` nodes; a full property and edge snapshot is preserved in the togetgo
repository at `.tl/reconciliation/graph-backup-*-2026-08-17.json`.
