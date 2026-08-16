# nacl-tl-premortem Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a technical pre-mortem skill (`nacl-tl-premortem`) to the NaCl methodology with graph-backed risk storage and gates in fix/plan/hotfix/release.

**Architecture:** New root-level skill directory (prose SKILL.md, opus/strategist tier), two new TL node types (`Risk`, `Premortem`) in the Neo4j schema, gate insertions in four orchestrator skills, registration in manifests/docs, deterministic plugin rebuild.

**Tech Stack:** Markdown skill files, Cypher (Neo4j 5.x), Node build scripts (`scripts/build-plugin.mjs`, `scripts/build-codex-plugin.mjs`), Python validator (`scripts/validate-codex-skills.py`).

**Spec:** `docs/superpowers/specs/2026-08-15-nacl-tl-premortem-design.md` (approved). Source skill being adapted: `~/technical-premortem.md` (outside the repo; its content is reproduced in Task 1 below — the plan is self-contained).

## Global Constraints

- Verdict semantics (user-approved): verdict = amount of plan rework, NOT a stop gate. `go` → proceed unchanged; `go_conditional` → mitigations merged into the plan, then proceed; `no_go` → return to the planning/diagnosis phase, redesign, re-run pre-mortem. User override of `no_go` allowed → `Risk.status='accepted'` + `accepted_rationale`.
- NO-GO loop bound: at most ONE automatic return to re-planning/re-diagnosis. A second `no_go` on the same target fires a USER GATE (present both premortems, ask the user to choose an approach or override).
- All graph writes go through `mcp__neo4j__write-cypher`, reads through `mcp__neo4j__read-cypher`, following nacl-core conventions (Graph Config Resolution, Graph-Down HALT).
- One Cypher DDL statement per transaction (existing schema-file convention).
- `plugin/`, `skills-for-codex/`, `plugins/nacl/` are GENERATED (source chain: root → skills-for-codex → plugins/nacl). Never hand-edit them; regenerate in Task 8.
- The working tree has a pre-existing uncommitted user change in `graph-infra/docker-compose.yml`. Do NOT commit it, and do NOT commit its generated mirror `plugin/graph-infra/docker-compose.yml` (leave both out of every `git add`).
- Known side effect of rebuild (Task 8): the committed `plugin/` is stale for `tl-qa`/`tl-review`/`tl-ship` (root skills evolved after the last build). The rebuild will regenerate those too — this is expected and correct; include them in the Task 8 commit.
- Verification commands (this repo's "tests" for prose changes):
  - `node scripts/build-plugin.mjs --check` (CI parity)
  - `node --test scripts/build-plugin.test.mjs`
  - `node --test tests/codex-plugin/scripts/codex-source-drift.test.mjs`
  - `python3 scripts/validate-codex-skills.py`

---

### Task 1: Create `nacl-tl-premortem/SKILL.md`

**Files:**
- Create: `nacl-tl-premortem/SKILL.md`

**Interfaces:**
- Produces: the skill contract used by Tasks 3–6 — invocation `/nacl-tl-premortem <UC###|TECH###|free-text>`, structured result `{verdict: go|go_conditional|no_go, premortem_id: "PM-###", blocking_risks: [...], mitigations: [...]}` returned in the final report, and graph writes per the schema in Task 2.

- [ ] **Step 1: Write the frontmatter** (convention copied from `nacl-sa-architect/SKILL.md`):

```yaml
---
name: nacl-tl-premortem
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
  premortem, or the user says "/nacl-tl-premortem UC### | TECH### | <description>".
---
```

- [ ] **Step 2: Write the skill body.** Structure (headings in this order). Content marked *(verbatim)* is carried over from the source skill `~/technical-premortem.md`; the rest is the graph-first adaptation defined by the spec:

1. `## Contract` — inputs: target (`UC###` / `TECH###` / free-text change description) plus the plan under assessment (fix-plan artifact, task file, or chat plan); outputs: chat report (section 8 below) + graph writes; runs on `strategist` (opus). Invoked as sub-agent by `nacl-tl-fix`, `nacl-tl-plan`, `nacl-tl-hotfix`, or directly by the user.
2. `## Role` *(verbatim, translated frame kept)* — the agent assumes the change is **merged and deployed and has failed**, and explains the failure backward. State the cognitive rationale: humans and models explain a past failure more accurately than they predict a future one.
3. `## Failure paths` *(verbatim)* — the four paths, each must be walked: (1) change itself didn't work; (2) broke a neighbor (regression via hidden coupling / shared state / implicit contract); (3) degraded without breaking (perf, security, readability, DX, tech debt, architecture boundaries); (4) worked but harmed later (prod data volume, load, a week later, on rollback).
4. `## Step 0 — Blast radius (graph traversal, mandatory first)` — replaces the source skill's "ask 2–4 questions". Procedure:
   - Resolve graph config per `nacl-core/SKILL.md` § Graph Config Resolution; Graph-Down HALT applies.
   - From the target Task/UC run reads (via `mcp__neo4j__read-cypher`):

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

   - For each touched DomainEntity, count fan-in (distinct UCs/forms/endpoints touching it) — this feeds the risk criteria.
   - Ask the user ONLY about what the graph cannot know: prod data volumes, infra constraints, external consumers outside the graph. Never invent project structure.
5. `## Failure-scenario taxonomy` *(verbatim — reproduce the full 13-row table)*: correctness; regression/coupling; contracts/integration; data/migrations; performance/scale; security; reliability/failure modes; concurrency; observability; reversibility/rollback; ops/deploy; maintainability; **agent-executor error** (mandatory row: how the implementing agent may misread or misimplement — hallucinated API, touching unrelated files, drifting from spec, skipping tests, "fixing" the wrong thing). For every scenario state the **symptom**, not an abstraction. Minimum 5–10 raw scenarios before filtering.
6. `## Classification` *(verbatim)* — 🐅 Tiger (real, mechanism visible in code/graph terms), 🐯 Paper Tiger (sounds scary, unlikely/manageable, no code evidence), 🐘 Elephant (avoided topic: unverified load-bearing assumption, code nobody understands, skipped test, "later"). Tigers get urgency: `blocking` (mitigation + pre-flight check + trap test BEFORE implementation) / `hotfix` (ship allowed, close within ~N days, needs detection signal + date) / `watch` (log/metric/alert into the register).
7. `## Verdict semantics` — the user-approved loop (copy from Global Constraints above, including the one-retry NO-GO bound and the override path).
8. `## Output` *(verbatim structure)* — summary block (`Затронуто / Обратимость / Рисков: T tigers (blocking: A) · P paper · E elephants / Вердикт`), blast radius, risk-register table (`# | scenario (symptom) | category | urgency | blast radius | detection | mitigation`), per-blocking-Tiger detail (symptom / mechanism / detection / pre-flight check / trap test / mitigation), rollback plan (irreversibility without justification = NO-GO by itself), pre-flight checklist (each item checkable), verdict.
9. `## Graph writes` — after the report is produced:
   - Allocate ids client-side, mirroring the `DEC-NNN` convention in `nacl-tl-fix`: read `MATCH (n:Premortem) RETURN n.id ORDER BY n.id DESC LIMIT 1`, increment (`PM-001` if none); same for `RISK-###`.
   - Write (one call, parameterized):

```cypher
// Params: $pmId, $verdict, $target, $targetIds (Task/UC ids), $risks (list of maps)
MERGE (pm:Premortem {id:$pmId})
SET pm.verdict=$verdict, pm.date=date(), pm.target=$target,
    pm.created_by='nacl-tl-premortem'
WITH pm
UNWIND $targetIds AS tid
  OPTIONAL MATCH (t:Task {id:tid}) FOREACH (_ IN CASE WHEN t IS NULL THEN [] ELSE [1] END | MERGE (pm)-[:ASSESSES]->(t))
  WITH pm, tid
  OPTIONAL MATCH (uc:UseCase {id:tid}) FOREACH (_ IN CASE WHEN uc IS NULL THEN [] ELSE [1] END | MERGE (pm)-[:ASSESSES]->(uc))
WITH DISTINCT pm
UNWIND $risks AS rk
  MERGE (r:Risk {id:rk.id})
  ON CREATE SET r.status='open'
  SET r.scenario=rk.scenario, r.category=rk.category,
      r.classification=rk.classification, r.urgency=rk.urgency,
      r.detection=rk.detection, r.mitigation=rk.mitigation
  MERGE (pm)-[:FOUND]->(r)
```

   - For each risk, link `(r)-[:THREATENS]->(Task|DomainEntity|APIEndpoint)` to the concrete graph nodes named in its mechanism.
   - When a mitigation is materialized as a task (by the calling orchestrator), the caller creates `(r)-[:MITIGATED_BY]->(Task)`; closing that task sets `r.status='mitigated'`.
   - Override: `SET r.status='accepted', r.accepted_rationale=$why` — rationale REQUIRED, refuse to write without it.
10. `## Quality rules` *(verbatim)* — every risk anchored to code/graph facts ("might be a bug" is not a risk); every Tiger has a detection signal, a Tiger without one spawns an Elephant (blind spot); don't inflate hypotheticals into Tigers — a healthy result contains all three classes; label assumptions as assumptions.

- [ ] **Step 3: Verify frontmatter parses** — Run: `python3 -c "import yaml,pathlib; d=pathlib.Path('nacl-tl-premortem/SKILL.md').read_text().split('---')[1]; print(yaml.safe_load(d)['name'])"`
Expected: `nacl-tl-premortem`

- [ ] **Step 4: Commit**

```bash
git add nacl-tl-premortem/SKILL.md
git commit -m "feat(premortem): add nacl-tl-premortem skill — technical pre-mortem gate"
```

---

### Task 2: Graph schema — `Risk` and `Premortem` nodes

**Files:**
- Modify: `graph-infra/schema/tl-schema.cypher` (header line 9; sections 1–3)
- Modify: `nacl-core/SKILL.md` (Schema Reference ~line 126; TL registry table ~lines 208–217)
- Modify: `docs/graph-schema.md` (TL layer section)

**Interfaces:**
- Produces: node/property/relationship names used verbatim by Tasks 1, 3–6: `Risk {id, scenario, category, classification, urgency, detection, mitigation, status, accepted_rationale}`, `Premortem {id, verdict, date, target, created_by}`, rels `ASSESSES`, `FOUND`, `THREATENS`, `MITIGATED_BY`.

- [ ] **Step 1: Update `tl-schema.cypher`.**
  - Line 9: `// Node Labels: Task, Wave, APIEndpoint, Risk, Premortem`
  - Append to section 1 (one statement each):

```cypher
CREATE CONSTRAINT constraint_risk_id IF NOT EXISTS  FOR (n:Risk) REQUIRE n.id IS UNIQUE;

CREATE CONSTRAINT constraint_premortem_id IF NOT EXISTS  FOR (n:Premortem) REQUIRE n.id IS UNIQUE;
```

  - Append to section 2:

```cypher
// Risk.status — filter "all open risks"
CREATE INDEX index_risk_status IF NOT EXISTS  FOR (n:Risk) ON (n.status);

// Risk.urgency — release gate looks up blocking tigers
CREATE INDEX index_risk_urgency IF NOT EXISTS  FOR (n:Risk) ON (n.urgency);
```

  - Append to section 3 (documentation comments, matching existing style):

```
// (:Premortem)-[:ASSESSES]->(:Task|:UseCase)
//   A pre-mortem run assessed this task / use case.
//
// (:Premortem)-[:FOUND]->(:Risk)
//   Risk discovered by that pre-mortem run.
//
// (:Risk)-[:THREATENS]->(:Task|:DomainEntity|:APIEndpoint)
//   Concrete node named in the risk's failure mechanism.
//
// (:Risk)-[:MITIGATED_BY]->(:Task)
//   Mitigation materialized as a task; closing the task sets Risk.status='mitigated'.
//
// Risk {
//   id: String,               // "RISK-###", sequential (mirror of DEC-NNN allocation)
//   scenario: String,         // symptom-level failure description
//   category: String,         // taxonomy row: correctness|regression|contracts|data|performance|security|reliability|concurrency|observability|reversibility|ops|maintainability|agent-error
//   classification: String,   // "tiger"|"paper"|"elephant"
//   urgency: String,          // tigers only: "blocking"|"hotfix"|"watch"; else NULL
//   detection: String,        // log/metric/test/alert that reveals the failure
//   mitigation: String,       // planned counter-measure
//   status: String,           // "open"|"mitigated"|"accepted"
//   accepted_rationale: String // REQUIRED when status='accepted' (user override)
// }
//
// Premortem {
//   id: String,               // "PM-###"
//   verdict: String,          // "go"|"go_conditional"|"no_go"
//   date: Date,
//   target: String,           // UC###/TECH###/free-text change label
//   created_by: String        // "nacl-tl-premortem"
// }
```

- [ ] **Step 2: Update `nacl-core/SKILL.md`.**
  - Schema Reference bullet: `tl-schema.cypher — TL layer (3 node types...)` → `TL layer (5 node types: Task, Wave, APIEndpoint, Risk, Premortem)`.
  - TL registry table: header `### TL Layer (7 skills)` → `(8 skills)`; add row `| nacl-tl-premortem | Pre-mortem risk gate (Risk/Premortem nodes) |`. (Deliberate design decision to list it in the core table; do not re-derive a criterion from this and do not touch other rows.)

- [ ] **Step 3: Update `docs/graph-schema.md`** — in the TL-layer section, document both node types and the four relationships using the same wording as Step 1's comment block (adapted to the doc's table/prose format; open the file and follow its local structure).

