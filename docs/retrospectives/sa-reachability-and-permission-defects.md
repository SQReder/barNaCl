# Defects 6–10 — the SA reachability rule and the permission vocabulary

**Status:** RESOLVED upstream, 2026-08-19 (branch `merge/tracker-x-upstream`).
D6: `nacl-sa-feature` reads `HAS_PERMISSION → DomainEntity`. D7: readers exempt
`SystemRole.name IN ['SystemBot','SYSTEM']` and the prose now describes the
role-name test. D8: `HAS_INBOUND_ACTION` carries a `uc` merge-key discriminator;
legacy un-discriminated edges on a shared Form report `undetermined-shared-form`
instead of passing. D9: `Module DEPENDS_ON` and `ACQUIRES_LOCK` documented in
`docs/graph-schema.md` and `graph-infra/schema/sa-schema.cypher`. D10: the
`graph-stale` gate is mode-aware — in `graph.mode: remote` the snapshot delta
downgrades to a recorded WARNING (L8 content checks keep the staleness
protection). D11: `backfill-all` sets `has_ui=true` only where a Form exists and
never writes `false`; NULL stays in the gate's evaluated population.
**Found:** 2026-08-19, while closing the `togetgo` project graph's nav-actions gap
**Class:** Status / Artifact Drift, plus one Reader/Writer Mismatch
**Affects:** `nacl-sa-ui`, `nacl-sa-uc`, `nacl-sa-feature`, `nacl-sa-roles`,
`nacl-tl-review`, `nacl-tl-release`, `docs/graph-schema.md`,
`graph-infra/schema/sa-schema.cypher`

## Summary

Five findings, all reproducible from the files alone. Four are the same shape as
Defect 5 in `tl-task-vocabulary-defect.md`: a fact is declared in more than one
place and the declarations disagree, so a writer and a reader that both follow the
documentation still miss each other. The fifth is a gate whose comparison is
incompatible with a graph mode the framework itself offers.

Every finding below was verified against the source files in the repository root,
not the built copy under `plugins/`.

---

## Defect 6 — `HAS_PERMISSION` is read from a label that does not exist

Three places agree the edge points at a `DomainEntity`:

- `graph-infra/schema/sa-schema.cypher:203` —
  `(:SystemRole)-[:HAS_PERMISSION {crud: String}]->(:DomainEntity)`
- `docs/graph-schema.md:147` — `HAS_PERMISSION | SystemRole → DomainEntity`
- `nacl-sa-roles/SKILL.md:438`, the only writer —
  `MERGE (sr)-[p:HAS_PERMISSION]->(de)` where `de` is matched as a `DomainEntity`
  (`:103`, `:462`, `:527`, `:758`, `:767`, `:817` all repeat the same target)

One reader disagrees:

- `nacl-sa-feature/SKILL.md:186` —
  `OPTIONAL MATCH (sr)-[:HAS_PERMISSION]->(p:Permission)`

The label `Permission` is declared nowhere. `grep -rn ":Permission\b"` across
`graph-infra/schema/` and `docs/graph-schema.md` returns nothing. The `OPTIONAL
MATCH` therefore binds `p` to null on every graph that exists, and the
`permission_count` this query feeds is always 0 — including on a graph where
`nacl-sa-roles` wrote a complete permission matrix.

Because the match is `OPTIONAL`, nothing errors and nothing refuses. The impact
report simply understates the blast radius of a role change by exactly the whole
permission matrix.

**Suggested fix:** change `:Permission` to `:DomainEntity` in
`nacl-sa-feature/SKILL.md:186`, or — if a `Permission` node was intended by a
later design — declare it in the schema and give it a writer. Do not leave a
reader pointed at an undeclared label.

---

## Defect 7 — the system-actor exemption can never fire

`nacl-sa-uc/SKILL.md:284-288` is the writer. For a system actor it creates:

```cypher
MERGE (sr:SystemRole {name: 'SystemBot'})
ON CREATE SET sr.id = 'SR-SystemBot', sr.description = 'Automated system actor', …
```

Three readers exempt system-triggered use cases by comparing that same name
against a different literal:

- `nacl-sa-ui/references/reachability.cypher:163` — `WHERE coalesce(role.name, '') <> 'SYSTEM'`
- `nacl-sa-ui/SKILL.md:1345` — the same clause
- `nacl-tl-review/SKILL.md:212` — the same clause, inside the mandatory
  `nav_actions_consumer_check` gate

