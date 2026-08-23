# Defect 6 — the TL `Wave` has two identities, and maintenance work has no writer

**Status:** RESOLVED upstream, 2026-08-19 (branch `merge/tracker-x-upstream`).
6a/6b patch applied to `nacl-tl-plan` Step 2.4 plus a `Wave.number` uniqueness
constraint in `graph-infra/schema/tl-schema.cypher`; 6c closed by a sanctioned
hand-authoring convention for maintenance TECH tasks (nacl-tl-plan Step 2.3)
with mandatory `synthetic`/`authored_by` provenance stamps; 6d closed by
renaming the ship halt to `SHIP HALTED — TASK NOT REGISTERED` with the
registration remedy named in the halt text.
**Found:** 2026-08-19, while finishing the `togetgo` project graph restoration
**Class:** Status / Artifact Drift (see `nacl-postmortems-synthesis.md:89,157,171`)
**Affects:** `nacl-tl-plan`, `nacl-tl-ship`, `graph-infra/queries/tl-queries.cypher`,
`docs/graph-schema.md`
**Related:** [`tl-task-vocabulary-defect.md`](tl-task-vocabulary-defect.md) — same
root pattern (a property the workflow depends on has no owning declaration)

## Summary

Four defects, one root. `nacl-tl-plan` Step 2.4 identifies a `Wave` by a string
whose format is never defined, and the same step then looks that wave up by a
different key. Downstream, `nacl-tl-ship`'s verification gate reads a `Task` node
that nothing is obliged to create — and for maintenance work, nothing *can*
create it. Every one of these reproduces on a clean run of the documented
workflow; none is a discipline problem.

## 6a — `Wave` is written by one key and read by another

`nacl-tl-plan/SKILL.md:467-473` creates the node:

```cypher
// Create Wave node
MERGE (w:Wave {id: $waveId})
SET w.number = $waveNumber,
    w.name = $waveName,
    w.status = 'pending'
```

Twenty-six lines later, `SKILL.md:499`, inside the very same Step 2.4, the
freshly-created wave is looked up again — by a different property:

```cypher
MATCH (w:Wave {number: $waveNumber})
MERGE (t)-[:IN_WAVE]->(w)
```

So `Wave` has two candidate keys and the skill uses one to write and the other to
read. `$waveId`'s format is defined nowhere: grep for `waveId` across the whole
methodology returns exactly this one line plus its plugin copies. The caller is
asked for a string and told nothing about its shape.

**Why this bites.** Neo4j `MERGE` is case-sensitive. A caller that emits
`wave-7` where an earlier run emitted `WAVE-7` does not update the wave — it
creates a second `Wave` node carrying the same `number`. The `MATCH … {number:
$waveNumber}` on line 499 then binds to whichever of the two it happens to find,
and task→wave edges scatter across both. Nothing errors.

**Observed in `togetgo` (2026-08-19):** 23 waves carried `WAVE-<n>`, 26 carried
`wave-<n>`. Both populations were written by restorers following the documented
step. The next `/nacl-tl-plan` run would have silently duplicated roughly half
the project's waves. They were normalized to `WAVE-<n>` out-of-band (project
commit `38b1e64f`) — but that repairs one graph, not the defect.

## 6b — re-planning resets wave status

The same block sets `w.status = 'pending'` unconditionally. `nacl-tl-plan` is
documented as incremental by default (`SKILL.md:60` — `--overwrite` is the
opt-in clean rebuild), so an incremental re-plan is expected to be safe. It is
not: it drops every wave back to `pending`, discarding `in_progress` / `done`.
Contrast the `Task` block immediately below, which is careful to write
`t.created = coalesce(t.created, datetime())` — the preservation intent exists
for tasks and is simply missing for waves.

This is latent today only because 6a makes wave matching unreliable. Fixing 6a
without fixing 6b makes the clobber reliable instead.

### Proposed patch for 6a + 6b

Replace `SKILL.md:467-473`:

```cypher
// Create Wave node.
// MERGE by $waveNumber -- the stable, typed key that the Task block below and
// graph-infra/queries/tl-queries.cypher both look waves up by. Wave.id is DERIVED
// here and is never a caller input: Neo4j MERGE is case-sensitive, so an id passed
// in a different case ('wave-7' vs 'WAVE-7') silently creates a SECOND Wave with
// the same number. Canonical format: WAVE-<number>, uppercase.
// w.status uses coalesce so re-planning never resets a wave already in progress.
MERGE (w:Wave {number: $waveNumber})
SET w.id = 'WAVE-' + toString($waveNumber),
    w.name = $waveName,
    w.status = coalesce(w.status, 'pending')
```

The format cannot be got wrong because it is no longer supplied. `$waveId`
disappears as an input. A uniqueness constraint on `Wave.number` would make the
guarantee structural rather than conventional, and is worth considering
alongside.

## 6c — post-hoc maintenance TECH tasks have no canonical writer

`nacl-tl-plan` is the declared sole writer of `Task` nodes. Its scope parameters
(`SKILL.md:55-60`) are `full`, `module:<id>`, `uc:<id1>,<id2>`, and
`--feature FR-NNN` — every one anchored on a `UseCase` or `FeatureRequest`. Its
TECH tasks (`SKILL.md:441`, `449-463`) are a fixed bootstrap catalogue —
TECH-001 Docker Compose through TECH-007 Logging — placed in wave 0.

Maintenance work on an existing project has neither a UC nor a FR, and does not
belong in wave 0. There is therefore no expressible way to register it. The only
available scope, `full`, re-plans the entire project to add one task.

**Observed in `togetgo`:** of 18 `type: tech` tasks in the graph, the ids in use
are `TECH-UC011-FORMS`, `TECH-LIKED-API`, `TECH-SKIP-API`, `TECH-AUTOMOD-*` —
none match the `TECH-NNN` scheme, and they sit in waves 37–42, not wave 0. Every
one was authored outside Step 2.3. The convention the project actually runs on
was invented locally because the methodology has no slot for it.

## 6d — the ship gate degrades to nothing when the node is absent

`nacl-tl-ship` Step 1.0 reads the six-status verification vocabulary off the
`Task` node / `.tl/status.json` entry, and halts on `unknown / not found` — the
"warn and proceed" path was deliberately removed (P5 / 0.14.0 contract).

The gate is sound for work that already has a task. For work that does not, it
inverts: the cheapest way to pass ship is to never register the task, because
then there is nothing to check and the only remaining barrier is talking the
operator past the halt. Combined with 6c — which makes registering *impossible*
for a whole class of work — the gate is structurally unenforceable precisely
where enforcement would matter, and the halt reads as bureaucratic noise rather
than as a finding.

This was observed live: the `togetgo` graph restoration shipped (PR #309) with
no `Task` node, the gate halted on `unknown`, and the operator waved it through
because no compliant alternative existed. The task was afterwards registered by
hand — `TECH-GRAPH-NORMALIZE`, wave 49, marked `synthetic=true` and
`authored_by='hand-written'` — which closes that one hole while confirming 6c:
the registration had to bypass the sole declared writer.

## Recommendation

1. Apply the 6a/6b patch; consider a uniqueness constraint on `Wave.number`.
2. Give 6c an owner. Either a scope on `nacl-tl-plan` that admits a standalone
   maintenance TECH task, or an explicit second writer sanctioned to create one.
   A documented hand-authoring convention with mandatory provenance stamps would
   be enough; what is not enough is silence, which is what produced the four
   competing local id schemes above.
3. Until 6c has an owner, 6d's halt should name the missing capability rather
   than only the missing status, so operators stop reading it as a formality.