- [ ] **Step 4: Verify** — Run: `grep -c "constraint_risk_id\|constraint_premortem_id" graph-infra/schema/tl-schema.cypher`
Expected: `2`

- [ ] **Step 5: Commit**

```bash
git add graph-infra/schema/tl-schema.cypher nacl-core/SKILL.md docs/graph-schema.md
git commit -m "feat(premortem): Risk/Premortem node types in TL schema"
```

---

### Task 3: Gate in `nacl-tl-fix` (Phase A → Phase B)

**Files:**
- Modify: `nacl-tl-fix/SKILL.md` — insert a new section immediately BEFORE the line `## Phase B — EXECUTE (Steps 6–8, this skill / sonnet)` (currently line 979).

**Interfaces:**
- Consumes: Task 1's invocation contract and result shape; Phase A's fix-plan artifact (existing).

- [ ] **Step 1: Insert this section** (verbatim, adjust nothing but surrounding blank lines):

```markdown
## Phase A.5 — PRE-MORTEM GATE (L2/L3 only)

**Trigger.** Runs after Phase A returns the fix-plan and the USER GATE (L2/L3)
has resolved, and ONLY when the classification is L2 or L3-spec-gap. L0/L1 skip
this gate entirely — proceed straight to Phase B.

**Run.** Invoke `/nacl-tl-premortem` (strategist sub-agent, opus) with the
fix-plan artifact as the plan under assessment and the affected UC/Task ids as
targets. When the Agent tool is unavailable (Codex runtime), run the premortem
skill inline before Phase B.

**Verdict handling (plan-rework semantics):**
- `go` — proceed to Phase B unchanged.
- `go_conditional` — merge every blocking-Tiger mitigation into the Phase B
  plan before Step 6: pre-flight checks become Step 6 sub-steps; trap tests are
  added to the `/nacl-tl-regression-test` request (Step 6d); hotfix-urgency
  risks stay in the graph as open `Risk` nodes with their dates. Then proceed.
- `no_go` — return ONCE to Phase A: re-run diagnosis with the premortem's
  blocking Tigers as additional input, produce a revised fix-plan, re-run this
  gate. If the second premortem also returns `no_go` — STOP and fire a USER
  GATE: present both premortems and ask the user to pick an approach or
  override (`Risk.status='accepted'` + rationale, recorded by the premortem
  skill).

**Report.** Step 8's report gains one line:
`Premortem: PM-### — <verdict> (T tigers / P paper / E elephants)` or
`Premortem: skipped (L0/L1)`.
```

- [ ] **Step 2: Verify placement** — Run: `grep -n "Phase A.5 — PRE-MORTEM GATE" nacl-tl-fix/SKILL.md` and confirm the line number is smaller than that of `## Phase B — EXECUTE`.