`'SystemBot' <> 'SYSTEM'` is true, so a use case whose actor was written exactly
as `nacl-sa-uc` specifies is never exempted. It falls through to the reachability
blocker and is reported as needing a user affordance it is not supposed to have.

The prose reinforces the mismatch rather than resolving it:
`nacl-tl-review/SKILL.md:189` and `nacl-sa-ui/SKILL.md:585` both describe the
exemption as `UseCase.actor = 'SYSTEM'` — a *property* on the UseCase — while the
query tests the *name of the related SystemRole node*. Two different facts under
one sentence.

On the `togetgo` graph the second exemption clause (`has_ui = false`) happened to
catch all eight system-actor use cases, so the defect is currently latent there.
A project whose system-actor UC has `has_ui` unset would hit it immediately.

**Suggested fix:** pick one canonical spelling, and make the readers test what the
writer wrote. Testing `role.name` against `'SystemBot'` matches today's writer;
testing `uc.actor` matches today's prose. The two must not stay split.

---

## Defect 8 — the reachability rule keys on the Form, so a shared Form hides a gap

`nacl-sa-ui/references/reachability.cypher:161-180` enumerates actor-triggered use
cases (Step 2), pulls each one's Forms (Step 3), then checks inbound
`HAS_INBOUND_ACTION` edges **on the Form** (Step 4). The edge carries no use-case
discriminator.

When two use cases share one Form, an affordance recorded for either one satisfies
the check for both. Worked example from `togetgo`: UC-023 "Send Chat Message" and
UC-024 "Edit Chat Message" both `USES_FORM` `FORM-ChatMessage`. Recording the
composer's genuine "Send" button turned UC-024 green as well — although
`apps/web/src/components/chat/MessageBubble.tsx` offers only "Copy", and edit was
deliberately deferred and never built.

This is the exact failure the rule exists to catch — a use case with no way for the
user to reach it — and the rule reports it as covered. The honest edge was not
removed to keep the row red, because that would falsify the shipped app in the
opposite direction; there is no way to express the truth in the current schema.

**Suggested fix:** either put the use case on the edge
(`HAS_INBOUND_ACTION {uc: 'UC-023'}`) and match on it, or require that a Form
belong to exactly one UseCase and validate that invariant. Anything that lets one
edge answer for two use cases reproduces this.

---

## Defect 9 — `docs/graph-schema.md` omits two edges the skills write

- **`(:Module)-[:DEPENDS_ON {type, description}]->(:Module)`** is declared in
  `nacl-sa-architect/SKILL.md:40`. `docs/graph-schema.md` lists `DEPENDS_ON` only
  twice — `UseCase → UseCase` (`:139`) and `Task → Task` (`:233`). A reader who
  trusts the schema doc will treat a module-level dependency edge as junk data.

- **`ACQUIRES_LOCK`** is written by the RuntimeContract subgraph
  (`nacl-sa-uc/SKILL.md`, `nacl-sa-uc/references/runtime-contract.cypher`) and is
  named in `nacl-tl-core/references/gate-fire-catalog.md` and
  `project-gap-closure.md`. It appears in neither `docs/graph-schema.md` nor
  `graph-infra/schema/`.

Neither omission breaks a query today. Both make the schema doc unsafe to use as
the authority it presents itself as, which is how Defect 5 and Defect 6 became
possible.

**Suggested fix:** add both to `docs/graph-schema.md` and to the schema file, or
state explicitly in the doc that it is partial and name the authority.

---

## Defect 10 — the `graph-stale` gate is incompatible with the shared-graph mode

`nacl-tl-release/SKILL.md:228` defines staleness as:

> Any node-count delta > 0 OR any label histogram delta OR any rel-type histogram
> delta = STALE.

The baseline is captured live at Step 0 (`:150`, `:522-529`) and diffed at
pre-push (`:1086-1089`) and Step 7.

`nacl-tl-next/SKILL.md:120` documents `config.yaml` `graph.mode: remote` as "one
shared graph, several developers". On such a graph, any write by any other
developer during a release — a task claim, a status update, an `/nacl-sa-uc`
run — produces a non-zero delta and halts the release with `graph-stale`, even
though nothing about the released commit is stale.