- [ ] **Step 3: Commit**

```bash
git add nacl-tl-fix/SKILL.md
git commit -m "feat(premortem): L2/L3 pre-mortem gate between fix Phase A and B"
```

---

### Task 4: Gate in `nacl-tl-plan` (post task-generation)

**Files:**
- Modify: `nacl-tl-plan/SKILL.md` — insert a new section AFTER the task-generation section and BEFORE status.json generation (anchor: the section containing "Generate status.json", currently ~line 1059; insert before its parent heading).

**Interfaces:**
- Consumes: Task 1's contract; generated Task nodes and task files (existing).

- [ ] **Step 1: Insert this section:**

```markdown
## Pre-Mortem Pass (risky tasks only)

After Task/Wave nodes are written and task files generated, select tasks
matching ANY risk criterion:

1. task involves a DB schema migration;
2. task changes an existing APIEndpoint (path/shape/contract) rather than
   adding a new one;
3. task touches a DomainEntity with fan-in ≥ 3 distinct consumers
   (UCs/forms/endpoints — count via graph traversal);
4. task upgrades a dependency.

For each selected task invoke `/nacl-tl-premortem <TASK-ID>` (strategist
sub-agent). Verdict handling:

- `go` — nothing changes.
- `go_conditional` — mitigations are materialized: pre-flight checks become
  task-file sub-steps; standalone mitigations become new TECH tasks placed
  into the earliest wave that precedes the threatened task, linked
  `(:Risk)-[:MITIGATED_BY]->(:Task)`; trap tests are noted in the task file's
  test section.
- `no_go` — re-plan ONCE for that task (revise approach with the premortem's
  Tigers as input, regenerate the task, re-run the premortem). A second
  `no_go` → USER GATE: present both premortems, ask the user to choose or
  override.

Tasks matching no criterion skip the pass — do not premortem trivial work.
Report the pass in the Output Summary: `Premortems: N run (G go / C cond / X no-go)`.
```

- [ ] **Step 2: Verify placement** — Run: `grep -n "Pre-Mortem Pass" nacl-tl-plan/SKILL.md` — confirm it lands between task generation and status.json sections.

- [ ] **Step 3: Commit**

```bash
git add nacl-tl-plan/SKILL.md
git commit -m "feat(premortem): risky-task pre-mortem pass in planning"
```

---

### Task 5: Gate in `nacl-tl-hotfix` (always, compact)

**Files:**
- Modify: `nacl-tl-hotfix/SKILL.md` — insert a new step between Step 1 TRIAGE (~line 103) and Step 2 PREPARE (~line 131), numbered `Step 1.5` to avoid renumbering the existing 9 steps.

**Interfaces:**
- Consumes: Task 1's contract; hotfix TRIAGE output (existing).

- [ ] **Step 1: Insert this step:**

```markdown
### Step 1.5: PRE-MORTEM (compact) -- announce: "Step 1.5: PRE-MORTEM"

Every hotfix targets main by definition — run a COMPACT premortem, always.
Invoke `/nacl-tl-premortem` with the hotfix description and affected ids;
compact mode: blast radius + Tigers only (skip full Paper-Tiger/Elephant
enumeration), 3–5 scenarios minimum, verdict required.

- `go` — continue to Step 2.
- `go_conditional` — apply blocking-Tiger mitigations within this hotfix
  (guard, feature flag, trap test) before Step 2; hotfix-urgency risks stay
  open in the graph.
- `no_go` — a hotfix that fails its premortem is not a hotfix: STOP and
  route back to `/nacl-tl-fix` for a proper fix (no automatic retry here —
  emergency path defers to the full pipeline). User may override with
  rationale (`Risk.status='accepted'`).

This step is exempt from `--yes` (it is a safety prompt, not a convenience
prompt) only when the verdict is `no_go`; `go`/`go_conditional` do not prompt.
```