**Correction to an earlier internal note.** I had previously recorded this as
"the gate fires on the release's own writes, so it is structurally broken every
run". That is **not** supported by the files: `nacl-tl-release/SKILL.md:1652`
shows the only graph write in the skill is at Step 7, and the check runs as
Step 7's pre-flight, before it. On a single-developer local graph a clean run
passes. The defect is narrower than I first claimed, and is stated above as what
the files actually support.

**Suggested fix:** scope the diff to labels the release does not expect to move,
or make the comparison mode-aware — an exact-equality snapshot diff cannot
coexist with a concurrently-written shared graph.

---

## How these were found

All five surfaced while closing a single project-level gap: the `togetgo` graph
had 15 `ACTOR` edges across 68 use cases because the fact lived in a
`uc.actors` property and never in the edge the skills traverse. Backfilling the
edge armed `nav_actions_consumer_check` for the first time, which is what made
Defects 7 and 8 observable at all. Before that, the gate matched almost nothing
and passed vacuously.

That is worth noting on its own: a gate whose opening `MATCH` finds no rows
returns no rows, and a check that returns no rows passes. Four of the five
findings here were invisible for as long as the data was missing.

---

## Defect 11 — `backfill-all`'s `has_ui` heuristic hands out the exemption it promises not to

`nacl-sa-flags/SKILL.md:73` states the governing principle for every backfill
default:

> These are **safe defaults** — always biased toward "no exemption" so the
> validator surfaces real issues.

`:76`, three lines later, defines the one heuristic it calls fully deterministic:

> Derived from edges: `true` if `(uc)-[:USES_FORM]->(:Form)` exists, otherwise
> `false`. Fully deterministic — backend-only UCs (no form) get `has_ui=false`,
> UCs with forms get `has_ui=true`.

The Cypher at `:160-164` implements exactly that.

`has_ui = false` **is** an exemption. `nacl-tl-review/SKILL.md` lists it among
the three flags that make a UC exempt from the nav-actions consumer check, beside
`actor = 'SYSTEM'` and `entrypoint_type IN ['deep-link-only','embed-only']`. The
reachability query at `nacl-sa-ui/references/reachability.cypher` filters on
`coalesce(uc.has_ui, true) = true` before it looks for anything.

So the derivation is circular in the one direction that matters. A UC the SA
layer has not yet detailed has no Form. No Form means `has_ui = false`. `has_ui =
false` means the gate that exists to notice a missing Form never evaluates it.
The gap is not merely unreported — it is rendered permanently invisible, and the
resulting flag is indistinguishable in the graph from a deliberate "this is a
backend-only use case" decision made by an architect.

The other four heuristics in the same section obey the stated principle: three
default to `false` where `false` means "no exemption", and `field_category`
defaults to `input` specifically so it surfaces in L4.1 for review. `has_ui` is
the only one that defaults *into* silence, and it is the only one the document
calls deterministic.

`nacl-sa-uc/SKILL.md:4.1` already senses the problem and understates it:

> If you forget to set it during creation, `nacl-sa-flags backfill-all` will
> derive it from the presence of `USES_FORM` after the fact, but setting it
> explicitly here is preferred — it carries the original design intent rather
> than reading state back.

"Preferred" is too weak. Reading the state back does not merely lose intent; it
suppresses the check that would have recovered the intent.

### Observed on togetgo

Thirteen shipped, user-facing screens carried `has_ui = false` — the event feed,
the discovery map, My Events, chat thread history, the public profile, the share
and duplicate controls, both review sheets, and three more. All thirteen have
tasks, code, and tests. None had ever been evaluated by the nav-actions gate. The
gate's evaluated population was 26 of 68 UCs; authoring the missing Forms took it
to 39, and all thirteen passed on the first run because the affordances had been
there in the code the whole time.

This defect is the same shape as Defects 6–8: a gate that fails open, invisible
for exactly as long as the data it needs is missing. It differs in being
self-reinforcing — here the missing data is what suppresses the check that would
have demanded it.

### Suggested direction (not applied)

Do not derive `has_ui` from `USES_FORM`. Either leave it NULL and have the
validator report "undetermined" as a finding, or write the derived value to a
separate property (`has_ui_derived`) that the reachability filter deliberately
ignores, so a machine guess can never be mistaken for an architect's decision.