- [ ] **Step 2: Verify** — Run: `grep -n "Step 1.5: PRE-MORTEM" nacl-tl-hotfix/SKILL.md`
Expected: one hit between the TRIAGE and PREPARE step headings.

- [ ] **Step 3: Commit**

```bash
git add nacl-tl-hotfix/SKILL.md
git commit -m "feat(premortem): mandatory compact pre-mortem in hotfix"
```

---

### Task 6: Release enforcement in `nacl-tl-release`

**Files:**
- Modify: `nacl-tl-release/SKILL.md` — (a) extend the pre-merge graph-proof gate at the top of Step 2 / "MERGE TO MAIN (USER GATE)" (~lines 361–413); (b) add a failure status to the failure-status list (~line 1025); (c) add hotfix-risk reminders to the final report section.

**Interfaces:**
- Consumes: Task 2's schema (`Risk`, `Premortem`, `ASSESSES`, `FOUND`).

- [ ] **Step 1: Add to the pre-merge gate** (alongside the existing Task-node / Decision-node checks):

```markdown
**Open blocking-Tiger check (premortem gate).** For the tasks in this release:

    // mcp__neo4j__read-cypher — Params: $taskIds
    MATCH (pm:Premortem)-[:ASSESSES]->(t:Task) WHERE t.id IN $taskIds
    MATCH (pm)-[:FOUND]->(r:Risk {classification:'tiger', urgency:'blocking', status:'open'})
    RETURN r.id, r.scenario, t.id AS task

Any row → HALT with status OPEN BLOCKING RISK — an open blocking Tiger means
its mitigation task was never completed (`MITIGATED_BY` task not done) and the
risk was not accepted. Resolution: complete the mitigation task, or the user
overrides (`Risk.status='accepted'` + `accepted_rationale`). Same severity as
a Verification gap.
```

- [ ] **Step 2: Add the failure status** to the failure-status list (match the local format of the entries around line 1025):

```markdown
— Step 2 premortem gate found an open blocking Risk (Tiger) on a release task.
```

- [ ] **Step 3: Add to the final release report:** a `Risk reminders` line listing open `urgency:'hotfix'` risks with their dates for tasks in the release (same read pattern as Step 1 with `urgency:'hotfix'`), or `none`.

- [ ] **Step 4: Verify** — Run: `grep -n "OPEN BLOCKING RISK" nacl-tl-release/SKILL.md`
Expected: ≥ 2 hits (gate + status list).

- [ ] **Step 5: Commit**

```bash
git add nacl-tl-release/SKILL.md
git commit -m "feat(premortem): release gate blocks on open blocking Risks"
```

---

### Task 7: Registration, routing, counts, docs

**Files:**
- Modify: `.claude/agents/strategist.md` (frontmatter description "Routes skills:" list, AND the body list around line 39)
- Modify: `scripts/codex-plugin-manifest.json` (`rootPackages` array)
- Modify: `scripts/plugin-manifest.json` (same array if present — open and check)
- Modify: `scripts/validate-codex-skills.py:14` (`EXPECTED_SKILL_COUNT = 60` → `61`)
- Modify: `README.md:16` ("sixty internal skills" → "sixty-one internal skills")
- Modify: `README.ru.md` (the Russian twin of that sentence — find with `grep -n "шестьдесят\|60" README.ru.md`)
- Modify: `docs/skills-reference.md` + `docs/skills-reference.ru.md` (TL section table row)
- Modify: `docs/agents.md:100` + `docs/agents.ru.md:100` region (strategist **Skills:** list)
- Modify: `docs/skills-guide.md` (~line 89 table "which skill for which job" — add a premortem row; check `docs/skills-guide.ru.md` for a twin)
- Modify: `CHANGELOG.md` (new `## [Unreleased]` section at top — the repo has no Unreleased section today; create it above `[2.24.0]`, Keep-a-Changelog format)

- [ ] **Step 1: Routing** — add `nacl-tl-premortem` to both "Routes skills" occurrences in `.claude/agents/strategist.md` (frontmatter description and body).

- [ ] **Step 2: Manifests** — add `"nacl-tl-premortem"` to `rootPackages` in `scripts/codex-plugin-manifest.json` (alphabetical position among nacl-tl-*); open `scripts/plugin-manifest.json` and mirror if it carries the same list. Do NOT touch `plugins/nacl/resources/package-index.json` (generated).

- [ ] **Step 3: Counts** — bump `EXPECTED_SKILL_COUNT` to 61; update README.md / README.ru.md wording. Then sweep for stragglers: `grep -rn "\b60\b" scripts/*.py scripts/*.mjs tests/codex-plugin/scripts/*.mjs | grep -iv "port\|line\|x60\|timeout"` — fix any hit that counts skills.

- [ ] **Step 4: Docs** — skills-reference row (EN):
`| \`nacl-tl-premortem\` | Technical pre-mortem of a planned change: blast radius via graph, Tiger/Paper/Elephant risk register, rollback plan, GO/NO-GO as plan rework. Writes Premortem/Risk nodes. | \`/nacl-tl-premortem UC101\` | — |`
plus the RU twin translated in the local style; strategist skills list in docs/agents.md/.ru.md.

- [ ] **Step 5: CHANGELOG** — add:

```markdown
## [Unreleased]

### Added
- **`nacl-tl-premortem`** — technical pre-mortem skill: graph-traversal blast radius, Tiger/Paper-Tiger/Elephant risk register stored as `Premortem`/`Risk` nodes, verdict as plan rework (GO / GO-with-conditions / NO-GO). Gates wired into `nacl-tl-fix` (Phase A.5, L2/L3), `nacl-tl-plan` (risky-task pass), `nacl-tl-hotfix` (compact, always), and a `nacl-tl-release` pre-merge check on open blocking Risks.
- **`Risk` / `Premortem` node types** in `graph-infra/schema/tl-schema.cypher` (TL layer 3 → 5 node types).
```

- [ ] **Step 6: Verify** — Run: `python3 scripts/validate-codex-skills.py`
Expected: FAIL (count mismatch is fine at this point — skills-for-codex not yet regenerated; a failure mentioning 61 vs 60 confirms the bump landed). Any OTHER error must be fixed now.

- [ ] **Step 7: Commit**

```bash
git add .claude/agents/strategist.md scripts/codex-plugin-manifest.json scripts/plugin-manifest.json scripts/validate-codex-skills.py README.md README.ru.md docs/skills-reference.md docs/skills-reference.ru.md docs/agents.md docs/agents.ru.md docs/skills-guide.md docs/skills-guide.ru.md CHANGELOG.md
git commit -m "feat(premortem): register skill — routing, manifests, counts, docs"
```

---

### Task 8: Rebuild generated trees and verify

**Files:**
- Regenerate: `plugin/`, `skills-for-codex/`, `plugins/nacl/` (via build scripts only)

- [ ] **Step 1: Rebuild** — Run: `node scripts/build-codex-plugin.mjs && node scripts/build-plugin.mjs`
(Order: codex build feeds the root → skills-for-codex → plugins/nacl chain.) If either script rejects the new skill, fix the root-level input, never the generated output.

- [ ] **Step 2: Validate skills** — Run: `python3 scripts/validate-codex-skills.py`
Expected: PASS with 61 skills.

- [ ] **Step 3: Run the build test suites** — Run: `node --test scripts/build-plugin.test.mjs $(ls tests/codex-plugin/scripts/*.test.mjs | grep -v docker-e2e)`
Expected: all pass. Notes:
  - `codex-source-drift` failing on files unrelated to premortem (tl-qa/tl-review/tl-ship) is the known stale-plugin drift — Step 1's rebuild fixes it; include those files in the commit.
  - A failure in `ci-ownership.test.mjs` or `nacl-agent-profiles.test.mjs` means a registration file this plan hasn't enumerated (ownership entry for the new skill dir, or an agent-profile skill list) — find it and update it at the ROOT level, never in generated trees.
  - `plugin-docs.test.mjs` / `nacl-submission-readiness.test.mjs` failures usually mean a hard-coded doc sentence or pinned skill set missed in Task 7 Step 3's sweep — fix the source doc/count.

- [ ] **Step 4: CI parity check** — Run: `node scripts/build-plugin.mjs --check`
Expected: clean (no drift).

- [ ] **Step 5: Commit** — stage the regenerated trees EXCEPT the user's docker-compose mirror:

```bash
git add plugin/ skills-for-codex/ plugins/
git restore --staged plugin/graph-infra/docker-compose.yml
git commit -m "chore(premortem): rebuild generated plugin trees"
```

- [ ] **Step 6: Final sweep** — Run: `git status --short`
Expected: only `M graph-infra/docker-compose.yml` (the user's pre-existing change) and possibly its plugin mirror remain uncommitted.
