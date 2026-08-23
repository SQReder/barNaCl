---
name: tl-release
model: sonnet
effort: low
description: |
  Full release pipeline: merge verified PRs to main, wait for production CI,
  health check, version bump, git tag, changelog, GitHub release, GitHub Projects notification.
  Use when: create release, bump version, merge and release, generate release notes,
  tag version, or the user says "/nacl:tl-release".
---

## Contract

**Inputs this skill consumes:**
- Per-PR underlying UC statuses (from graph or .tl/status.json)
- GitHub CI status per PR

**Outputs this skill produces:**
- Headline one of: RELEASE COMPLETE / RELEASE HALTED — {SUFFIX} /
  RELEASE INCOMPLETE — REGRESSION
- Release tag (created only on aggregated PASS)
- Per-UC table in release notes
- `delivered_in_release` graph stamp gated on PASS

**Downstream consumers of this output:**
- GitHub release
- Deploy pipeline (downstream of merge to main)

**Contract change discipline:**
If this skill's output contract changes, every downstream consumer listed above
must be audited and updated in the same release. The 0.10.0→0.10.1 regression
was caused by the absence of this discipline. `nacl-tl-fix` changed its output
contract (new status vocabulary, new header strings, new `Status:` field)
without auditing `nacl-tl-reopened` and `nacl-tl-hotfix`, which were the only
two skills that consume its output. Had a `## Contract` section existed in
`nacl-tl-fix`, the update would have included a list of downstream consumers,
making the audit mandatory and visible.

---

# TeamLead Release — Merge + Deploy + Version + Notify

## Your Role

You execute the full release pipeline: merge verified feature branch PRs into main, verify production deployment, bump version, create git tag, aggregate changelog into release notes, and notify stakeholders via GitHub Projects.

## Key Principle

```
Release = Merge PRs + Verify Deploy + Tag Version + Notify.
With feature-branch strategy, PRs must be merged before tagging.
With direct strategy, merge steps are skipped (code already on main).
Version follows SemVer. Changelog comes from .tl/changelog.md.
```

---

## Invocation

```
/nacl:tl-release                       # full release: merge PRs + deploy verify + version + tag
/nacl:tl-release --minor               # force minor version bump
/nacl:tl-release --major               # force major version bump
/nacl:tl-release --patch               # force patch version bump
/nacl:tl-release --dry-run             # show what would be merged + version bump, no action
/nacl:tl-release --pr 42,45            # merge specific PRs (skip discovery)
/nacl:tl-release --yes                 # skip user confirmation gates
```

### Removed Flags (W4-blocking-release)

Five flags were REMOVED in W4-blocking-release across the chain.
The literal flag tokens have been scrubbed from this skill's prose
to satisfy the W4 grep acceptance check (a literal-token search
across the skill family must return empty). The removed flags are
identified here by descriptive name only:

| Removed flag (descriptive name) | Replacement |
|---|---|
| the SKIP-MERGE flag (was: tag-only mode bypassing the merge action) | For prototype projects with `git.strategy == "direct"`, the merge action is skipped by configuration (no PRs to merge). For standard projects, every release goes through PR + CI. Direct-strategy releases on `project_kind: prototype` require a signed exception with `affected_gates: [skipped-pr, skipped-ci]`. |
| the SKIP-VERIFY flag (was: bypass staging verification; lived on `nacl-tl-deliver`, consumed here) | Removed at source in W4. The release-time read of `verification_evidence = 'no-test'` no longer has an upstream producer. Bulk-bypass routes through emergency mode (see below). |
| the SKIP-DEPLOY flag (was: bypass health check; lived on `nacl-tl-deliver`, consumed here) | Removed at source in W4. Missing PROD_GOLDEN_PATH evidence is now a release-blocker. |
| the NO-TEST flag (was: permitted `no-test` evidence; lived on `nacl-tl-full` / `nacl-tl-conductor`, consumed here) | Removed at source in W4. `no-test` evidence is no longer producible by the chain. |
| the FORCE flag (was: per-skill bypass; lived on `nacl-tl-reconcile`, consumed here transitively) | Removed at source in W4. |

(W3 also removed the bulk-QA-skip flag; W5 will remove the SKIP-
DELIVER flag; W9 will remove the SKIP-PLAN flag. None of these are
re-enabled by signed exceptions.)

The bulk-bypass use case those flags served is now routed through
**emergency mode** — see
`${CLAUDE_PLUGIN_ROOT}/nacl-tl-core/references/emergency-mode.md`. Emergency mode is a
separate top-level invocation pattern (three env vars), NOT a
flag, and is loudly recorded in `release-status.json` +
`.tl/changelog.md` + `.tl/emergencies/<timestamp>-<slug>.yaml`.

### Configuration Resolution

**IMPORTANT:** Read `config.yaml` first for all settings. Fall back to defaults if missing.

| Data | Source priority (check in order, use first found) |
|------|--------------------------------------------------|
| Git strategy | `git.strategy` > fallback `"feature-branch"` |
| Base branch | `git.main_branch` > fallback `"main"` |
| Merge method | `git.merge_method` > fallback `"squash"` |
| Production URL | `deploy.production.url` > no default |
| Production deploy topology | `deploy.production.deploys_from` > fallback `"merge"` (`merge` \| `tag`) |
| Health endpoint | `deploy.production.health_endpoint` > fallback `"/api/health"` |
| CI timeout | `deploy.production.ci_timeout` > fallback `600` (seconds) |
| CI platform | `deploy.ci_platform` > detect from `.github/workflows/` |
| GitHub to_release status | `github.status.to_release` |
| GitHub done status | `github.status.done` |
| Tracker verbs | `${CLAUDE_PLUGIN_ROOT}/nacl-tl-core/references/tracker-protocol.md` — exact `gh` commands for every status move and comment |

If config.yaml missing → use all fallback defaults. If GitHub Projects is not configured → skip task discovery and moves.

---

## State File: `.tl/release-status.json`

Persists release progress for resumption:

```json
{
  "started": "2026-04-11T14:00:00Z",
  "prs": [
    { "number": 42, "title": "feat: UC-028 Funnel event tracking", "status": "merged" },
    { "number": 45, "title": "feat: UC-029 Scene prompt display", "status": "pending" }
  ],
  "merge": { "status": "in_progress", "merged_count": 1, "total": 2 },
  "ci": { "status": "pending" },
  "health": { "status": "pending" },
  "version": { "status": "pending", "bump": null, "value": null },
  "tag": { "status": "pending", "value": null, "pushed_at": null },
  "production": {
    "status": "pending",
    "deployed_sha": null,
    "version": null,
    "verified_at": null,
    "golden_path": { "status": "pending", "ucs": {} }
  },
  "graph": { "status": "pending", "baseline": null },
  "release": { "status": "pending" },
  "tracker": { "status": "pending" }
}
```

**Always update after each step completes.** This enables resumption.

`graph.baseline` is written once, at Step 0, from a live graph read; every
later step reads it and none rewrite it.

`tag.pushed_at` is the UTC timestamp captured immediately before `git push`
of the tag. It lives in the state file rather than a shell variable because
Step 6.5 uses it to select the tag-triggered CI run, and a resumed run has no
shell left over from the session that pushed the tag.

`production` is the **release run's own record of production verification**, and
it is the only thing gate #5 reads. It is written by Step 3c in
`deploys_from: merge` topology and by Step 6.5 in `deploys_from: tag` — in both
topologies by the run that produced the deployment being verified:

```json
"production": {
  "status": "done",
  "deployed_sha": "9f2c1ab…",
  "version": "v1.3.0",
  "verified_at": "2026-04-11T15:20:00Z",
  "golden_path": {
    "status": "verified",
    "ucs": {
      "UC-028": { "status": "VERIFIED", "evidence": ".tl/reports/<release>/uc-028-golden-path/" },
      "UC-029": { "status": "VERIFIED", "evidence": ".tl/reports/<release>/uc-029-golden-path/" }
    }
  }
}
```

`production.status` uses the **section vocabulary** shared by every top-level
section's `status` field — `pending` / `in_progress` / `done` / `failed`, plus the
`deferred_to_tag` sentinel — because that is the vocabulary the resumption scan
compares against. A successful verification writes `"done"`, never `"verified"`:
the scan looks for `production.status != "done"`, so any other success token
reads as incomplete, re-runs a golden path that already passed, and keeps a
finished state file from ever qualifying for archival — the next release would
resume the previous one. The nested `golden_path.status` is a different field
with its own vocabulary (`pending` / `verified` / `not_required` / `failed`) and
is read only by gate #5.

`production.deployed_sha` is the commit the verified deployment was built from —
`git rev-parse {main_branch}` at Step 3c, the tagged commit at Step 6.5. It is
what binds the evidence to a build, and it is what gate #5 checks: the SHA
recorded here MUST equal the commit Step 6 tags. A record for a different SHA is
evidence about a different build and counts as absent.

`production.version` is the release tag. In `tag` topology Step 6.5 writes it
directly. In `merge` topology the verification happens before the version is
assigned, so Step 6 fills it in after tagging the verified SHA — the version is
a label on the build, not part of what was proven.

---

## Release Blocking Gates (Strict-Only)

**Introduced in:** W4-blocking-release.

The release skill refuses VERIFIED → release-tag / promote when ANY
of the seven conditions below holds. These gates are **strict-only** —
strict is the single, unconditional mode; there is no fallback
branch, no `--skip-*` flag, and no inline operator-prompt override.
The only sanctioned override paths are: (a) a signed exception under
the schema below, and (b) emergency mode (separate invocation,
loudly recorded — see `${CLAUDE_PLUGIN_ROOT}/nacl-tl-core/references/emergency-mode.md`).

The Project-Alpha stale-graph episode (live graph 1,083 nodes vs
handover-artifact 970 nodes; `/nacl:sa-validate full = FAIL` with 1
CRITICAL + 156 WARNINGs; release proceeded under operator override)
and the project-beta health-only episode (`/api/health` returned 200
OK but no upload golden path ever executed; first real call 404'd)
are the canonical episodes these gates exist to prevent.

### The Seven Block Conditions

| # | Condition | Refusal headline | Workflow detail |
|---|---|---|---|
| 1 | Upstream `tl-sync` verdict is `UNVERIFIED` (per W2) — wire-evidence missing for any UC with `actor != SYSTEM` | `RELEASE HALTED — UNVERIFIED (upstream-sync-unverified)` | `upstream-sync-unverified` |
| 2 | `tl-qa` aggregate is `UNVERIFIED` (per W3) — a mandatory stage (typically `LIVE_PROVIDER_SMOKE`) is `NOT_RUN`, OR aggregate weakest-stage rule yielded `UNVERIFIED`. **`PROD_GOLDEN_PATH` is excluded from this gate** — it cannot run before the deploy and is proven by gate #5 instead. **Type-aware** — see below: a fix-only release proves verification through the fix pipeline's own artifacts, not through a QA aggregate it never produces. | `RELEASE HALTED — UNVERIFIED (upstream-qa-unverified)` | `upstream-qa-unverified` |
| 3 | **Graph staleness detected** — snapshot vs live mismatch on the project's Neo4j instance. **Baseline MUST come from a live capture; never from a stale `.cypher` export.** The Step 0 live capture (node count, label histogram, rel-type histogram) held in `release-status.json` as `graph.baseline` is compared to the current live state via direct Cypher query at Step 7. Any node-count delta > 0 OR any label histogram delta OR any rel-type histogram delta = STALE. **Mode-aware (shared graphs):** when `config.yaml` declares `graph.mode: remote` (one shared graph, several developers — see `nacl-tl-next`), an exact-equality snapshot diff cannot coexist with concurrent writers: another developer's task claim or status update during the release produces a non-zero delta that says nothing about *this* release's staleness. In `remote` mode this condition downgrades to a WARNING — record the delta (counts and label/rel-type histograms, baseline vs live) in the release report and in `release-status.json` as `graph.baseline_delta`, but do not halt on it; content-based staleness protection remains fully enforced by conditions #4 and #7 (`/nacl:sa-validate full`, L8), which detect stale *content* rather than concurrent *writes*. In local (default) mode the exact full-graph diff stays as stated and halts. | `RELEASE HALTED — UNVERIFIED (graph-stale)` | `graph-stale` |
| 4 | `/nacl:sa-validate full` reports **`Overall status:` `FAIL`** — the report's own header field, which that skill defines as "one or more CRITICALs". Read the header token, not a `Status:` line: the validation report has no such line, and a gate that greps for one never fires. | `RELEASE HALTED — UNVERIFIED (sa-validate-critical)` | `sa-validate-critical` |
| 5 | **Missing PROD_GOLDEN_PATH evidence.** A bare HTTP 200 from `/health` is `HEALTH_ONLY` evidence and is **never product-readiness evidence**. The release requires a recorded golden-path walk **against the version being released**, for every UC where the W3 matrix marks `PROD_GOLDEN_PATH` mandatory. **Source of truth:** `production.golden_path` in *this run's* `.tl/release-status.json`, bound to the deployed build via `production.deployed_sha` (which Step 6 asserts equals the commit being tagged) — never the `tl-qa` aggregate, which is written per task before the merge and therefore cannot attest any release version (see "Why the QA aggregate cannot satisfy this gate" below). **Evaluated where the evidence can exist:** Step 3c in `deploys_from: merge` topology (after main deployed), Step 6.5 in `deploys_from: tag` (after the tag deployed). | `RELEASE HALTED — UNVERIFIED (missing-prod-golden-path)` | `missing-prod-golden-path` |
| 6 | **PR / CI skipped without `project_kind: prototype` AND a signed exception.** Direct-strategy releases (no PR, no CI) are permitted only when `config.yaml` declares `project_kind: prototype` AND `.tl/exceptions/` contains a valid (unexpired, well-formed) exception with `affected_gates` including the literal `skipped-pr` and / or `skipped-ci` matching what is actually skipped. | `RELEASE HALTED — UNVERIFIED (skipped-pr-without-prototype-exception)` or `(skipped-ci-without-prototype-exception)` | `skipped-pr-without-prototype-exception` or `skipped-ci-without-prototype-exception` |
| 7 | **Stale downstream of an unreviewed change.** `/nacl:sa-validate full` reports a blocking `L8` finding. Two distinct arms: **(7a)** `L8.1` — a node carries `review_status='stale'`, i.e. un-built work whose source spec moved and which was never re-planned. Clear by running `/nacl:tl-plan`. **(7b)** `L8.1b` returned `CRITICAL` — the `spec_drift` backlog (shipped code whose spec moved under it) has outgrown `validation.spec_drift_budget` on count or age. Re-planning cannot clear these; clear them by recording a review verdict per `nacl-tl-fix` Step 7.5b. An `L8.1b` `WARNING` does **not** block. This is distinct from #4 (any CRITICAL) and #3 (snapshot vs live count): #7 is specifically "a recorded change has un-propagated dependents." | `RELEASE HALTED — UNVERIFIED (stale-downstream)` or `(spec-drift-backlog)` | `stale-downstream` or `spec-drift-backlog` |

> Conditions #4 and #7 both surface through `/nacl:sa-validate full`: #4 is the generic "any CRITICAL" gate, #7 names the staleness CRITICAL (L8) specifically so the refusal headline tells the operator *what* to do rather than just "validation failed." If L8 fires, prefer the L8 headline — `stale-downstream` for 7a (the remedy is `tl-plan`), `spec-drift-backlog` for 7b (the remedy is a review verdict, which `tl-plan` cannot supply). Naming the wrong one sends the operator to a skill that cannot close the finding.

### Condition #2 is type-aware (fix PRs prove verification differently)

A `tl-qa` aggregate is produced by the feature pipeline
(`/nacl:tl-plan` → dev → `/nacl:tl-qa`). The bug-fix pipeline never produces
one: `nacl-tl-fix` creates no Task node and runs no QA staging, so a fix-only
release has no aggregate to read. Reading its absence as `UNVERIFIED` halts a
correct release for missing an artifact its own pipeline is not supposed to
create — the same mistake the pre-merge gate already avoids for Task nodes
(Step 2, 1a/1b).

Classify the release candidates by the same rule the pre-merge gate uses
(`fix:` prefix or a `Fix-level:` trailer → FIX PR; otherwise FEATURE PR), then:

- **Any FEATURE PR in the release** → the QA aggregate is required for its
  UC(s), unchanged. Missing or `UNVERIFIED` → `upstream-qa-unverified`.
- **Fix-only release (every candidate is a FIX PR)** → condition #2 is
  satisfied by the fix pipeline's own proof, per level:
  - `L2` / `L3-spec-gap` — every `Fix-decision: DEC-NNN` names a `Decision`
    node with `status='accepted'` (already verified by the Step 2 pre-merge
    gate), **and** each affected Task carries
    `verification_evidence = 'test-GREEN:<path>'` (the regression test
    `nacl-tl-fix` requires before it declares `VERIFIED`).
  - `L0` / `L1` — the `Fix-level:` trailer plus the regression evidence; these
    levels author no Decision by design.
  - Neither present → `RELEASE HALTED — UNVERIFIED (upstream-qa-unverified)`,
    with the detail naming what is missing (Decision, regression evidence, or
    both). The gate is not waived for fix releases; it reads a different proof.
- Condition #5 (`PROD_GOLDEN_PATH`) is unaffected by this branch: where the W3
  matrix marks the stage mandatory for a UC, a fix touching that UC still needs
  a golden-path walk against the released version, run by Step 3c / Step 6.5
  like any other release.

### HEALTH_ONLY vs PROD_GOLDEN_PATH

`HEALTH_ONLY` evidence:

- Is the literal HTTP response from `{production_url}{health_endpoint}` returning 200 OK.
- Confirms the deploy reached a running process and the process can serve at least one HTTP request.
- **Does NOT confirm** that any product flow executed end-to-end against production data, against the production database, against the production provider keys, or with production-grade payload sizes.
- Is the kind of evidence Step 3b of this skill collects.
- Is **NEVER** product-readiness evidence on its own. The project-beta episode (health green; upload golden path 404 on first real call) is the canonical proof.

`PROD_GOLDEN_PATH` evidence (per W3 six-stage decomposition):

- Is a recorded end-to-end run of the UC's primary happy path against production: real auth, real database write, real provider call (with real provider key when applicable), real artifact returned.
- Is defined by W3 (`nacl-tl-qa`, stage `PROD_GOLDEN_PATH`). That definition is normative; the release skill executes the same walk, it does not redefine it.
- Is required by the release gate (condition #5 above) for every UC where the W3 mandatory-stage matrix marks `PROD_GOLDEN_PATH` mandatory.

The release skill MUST distinguish between the two: condition #5
fires when the golden path is missing or not verified on a UC where
the matrix marks it mandatory, EVEN IF the `/health` probe
returned 200. The health probe is a complement to
`PROD_GOLDEN_PATH`, not a substitute.

#### Why the QA aggregate cannot satisfy this gate

`nacl-tl-qa` writes `phases.qa_stages.prod_golden_path` into a **task's**
`status.json` during the QA phase — before the merge, therefore before the
deployment. The evidence string it produces
(`qa-stage:prod-golden-path:VERIFIED` / `…:NOT_RUN`) carries no version, no
commit SHA and no timestamp, so it cannot distinguish "the golden path ran
against the release you are about to ship" from "the golden path ran against
some earlier deploy of the same UC." Reading it as gate #5's proof is vacuous
whenever it is stale, and unsatisfiable whenever it is `NOT_RUN` — because
nothing between the QA phase and the tag ever re-runs the stage.

The release run therefore **produces** this evidence itself, after the
deployment it is releasing exists, and records it version-stamped under
`production.golden_path`. A QA aggregate carrying `NOT_RUN` for
`PROD_GOLDEN_PATH` is normal and expected (the stage is legitimately
"not yet deployed" at QA time); it does not by itself fire gate #5.

This also carves `PROD_GOLDEN_PATH` out of gate #2. Where a project override
marks the stage mandatory (`nacl-tl-qa` § "Mandatory-stage matrix per UC type"),
its `NOT_RUN` forces the QA aggregate to `UNVERIFIED` — correctly, at QA time.
For the **release** gate #2 that single stage is disregarded: blocking on it
would refuse every release for not having done, before the deploy, the thing
that can only be done after it. Gate #5 is what holds the line, and it holds it
against the deployed version. Every *other* mandatory stage still fires gate #2
unchanged.

### `project_kind=prototype` + Signed Exception (the PR/CI carve-out)

**The carve-out is conjunctive.** A direct-strategy release without
PR and without CI is permitted only when **both**:

1. `config.yaml` declares `project_kind: prototype`, AND
2. A signed exception exists with `affected_gates` enumerating
   exactly the gate names being skipped (`skipped-pr`,
   `skipped-ci`, or both).

Neither condition alone is sufficient. Prototype-mode without an
exception → block. Exception without prototype-mode → block (the
exception is rejected at load time as malformed —
`exception-prototype-only-gate-on-standard-project`).

See `${CLAUDE_PLUGIN_ROOT}/nacl-tl-core/references/config-schema.md` § "W4 PR/CI
Carve-Out (binding)".

### Signed Exception Schema (Binding)

`.tl/exceptions/<exception_id>.yaml` is the only override mechanism
for the seven block conditions above (other than emergency mode). The
schema is defined in `.tl/exceptions/_template.yaml`. The eight
required fields are:

| Field | Type | Notes |
|---|---|---|
| `exception_id` | string, format `EXC-YYYY-MM-DD-<slug>` | enforced via regex `^EXC-\d{4}-\d{2}-\d{2}-[a-z0-9][a-z0-9-]*$` |
| `owner` | string | GitHub handle (no `@`) or team name |
| `reason` | string | concrete justification; the literals `"urgent"`, `"blocked"`, `"needed for demo"`, and any single-word value are rejected |
| `created_at` | ISO-8601 timestamp (UTC) | wall-clock at file creation |
| `expiry` | ISO-8601 timestamp (UTC) | wall-clock at which the exception STOPS overriding |
| `affected_gates` | list of strings | MUST enumerate specific gate names; `["*"]`, `["all"]`, or any catch-all token is rejected |
| `affected_projects` | list of strings | project ids the exception applies to |
| `followup_task` | string | task id or in-repo path of the follow-up that closes the underlying issue |

Recognised gate names for `affected_gates` (W4 release-skill set):
`skipped-pr`, `skipped-ci`, `upstream-sync-unverified`,
`upstream-qa-unverified`, `graph-stale`, `sa-validate-critical`,
`missing-prod-golden-path`, `stale-downstream`, `spec-drift-backlog`. (The cross-skill set — `repo-checks-RED`,
`wire-evidence-missing`, `LIVE_PROVIDER_SMOKE`, etc. — is documented
in `.tl/exceptions/_template.yaml` header.)

#### The Four Binding Rules

1. **Expired = blocker.** When `expiry` is in the past at the
   moment the gate is evaluated, the exception is treated as
   ABSENT. The named gate refuses VERIFIED again with no grace
   period. Workflow detail: `exception-expired`.

2. **No silent extension.** Editing the `expiry` of an existing
   exception file is detected as schema tampering (the release
   skill records exception-file content-hashes in
   `release-status.json` on first read; a hash mismatch on the
   same `exception_id` triggers refusal with workflow detail
   `exception-id-reused-without-renewal`).

3. **Renewal requires a new `exception_id`.** The id format
   embeds the creation date and a slug; a renewal is a new file
   with a new id (typically `EXC-<renewal-date>-<same-slug>-r2`).
   The renewal's `reason` field references the prior id.

4. **No blanket overrides.** `affected_gates` MUST enumerate
   specific gate names. `["*"]`, `["all"]`, `["any"]`, or any
   catch-all token is rejected at load time with workflow detail
   `exception-affects-blanket-gates`. Each gate the operator
   wants to override is listed individually.

#### Surfacing

Signed exceptions consumed by a release run are surfaced in
**three places**:

1. **Release notes** — the GitHub release body (Step 8) includes a
   `## Active exceptions` section listing every exception consumed,
   with `exception_id`, `affected_gates`, `expiry`, and
   `followup_task`.

2. **`.tl/release-status.json`** — under a new `"exceptions"` key:
   ```json
   "exceptions": [
     {
       "exception_id": "EXC-2026-05-22-stale-graph-projectalpha",
       "affected_gates": ["graph-stale"],
       "expiry": "2026-05-23T08:35:00Z",
       "followup_task": "TECH-042-graph-refresh"
     }
   ]
   ```

3. **`.tl/conductor-state.json`** — every active exception that
   affects a wave-tip commit is appended to the `exceptions[]`
   array maintained by the conductor (W5 owns the conductor
   reconciliation that keeps this array in sync).

#### Removed-Flag Rule

The five W4-owned removed flags (SKIP-MERGE, SKIP-VERIFY, SKIP-
DEPLOY, NO-TEST, FORCE — see the table in the "Removed Flags"
section above) and the cross-wave removed flags (the bulk-QA-skip
flag owned by W3, the SKIP-DELIVER flag owned by W5, the SKIP-PLAN
flag owned by W9) are **NOT re-enabled by signed exceptions**.
The flag surface is gone. Bulk-bypass routes through emergency
mode only.

### Emergency Mode (the bulk-bypass path)

When a release must advance past one or more of the seven block
conditions in a situation that signed exceptions cannot anticipate
(production outage, security rollback, ransomware response), the
operator invokes **emergency mode**.

Emergency mode is **not** a `--skip-*` flag. It is a triple of
environment variables set on the same shell command:

```bash
NACL_EMERGENCY=1 \
NACL_EMERGENCY_REASON="prod 500s on /api/release/v0.18.0 — rolling back" \
NACL_EMERGENCY_OWNER="magznikitin" \
  claude --skill nacl-tl-release
```

All three are REQUIRED. Behavior:

- Every Strict-Only gate still evaluates.
- Every gate that would have refused VERIFIED prints a bypass
  banner naming itself (one per gate, on stderr).
- The skill advances past the refusal and writes a structured
  event to `.tl/emergencies/<UTC-timestamp>-<slug>.yaml`.
- `release-status.json` gets an `"emergency"` key with the event
  id and bypassed-gate list.
- `.tl/changelog.md` gets a blockquote line under the in-flight
  version heading naming the bypass.
- The terminal `Status:` carries the suffix `(emergency-bypass)`
  and is NEVER promoted to `VERIFIED`.

Full schema and rules: `${CLAUDE_PLUGIN_ROOT}/nacl-tl-core/references/emergency-mode.md`.
Event-file template: `.tl/emergencies/_template.yaml`.

Emergency mode does NOT re-enable any removed flag, does NOT silence
the gates, and does NOT extend over multiple invocations.

---

## Workflow: 9 Steps (+ Step 3c in `merge` topology / Step 6.5 in `tag` topology)

Production verification — health probe, golden-path walk, gate #5 — happens
exactly once per release, at whichever point the deployment being released
actually exists: **3b/3c** when production deploys from `merge`, **6.5** when it
deploys from `tag`. Neither topology runs both, and neither runs neither.

### Step 0: PRE-CHECK

1. Read `config.yaml` → resolve all settings (see table above)

2. If `git.strategy == "direct"`:
   - Skip the **merge** action of Step 2 (no `gh pr merge` calls).
   - **Enforce the W4 PR/CI carve-out (binding):** verify that
     `config.yaml` declares `project_kind: prototype` AND that a
     signed exception under `.tl/exceptions/` lists
     `skipped-pr` (and `skipped-ci` if CI is also skipped) in its
     `affected_gates`. If either condition is missing, refuse with
     `Status: BLOCKED` and one of the workflow details
     `skipped-pr-without-prototype-exception` /
     `skipped-ci-without-prototype-exception`. Do NOT proceed to
     Step 3. (For `project_kind: standard`, `git.strategy == "direct"`
     itself is a configuration error and the prelude refuses with
     workflow detail `direct-strategy-on-standard-project`.)
   - **DO NOT** skip the pre-merge graph-proof gate. The type-aware gate at
     the top of Step 2 (feature PRs → Task-node check + MISSING TASK NODE
     halt; fix PRs → Decision/level check + UNRECORDED SPEC DRIFT halt;
     premortem gate → open-blocking-Tiger check + OPEN BLOCKING RISK halt;
     status branching; REGRESSION exclusion) MUST run in every mode (P1 /
     0.14.0 contract). The direct-strategy carve-out changes which
     artifacts are produced, not whether the gate runs.
   - Run the gate over the candidate UC list collected in Step 1, or
     — if direct-mode bypasses Step 1 entirely — over the UCs
     associated with commits since the last tag (`gh pr list --state
     merged --base {main_branch}` since `git describe --tags --abbrev=0`).
   - After the gate, **complete items 3–6 below first**, then jump to Step 3
     (verify production deployment). Items 3–5 establish the resume mode and
     capture `graph.baseline`; jumping straight to Step 3 leaves the baseline
     unwritten and Step 7 halts with `graph-baseline-missing` at the end of an
     otherwise-clean release. Item 6 is where conditions #4 and #7 are
     evaluated, and direct strategy is the mode with the *least* other
     scrutiny — skipping it here would put two Strict-Only gates back to never
     executing, exactly where they are needed most.

3. Check for existing `.tl/release-status.json`:
   - If it exists and **every** section is `"done"` (or `"failed"`) → the file
     belongs to a finished release, not to this one. Archive it to
     `.tl/releases/{version.value}-status.json` (falling back to
     `{started}-status.json` when no version was ever assigned), remove the
     working file, and continue as a **fresh run**. Without this, "the file
     exists" makes every subsequent release resume into a completed state
     machine and skip its own baseline capture, its own verification, and its
     own version bump.
   - If it exists with any section still incomplete → **RESUME MODE** (skip to
     the incomplete step; see "Resumption Logic").
   - If it does not exist → fresh run.

   Determine this **before** item 4 writes anything: item 4 creates the state
   file on a fresh run, so a resume check placed after it would always read
   `exists`.

4. **Capture the graph baseline (live).** Query the current node count, label
   histogram, and rel-type histogram directly from the project's Neo4j via
   `mcp__neo4j__read-cypher` — never from a `.cypher` export or a
   `_summary.json`, which are stale by construction — and write it to
   `.tl/release-status.json` as `graph.baseline`:

   ```json
   "graph": { "baseline": { "nodes": 1083, "labels": {…}, "rels": {…} } }
   ```

   This is the reading Step 7 diffs against, and it is captured **in this run**:
   the gate asks "did anything write to the graph while the release was in
   flight", so a baseline from an earlier release would answer a different
   question. In RESUME MODE keep the baseline the interrupted run wrote. If the
   state file has none, do **not** capture one here: a baseline taken mid-run is
   taken after whatever the interrupted run already did, so Step 7 would diff
   that snapshot against itself and condition #3 could never fire. Refuse with
   `Status: BLOCKED (graph-baseline-missing)` and offer the two honest exits —
   archive the state file and run fresh from Step 0 (which captures a real
   baseline), or file a signed exception covering `graph-stale`. A fabricated
   baseline is worse than a missing one: the missing one halts, the fabricated
   one passes.

5. Ensure we're on the base branch or can switch to it:
   ```bash
   git fetch origin {main_branch}
   ```

6. **Evaluate block conditions #4 and #7 — run `/nacl:sa-validate full`.** This
   is the step those two gates are evaluated in; without it they are prose that
   never executes. It belongs here because both read model-wide graph state that
   merging code cannot change, and a release that will refuse on a CRITICAL
   should refuse before it merges anything. Read two things off the report:

   - The `**Overall status:**` header field. `FAIL` — that skill's token for
     "one or more CRITICALs" — is condition #4:
     `RELEASE HALTED — UNVERIFIED (sa-validate-critical)`.
   - The `L8` findings. Any node carrying `review_status='stale'` is condition
     #7: `RELEASE HALTED — UNVERIFIED (stale-downstream)`. When both fire,
     prefer the `stale-downstream` headline (see the note under the block
     conditions) — it names the remedy.

   An `(incomplete: N checks skipped)` suffix on the overall status is **not a
   pass**: a skipped check is unverified, not clean, so a `PASS (incomplete: …)`
   whose skipped check is L8 proves nothing about condition #7. List the skipped
   checks in the report and treat the gate as `UNVERIFIED` unless a signed
   exception covers it.

   Re-run this on resume rather than trusting an earlier run's verdict — the
   graph can move between sessions, and the check is read-only and cheap.

---

### Step 1: COLLECT RELEASE CANDIDATES

Find open PRs targeting `{main_branch}` that are ready for release.

**Source A — GitHub Projects (if configured):**
`tracker.list_by_status("to_release")`. For each issue, extract the PR URL from the issue thread (posted by `nacl-tl-ship` / `nacl-tl-deliver`).

**Source B — GitHub (fallback or supplemental):**
```bash
gh pr list --base {main_branch} --state open --json number,title,headRefName,mergeable,reviews,statusCheckRollup
```
Filter to PRs that are:
- Targeting `{main_branch}`
- All CI checks passing (or no CI configured)
- At least one approving review OR authored by automation

**If `--pr 42,45` provided:** skip discovery, use those specific PRs:
```bash
gh pr view 42 --json number,title,headRefName,mergeable,reviews,statusCheckRollup
gh pr view 45 --json number,title,headRefName,mergeable,reviews,statusCheckRollup
```

**If no PRs found:** tag-only mode — code was merged manually or via direct
strategy. Skip the remainder of Step 1, the **merge action** of Step 2, and
Step 3a (there is nothing to merge and no merge to wait for). Step 2's gates
still run, exactly as in direct strategy: the type-aware graph-proof gate, the
upstream-evidence gate (conditions #1 and #2), and the open-blocking-Tiger
check. Skipping Step 2 wholesale would skip all three, and "the release had no
open PRs" is not evidence that its UCs were verified — it is the mode with the
*least* pre-merge scrutiny, not the most. Run the gates over the UCs associated
with commits since the last tag (`gh pr list --state merged --base
{main_branch}` since `git describe --tags --abbrev=0`), the same candidate list
the direct-strategy carve-out uses. Then:

- `deploys_from: merge` — main already moved and production already deployed, so
  **Step 3b and Step 3c still run**, then continue to Step 4. Skipping them
  would ship a release with no health probe and no golden path at all: the one
  path through this skill that reaches `VERIFIED` with zero production evidence.
- `deploys_from: tag` — continue to Step 4; verification happens at Step 6.5. A
  tag-only release still deploys, and an unverified deploy is not a release.

Add the discovered PRs to `.tl/release-status.json`, merging into the file
Step 0 already created — do not rewrite it from scratch, or the run destroys
its own `graph.baseline` and Step 7 has nothing to diff against.

---

### Step 2: MERGE TO MAIN (USER GATE)

**Pre-merge graph-proof gate (runs BEFORE presenting merge plan):**

The gate is **type-aware**: a feature PR proves it shipped a planned UC via its **Task node**;
a fix PR proves it via the **Decision node** `nacl-tl-fix` records (L2/L3-spec-gap) or a
code-only **`Fix-level`** marker (L0/L1) — *not* a Task node, which the bug-fix path correctly
never creates. The per-PR verdict is computed by the single-authority classifier
`${CLAUDE_PLUGIN_ROOT}/nacl-core/scripts/classify-pr-merge.mjs` (pure, never opens Neo4j, pinned by
`classify-pr-merge.test.mjs`); this skill gathers the graph rows + trailers and feeds them in,
so the verdict is reproducible:
```bash
node ${CLAUDE_PLUGIN_ROOT}/nacl-core/scripts/classify-pr-merge.mjs '<pr-json>'   # or a JSON array of PRs
# → { "verdict": "MERGE" | "USER_GATE" | "HALT", "detail": <code|null>, "proof": "<graph proof>" }
```

For each PR in the release candidate list, FIRST classify the PR by its conventional-commit
title prefix (read once: `gh pr view <N> --json title,body,commits`):
- `feat:`/`feature:` — or any non-`fix:` prefix **without** a `Fix-level:` trailer → **FEATURE PR** → 1a.
- `fix:` — or any PR carrying a `Fix-level:` trailer → **FIX PR** → 1b.

**1a. FEATURE PR — Task-node check (unchanged: graph only, no JSON fallback).**
Identify the underlying UC(s) and query the graph:
   ```cypher
   MATCH (t:Task)
   WHERE t.id IN [<UC list>]
   RETURN t.id, t.status, t.verification_evidence
   ```
Feed `{prefix:"feat", taskNodeMissing:<query returned no row>, taskStatus:<t.status>}`. Verdicts:

   | Classifier result | Merge action |
   |-------------------|-------------|
   | `HALT / MISSING_TASK_NODE` (no row) | **HALT immediately.** Print `RELEASE HALTED — MISSING TASK NODE` / "UC### has no Task node in the graph. The graph may be out of sync. Run /nacl:tl-diagnose to reconcile before retrying the release." Do NOT fall back to `.tl/status.json`. Do NOT proceed. |
   | `MERGE` (done) | Include in merge plan normally |
   | `USER_GATE` (verified-pending / blocked) | HALT: "PR #N has UC### with UNVERIFIED/blocked dev status. Merge without verification? [yes/no] Default: no". If user confirms → include with warning. If not → exclude; report RELEASE HALTED — UNVERIFIED |
   | `HALT / REGRESSION` (failed / regression) | DO NOT include; report "PR #N excluded — REGRESSION in UC###"; flag RELEASE INCOMPLETE — REGRESSION |

**1b. FIX PR — Decision / level check (verify the artifact the fix produced, NOT a Task node).**
Read the fix linkage from the PR trailers (commit bodies + PR body — written by `nacl-tl-fix`
Step 8 / `nacl-tl-ship`):
```
Fix-level:    L0 | L1 | L2 | L3-spec-gap        (one or more — bundled PRs carry several; strictest governs)
Fix-decision: DEC-NNN[, DEC-NNN ...] | none      (none for L0/L1, which author no Decision)
```
For each spec-changing level (`L2`/`L3-spec-gap`), query the named Decisions:
   ```cypher
   MATCH (d:Decision) WHERE d.id IN [<Fix-decision ids>] RETURN d.id, d.status
   ```
Feed `{prefix:"fix", fixLevels:[…], fixDecisions:[…], decisions:[…rows],
gapcheckNoDrift:<status.json phases.spec.kind=="gapcheck-no-drift">,
specUpdateCommitPresent:<a spec-update commit is in the PR>, sourceMatchedDecisions:[…]}`. Verdicts:

   | Classifier result | Merge action |
   |-------------------|-------------|
   | `MERGE` (proof `Decision DEC-NNN accepted`) | Spec-changing fix, every named Decision present & `status='accepted'`. Include normally. |
   | `HALT / UNRECORDED_SPEC_DRIFT` | A named Decision is missing or not accepted (or no trailer + a spec-update commit + no Decision). Print: `RELEASE HALTED — UNRECORDED SPEC DRIFT` / "PR #N (fix:) changes behavior but no accepted Decision node backs it. Expected Fix-decision DEC-NNN with status='accepted'. Run /nacl:tl-fix to record the Decision, or /nacl:tl-diagnose to reconcile." Do NOT proceed. |
   | `MERGE` (proof `code-only (L<n>)`) | Code-only fix (`Fix-level: L0\|L1`, `Fix-decision: none`). The `Fix-level` trailer is the "no spec drift" proof (`nacl-tl-fix` enforced 6.SF before the code commit). **Bounded status.json corroboration** — a calibrated exception to the 0.13.0 no-JSON-fallback rule, scoped STRICTLY to L0/L1 fix PRs: if `.tl/status.json` has `phases.spec.kind == "gapcheck-no-drift"` (read defensively — the slot may be a string OR an object) the proof notes it; its **absence is NOT a HALT** (the trailer is authoritative; `phases.spec` is a single per-run-overwritten slot, unreliable for bundled PRs). |
   | `HALT / FIX_PROOF_INCONSISTENT` | Inconsistent producer output: a spec-changing level with `Fix-decision: none`, or a code-only level that names a Decision. Surface and stop. |

> **A FIX PR is NEVER halted merely for lacking a Task node** — the bug-fix path records a
> `Decision`, not a `Task` (`nacl-tl-fix/SKILL.md` § "author the Decision + change-provenance").
> The Task-node HALT (1a) applies to feature PRs only. PRs with **no `Fix-level:` trailer**
> (older fixes predating trailer support) fall back to SHA-match
> (`MATCH (d:Decision) WHERE d.source IN [<PR commit SHAs>]`) inside the classifier.

**Upstream-evidence gate (block conditions #1 and #2).** This is the step those
two conditions are evaluated in; without it they are prose that never executes.
It runs before the merge plan is presented, for the same reason as the
graph-proof gate above — merging is the first irreversible action in the run.
For every task in the candidate list, read `.tl/tasks/<TASK_ID>/status.json`:

- **Condition #1 — `tl-sync` (W2).** For every UC with `actor != SYSTEM`,
  `phases.sync` must be `done` with `sync_verdict: "PASS"`. Missing phase,
  `sync_verdict: "FAIL"`, or no wire evidence at all →
  `RELEASE HALTED — UNVERIFIED (upstream-sync-unverified)`. A `SYSTEM`-actor UC
  has no wire to synchronize and is exempt by construction, not by waiver.
- **Condition #2 — `tl-qa` (W3).** Read `qa_aggregate_status`. Anything other
  than `VERIFIED` → `RELEASE HALTED — UNVERIFIED (upstream-qa-unverified)`,
  with two carve-outs. `qa_stages.prod_golden_path` is excluded from this gate
  entirely — it cannot run before the deploy, and gate #5 owns it at Step 3c /
  6.5 — so a `NOT_RUN` there never contributes to this refusal. And a fix-only
  release produces no aggregate at all: read its absence as `UNVERIFIED` only
  when the release contains a feature PR, otherwise prove verification through
  the fix pipeline's own artifacts per "Condition #2 is type-aware" above.

**Open blocking-Tiger check (premortem gate).** For the tasks in this release, run
BOTH queries — either one returning a row means an open blocking Tiger is still
attached to a release task:

    // mcp__neo4j__read-cypher — Params: $taskIds
    MATCH (pm:Premortem)-[:ASSESSES]->(t:Task) WHERE t.id IN $taskIds
    MATCH (pm)-[:FOUND]->(r:Risk {classification:'tiger', urgency:'blocking', status:'open'})
    RETURN r.id, r.scenario, t.id AS task

    // mcp__neo4j__read-cypher — Params: $taskIds
    MATCH (r:Risk {classification:'tiger', urgency:'blocking', status:'open'})-[:THREATENS|MITIGATED_BY]->(t:Task)
    WHERE t.id IN $taskIds
    RETURN r.id, r.scenario, t.id AS task

Any row from either query → HALT with status OPEN BLOCKING RISK — an open blocking Tiger means
its mitigation task was never completed (`MITIGATED_BY` task not done) and the
risk was not accepted. Resolution: complete the mitigation task, or the user
overrides (`Risk.status='accepted'` + `accepted_rationale`). Same severity as
a Verification gap.

Present the merge plan. Each PR shows a **Graph proof** line — the classifier's `proof`
string — which differs by PR type: `Task <status>` for features, `Decision <DEC> accepted`
for L2/L3 fixes, `code-only (L<n>)` for L0/L1 fixes:

```
===============================================
  RELEASE — MERGE PLAN
===============================================

PRs to merge into {main_branch}:

  #42  feat: UC-028 Funnel event tracking     (feature/UC028)
       CI: passed | Reviews: 1 approved | Conflicts: none
       Graph proof (feature): Task done (PASS)

  #45  feat: UC-029 Scene prompt display       (feature/UC029)
       CI: passed | Reviews: 1 approved | Conflicts: none
       Graph proof (feature): Task verified-pending (UNVERIFIED) — USER GATE REQUIRED

  #51  fix: roll session→error on memories pipeline failure (fix/memories-rollback)
       CI: passed | Reviews: 1 approved | Conflicts: none
       Graph proof (fix, L2): Decision DEC-045 accepted

  #52  fix: null-guard on header avatar          (fix/avatar-null)
       CI: passed | Reviews: 1 approved | Conflicts: none
       Graph proof (fix, L1): code-only (status.json: gapcheck-no-drift confirmed)

Merge method: squash (from config.yaml)
Target: {main_branch}

Proceed with merge? [yes/no]
(UNVERIFIED PRs require separate confirmation before merging)
(Fix PRs are verified via Decision/level proof, not Task status.)
===============================================
```

**Wait for user confirmation.** Skip if `--yes` (but UNVERIFIED UCs still require explicit per-UC confirmation when `--yes` is set — `--yes` skips the plan gate, not the UNVERIFIED safety gate).

For each PR, **sequentially** (order matters — later PRs may conflict after earlier merges):

```bash
gh pr merge {pr_number} --{merge_method} --delete-branch
```

Where `{merge_method}` is one of: `--squash`, `--merge`, `--rebase` (from `git.merge_method`, default: `squash`).

After each merge:
- Update `release-status.json`: mark PR as `"merged"`
- Check next PR's merge status:
  ```bash
  gh pr view {next_pr_number} --json mergeable
  ```
  If `mergeable == "CONFLICTING"` → **STOP**:
  ```
  CONFLICT: PR #45 has merge conflicts after merging #42.
  Resolve conflicts on feature/UC029, push, wait for CI, then re-run /nacl:tl-release.

  Already merged: #42
  Remaining: #45
  ```

After all PRs merged, update local main:
```bash
git checkout {main_branch}
git pull origin {main_branch}
```

---

### Step 3: VERIFY POST-MERGE CI (and production, in `merge` topology)

**Deploy topology decides what this step can prove.** Read
`deploy.production.deploys_from` (fallback `"merge"`):

- **`merge`** — production deploys when main moves. The deployment exists by the
  time this step runs, so 3a (CI), 3b (health) and 3c (golden path) all run
  here.
- **`tag`** — production deploys only from a pushed `v*` tag, which Step 6 has
  not created yet. Nothing is deployed at this point: a health probe here
  either hits the *previous* release (green, and meaningless) or nothing at
  all. Run **3a only**, then continue to Step 4. The health probe and the
  `PROD_GOLDEN_PATH` gate move to **Step 6.5**, after the tag is pushed.

The field is explicit on purpose. Do NOT infer the topology from the free-text
`deploy.production.trigger` string: it describes intent, drifts from reality,
and a wrong guess here is exactly the gate this step exists to enforce. When
the field is absent, `merge` is assumed (the historical behaviour); if that
contradicts what the project's workflows actually do, fix `config.yaml` rather
than working around it.

**3a. Wait for CI:**

The CI wait is delegated to the single-authority helper — it selects the run, watches
it under the timeout, and classifies the outcome (constants `--timeout` / `--no-run-grace`
documented in-script; pinned by `scripts/wait-for-ci.test.sh`):
```bash
bash ${CLAUDE_PLUGIN_ROOT}/nacl-core/scripts/wait-for-ci.sh watch --branch {main_branch} --since "$merge_iso" \
  --timeout "${ci_timeout:-600}"
# exit 0 + CI_OK | NO_CI (no .github/workflows → warn) | NO_RUN (none within grace → warn & continue)
# exit 1 + CI_FAILED → do NOT proceed to tagging; surface the failure block below
```

**In `merge` topology, add `--require-run`** whenever `deploy.production.url` is
configured — that is, whenever 3b and 3c are going to run:
```bash
bash ${CLAUDE_PLUGIN_ROOT}/nacl-core/scripts/wait-for-ci.sh watch --branch {main_branch} --since "$merge_iso" \
  --timeout "${ci_timeout:-600}" --require-run
# NO_CI / NO_RUN now exit 1 as NO_CI_REQUIRED / NO_RUN_REQUIRED
```
Here the CI run **is** the deployment trigger, so "no run appeared" means nothing
was deployed — the same catastrophe `--require-run` was added to Step 6.5 to
prevent, one topology over. Without it, 3b probes the *previous* release and 3c
records `git rev-parse {main_branch}` as `production.deployed_sha` for a build
that was never shipped: a golden path walked against the old deployment, filed
as evidence for the new one. Halt with `RELEASE HALTED — UNVERIFIED
(missing-prod-golden-path)` — the existing token, not a new one: nothing was
deployed, so no golden path over the new build is possible, which is exactly
what that token already means. Resolution options are the same as for the
health failure below.

In `tag` topology 3a proves only that main's tests are green — the deploy comes
later, from the tag — so warn-and-continue stays correct there and
`--require-run` moves to Step 6.5. A `merge`-topology project with no production
URL is already governed by the `no-production-url-without-exception` refusal in
3b; when a signed exception covers it, 3b/3c do not run and `--require-run` is
not required either.

If CI **FAILS**:
```bash
gh run view {run_id} --log-failed | tail -50
```
**STOP** with error:
```
CI FAILED after merge to {main_branch}.
Run: {run_url}

PRs already merged: #42, #45
These commits are on {main_branch}. Fix the issue on a follow-up
PR (or via /nacl:tl-hotfix for critical production bugs), wait for
CI green, then re-run /nacl:tl-release. The release skill will pick
up where it left off via .tl/release-status.json.
```
Do NOT proceed to tagging.

**3b. Health check (`deploys_from: merge` only; if `deploy.production.url`
configured):**

In `tag` topology skip 3b entirely and record
`"health": {"status": "deferred_to_tag", "step": "6.5"}` in
`release-status.json` — a skipped probe here is not a passed probe, and Step 9
must not report production as verified until 6.5 runs.

The health probe is delegated (propagation wait, retry count, and interval are documented
in-script; pinned by `scripts/health-check.test.sh`):
```bash
bash ${CLAUDE_PLUGIN_ROOT}/nacl-core/scripts/health-check.sh --url "{production_url}{health_endpoint}"
# exit 0 HEALTH_OK | exit 1 HEALTH_FAILED → surface the HALT block below
```
Remember: a green probe is HEALTH_ONLY evidence, never product-readiness (Step 5 gate).

If health check fails — **HALT** (strict; no inline operator
override; W4-blocking-release):
```
RELEASE HALTED — UNVERIFIED (production health failed)
Production health endpoint did not return 200 OK after 3 retries.
Tag has NOT been pushed.

Resolution options:
  [1] Wait for deploy propagation and re-run /nacl:tl-release.
  [2] Investigate production with /nacl:tl-deploy --production.
  [3] File a signed exception under .tl/exceptions/ with
      affected_gates: [missing-prod-golden-path] (see
      .tl/exceptions/_template.yaml).
  [4] Invoke emergency mode (NACL_EMERGENCY=1 +
      NACL_EMERGENCY_REASON + NACL_EMERGENCY_OWNER); the run will
      advance with a (emergency-bypass) suffix and will NOT be
      VERIFIED — see ${CLAUDE_PLUGIN_ROOT}/nacl-tl-core/references/emergency-mode.md.
```

The inline operator-prompt override was removed in W4-blocking-
release. `HEALTH_ONLY` evidence (a green `/health` probe with no
PROD_GOLDEN_PATH execution) is no longer product-readiness
evidence. Mere health success does NOT permit release tagging; the
release skill enforces condition #5 of the Strict-Only gate
(`missing-prod-golden-path`) independently of this probe.

If no `deploy.production.url` is configured AND the project
declares `project_kind: prototype` AND a signed exception covers
`affected_gates: [missing-prod-golden-path]`, this step records
`"health": {"status": "skipped_by_exception", "exception_id": "..."}`
and proceeds. Otherwise (no production URL, no exception) the
release refuses with `Status: BLOCKED` and workflow detail
`no-production-url-without-exception`.

**3c. Production golden path (`deploys_from: merge` only) — gate #5:**

In `tag` topology skip 3c and record
`"production": {"status": "deferred_to_tag", "step": "6.5"}`; Step 6.5 owns it.

This is where condition #5 is *satisfied*, not merely checked. Run the walk,
then read the record you just wrote — see § "Production golden-path walk
(shared by Step 3c and Step 6.5)" below for the procedure, the halt block, and
the state-file write. `production.deployed_sha` is
`git rev-parse {main_branch}` — the commit CI just deployed.

---

### Production golden-path walk (shared by Step 3c and Step 6.5)

Both topologies run the same procedure; only the moment and the deployed ref
differ. Nothing downstream (Step 6 tagging in `merge` topology, Step 7
IntakeItem stamping, Step 8 GitHub release, Step 9 `VERIFIED`) may run until it
passes.

1. **Determine the UC set.** For every UC in this release, read the W3
   mandatory-stage matrix (`nacl-tl-qa` § "Mandatory-stage matrix per UC type",
   plus any project override in `config.yaml`). Keep the UCs where
   `PROD_GOLDEN_PATH` is mandatory. If the set is empty, record
   `"golden_path": {"status": "not_required", "ucs": {}}` and continue — gate #5
   does not fire on a release that requires no golden path.

2. **Walk each UC's primary happy path against production**, per the W3
   `PROD_GOLDEN_PATH` definition: the deployed UC, end to end, from a real
   browser against the production stack — real auth, real database write, real
   provider call with the production key, real artifact returned. Localhost is
   not production; a `/health` probe is not a walk. Save the browser evidence
   under `.tl/reports/<release>/uc-###-golden-path/`.

   This walk is executed by the release run because it is the only actor that
   exists after the deployment and before the release is declared. `nacl-tl-qa`
   is the *definition* of the stage, not a delegate for it: the skill exposes
   exactly one operator flag (`--skip-e2e`) and has no stage-scoped invocation,
   so there is no way to ask it for this stage alone. Do not invent a flag for
   it — execute the walk here.

3. **Record the outcome** in `.tl/release-status.json` under `production`, with
   `deployed_sha` set to the commit that is deployed (`git rev-parse
   {main_branch}` at Step 3c; the tagged commit at Step 6.5), `verified_at` set
   to the UTC wall clock, and one entry per UC under `golden_path.ucs`. On a
   passing walk set `production.status` to `"done"` — the section vocabulary the
   resumption scan reads — and `golden_path.status` to `"verified"` (or
   `"not_required"` per item 1). On a failing walk see the halt in item 4.

4. **Evaluate gate #5** against the record just written — never against the
   `tl-qa` aggregate (see § "Why the QA aggregate cannot satisfy this gate").
   Any mandatory UC missing, `NOT_RUN`, or `FAILED` → HALT:

   ```
   RELEASE HALTED — UNVERIFIED (missing-prod-golden-path)
   Golden path not verified against the deployed build {deployed_sha}:
     UC-029 — NOT_RUN (no evidence recorded)

   A green /health probe is HEALTH_ONLY evidence and does not substitute.

   Resolution options:
     [1] Run the golden path against production and re-run /nacl:tl-release
         (it resumes at this step from .tl/release-status.json).
     [2] File a signed exception under .tl/exceptions/ with
         affected_gates: [missing-prod-golden-path].
     [3] Invoke emergency mode (NACL_EMERGENCY=1 + NACL_EMERGENCY_REASON +
         NACL_EMERGENCY_OWNER); the run will NOT be VERIFIED.
   ```

   At Step 3c no tag exists yet, so the halt is clean: fix and re-run. At Step
   6.5 the tag is already published — the disposition there is fixed and
   forward-only (see Step 6.5).

---

### Step 4: DETERMINE VERSION BUMP

Read `.tl/changelog.md` since last git tag and classify changes:
- **major:** Breaking changes, API incompatibilities, major rewrites
- **minor:** New features, new endpoints, new UCs (default for features)
- **patch:** Bug fixes, performance improvements, doc updates

```bash
# Get current version
git describe --tags --abbrev=0 2>/dev/null || echo "v0.0.0"

# Get changes since last tag
git log $(git describe --tags --abbrev=0)..HEAD --oneline
```

Apply SemVer: `MAJOR.MINOR.PATCH`

If `--major`, `--minor`, or `--patch` flag provided → use forced bump.

### Step 5: AGGREGATE CHANGELOG

Read `.tl/changelog.md` entries since last tag. Group by type:

```markdown
## v1.3.0 — 2026-03-27

### Features
- UC-028: Funnel event tracking (POST /api/analytics/event)
- UC-029: Funnel dashboard for admin panel

### Bug Fixes
- Fix: robust sessionId resolution on loading page
- Fix: sync Dexie store before navigation

### Infrastructure
- TECH-020: @nivo charting library integration
```

**Changelog freshness cross-check (mandatory):**

```bash
# Date of the latest changelog entry (first ## line after last tag)
CHANGELOG_DATE=$(grep -m1 '^## ' .tl/changelog.md | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}')

# Date of the most recent PR merged into {main_branch} since the last tag
LAST_MERGE_DATE=$(gh pr list --state merged --base {main_branch} --limit 20 \
  --json mergedAt --jq '[.[].mergedAt] | sort | last | .[0:10]')
```

Compare the two dates:
- If `CHANGELOG_DATE` is **more than 1 day older** than `LAST_MERGE_DATE`:
  ```
  WARNING — CHANGELOG MAY BE STALE
  Latest changelog entry: {CHANGELOG_DATE}
  Most recent PR merged:   {LAST_MERGE_DATE}
  Delta: {N} days. Review .tl/changelog.md and add missing entries before tagging.
  ```
  Do NOT block the release, but print this warning prominently above the version bump line.
- If `CHANGELOG_DATE` is within 1 day of `LAST_MERGE_DATE` (or ahead) → no warning.

### Step 6: CREATE GIT TAG

Create the tag locally first, assert against it, and push only after both
assertions below pass. The push is the point of no return: a published tag is
never deleted or moved (see the topology section), so every check that could
refuse the release must run on the near side of it. A local tag, by contrast,
is free to delete — `git tag -d v1.3.0` — and re-create.

```bash
git tag -a v1.3.0 -m "Release v1.3.0 — Analytics Funnel Dashboard"
tag_sha=$(git rev-parse v1.3.0^{commit})
```

**Pre-push assertion 1 — the verified build is the build being tagged**
(`deploys_from: merge` only; in `tag` topology nothing is deployed yet and
Step 6.5 owns this):

```
production.deployed_sha == tag_sha  → proceed to assertion 2
production.deployed_sha != tag_sha  → HALT: RELEASE HALTED — UNVERIFIED
                                      (missing-prod-golden-path)
```

A mismatch means main moved between the golden-path walk and the tag: the
verified build is not the build being released. Delete the local tag and re-run
Step 3c against the new head rather than tagging evidence that belongs to
another commit. Asserting this *after* the push would leave a published,
undeletable tag on an unverified build — the halt would be honest and the damage
already done.

**Pre-push assertion 2 — the graph is not stale.** Run the same live
node-count / label-histogram / rel-type-histogram capture that Step 7's
pre-flight runs, and diff it against `graph.baseline`. Any delta is
`RELEASE HALTED — UNVERIFIED (graph-stale)` here, before the push — except in
`graph.mode: remote`, where the delta downgrades to a recorded WARNING per
condition #3's mode-aware rule (concurrent writers make an exact diff
meaningless; L8 content checks carry the staleness protection). Step 7 still
runs its own check — it must, because it is the step that writes to the graph —
but a release that is going to refuse for staleness should refuse while the tag
is still local. Without this, condition #3 could only ever fire after the
release was already published.

```bash
tag_iso=$(date -u +%Y-%m-%dT%H:%M:%SZ)   # captured before the push
git push origin v1.3.0
```

Write both into `.tl/release-status.json` **immediately after the push**:

```json
"tag": { "status": "done", "value": "v1.3.0", "pushed_at": "<tag_iso>", "sha": "<tag_sha>" }
```

`pushed_at` must survive the shell. Step 6.5 filters CI runs by it, and a
resumed run — a session that starts after the one that pushed the tag died —
has no `tag_iso` variable to read. A `--since` that falls back to empty selects
the newest run on the ref regardless of age, which is how a resumed release
"verifies" a deploy from the previous version.

In `deploys_from: merge` topology, stamp the version onto the verification
Step 3c already recorded — `production.version = "v1.3.0"` — now that pre-push
assertion 1 has proved the two refer to the same commit.

---

### Step 6.5: VERIFY PRODUCTION DEPLOYMENT (`deploys_from: tag` only)

Skip this step entirely in `merge` topology — Step 3b already proved it.

In `tag` topology the pushed tag is what triggers the production deploy, so
this is the first moment production verification is even possible. The order is
**deploy → verify → mark**: nothing downstream (Step 7 IntakeItem stamping,
Step 8 GitHub release, Step 9 `VERIFIED`) may run until this step passes.

1. **Wait for the tag-triggered deploy.** Watch the run the tag started, reading
   `tag.pushed_at` from `.tl/release-status.json` (Step 6 wrote it there so a
   resumed run still has it):
   ```bash
   tag_iso=$(jq -r '.tag.pushed_at' .tl/release-status.json)
   bash ${CLAUDE_PLUGIN_ROOT}/nacl-core/scripts/wait-for-ci.sh watch --branch "v{version}" --since "$tag_iso" \
     --timeout "${ci_timeout:-600}" --require-run
   ```
   A tag-triggered run carries the tag name as its `head_branch`, so the
   helper's `--branch` selects it; the helper has no tag-specific flag. Its
   `CI_FAILED` line ends with "tag must NOT be pushed" — that parenthetical is
   written for Step 3a and does not apply here: the tag already exists, and the
   disposition below governs instead.

   `--require-run` is mandatory here. Without it the helper exits 0 on `NO_CI`
   (no `.github/workflows`) and on `NO_RUN` (nothing started within the grace
   window) — warn-and-continue semantics that are right for Step 3a and
   catastrophic here, where "no run" means **the deploy never happened** and
   continuing declares an undeployed release VERIFIED. With the flag those
   outcomes exit 1 as `NO_CI_REQUIRED` / `NO_RUN_REQUIRED`.

   Any non-zero exit — `CI_FAILED`, `NO_CI_REQUIRED`, `NO_RUN_REQUIRED` — means
   the deploy never landed: HALT with
   `RELEASE HALTED — UNVERIFIED (production deploy failed)` and follow the
   failed-verification disposition below.

2. **Health probe**, identical to Step 3b:
   ```bash
   bash ${CLAUDE_PLUGIN_ROOT}/nacl-core/scripts/health-check.sh --url "{production_url}{health_endpoint}"
   ```
   Still `HEALTH_ONLY` evidence — never product-readiness on its own.

3. **`PROD_GOLDEN_PATH` gate (condition #5)** is satisfied **here** in this
   topology: the golden path cannot run against the new release before the tag
   exists, so demanding the evidence earlier makes the gate unsatisfiable — the
   defect this step fixes.

   Run § "Production golden-path walk (shared by Step 3c and Step 6.5)" with
   `deployed_sha` = `tag.sha` and `version` = `v{version}`, then evaluate the
   gate against the `production` record it writes.

   The disposition on failure is **not** the clean halt Step 3c gets: the tag is
   already published. Follow the fixed forward-only disposition below.

**Failed verification after the tag is pushed — the disposition is fixed:**

- **Never delete or move a published tag.** It is immutable by contract; other
  systems, images, and changelogs already reference it.
- Mark the release `FAILED` in `release-status.json` (`"production": {"status":
  "failed", "version": "v1.3.0", "reason": "<gate>"}`) and report
  `Status: FAILED` with the failing gate. Do NOT stamp IntakeItems, do NOT
  create the GitHub release, do NOT report `VERIFIED`.
- Recovery is forward-only: roll production back through the deploy pipeline's
  own mechanism (the previous release's immutable artifact), fix the defect,
  and ship a **new version**.
- A re-run therefore does **not** resume into Step 6.5. `production.status ==
  "failed"` resumes at **Step 4**, and Step 4 must produce a version strictly
  greater than the failed `production.version`; Step 6 then cuts a new tag. This
  is the one resume transition that moves *backwards* in the step order, and it
  is why "resume from the first incomplete step" alone is not the whole rule:
  `version` and `tag` are both `"done"` for the failed attempt, so a naive scan
  would land on Step 6.5 and re-verify the same dead tag forever.
- **On taking that transition, retire the failed record before doing anything
  else.** Move the `production` block into `failed_attempts[]` — keeping its
  `version`, `reason`, and `deployed_sha` for the report — and reset
  `production` and `tag` to `"pending"`. Leave `health` exactly as it is:
  Step 6.5 only runs in `tag` topology, where `health` is legitimately
  `deferred_to_tag`, and the resumption scan maps a non-`"done"` `health` to
  Step 3b — a **merge-topology** step. Resetting it to `"pending"` would
  therefore send a `tag`-topology re-run into a step it must never execute.
  Step 6.5 re-verifies health for the new tag anyway. Otherwise the new attempt
  carries the dead attempt's `production.status: "failed"` all the way to its
  own Step 6.5, and a run interrupted anywhere before that point resumes into
  this same override a second time: another version, then another, never
  reaching the verification it keeps deferring. The override fires once per
  failed tag, not once per resume.

---

### Step 7: MARK DELIVERED INTAKEITEMS WITH RELEASE VERSION

After the git tag is pushed, stamp `IntakeItem` nodes with the release version.
This step is **strictly gated on aggregated PASS status (P4 + 0.14.0
contract)**:

- Only stamp IntakeItems whose underlying UCs had PASS status (task.status = 'done').
- IntakeItems associated with UNVERIFIED, BLOCKED, or REGRESSION UCs are
  **excluded from the release artifact**. They are NOT stamped with a
  release version, NOT stamped with a "release note instead", and do NOT
  receive any `delivered_in_release` write. The previous "stamp with a note
  instead" path (0.13.0 and earlier) has been removed.
- Excluded IntakeItems are surfaced explicitly in the release report (see
  Step 9 / final report) so the operator can decide whether to retry
  verification before re-running release for those items.
- If ANY UC in the release had REGRESSION → halted at Step 2 (never reaches
  Step 7).

Run the following query for PASS items only, substituting the new version string:

```cypher
MATCH (i:IntakeItem)
WHERE i.status = 'delivered'
  AND i.delivered_in_release IS NULL
  AND NOT EXISTS {
    MATCH (i)<-[:PART_OF]-(t:Task)
    WHERE t.status IN ['verified-pending', 'blocked', 'failed']
  }
SET i.delivered_in_release = $version
RETURN count(i) AS updated;
```

Then collect the excluded set (read-only, for the report):

```cypher
MATCH (i:IntakeItem)<-[:PART_OF]-(t:Task)
WHERE i.status = 'delivered'
  AND i.delivered_in_release IS NULL
  AND t.status IN ['verified-pending', 'blocked', 'failed']
RETURN i.id AS intake_id,
       collect(DISTINCT {uc: t.id, status: t.status,
                         skip_reason: t.verification_skip_reason}) AS blocked_ucs;
```

Surface the excluded list in the final report under a dedicated
"Excluded from release (UNVERIFIED upstream)" section. Do NOT write any
`delivered_in_release` or `delivery_note` field for these items in this
release.

Parameter:
- `$version` — the new release version string, e.g. `"v1.3.0"`

**Failure handling (W4-blocking-release — strict):** If Neo4j is
unavailable or the query errors, this step **refuses VERIFIED**:
```
RELEASE HALTED — UNVERIFIED (graph-stale)
Could not stamp IntakeItems with release version in Neo4j.
Graph state may be stale — reconcile via /nacl:tl-diagnose +
nacl-publish before retrying.

Resolution options:
  [1] Bring Neo4j up, run /nacl:tl-diagnose, then re-run /nacl:tl-release.
  [2] File a signed exception under .tl/exceptions/ with
      affected_gates: [graph-stale] (see .tl/exceptions/_template.yaml).
  [3] Invoke emergency mode (loud, recorded, not VERIFIED).
```

`STALE_GRAPH is a release-blocker, not a follow-up.` (W4 binding
rule.) The previous "log a warning and continue" path was removed
in W4-blocking-release after the Project-Alpha stale-graph episode (live
graph 1,083 nodes vs handover-artifact 970 nodes; release proceeded
under operator override; FR-007 in changelog but not visibly in
graph).

**Pre-flight graph-staleness check (NEW in W4):** Before running
the stamping query, capture the **live** node count, label
histogram, and rel-type histogram via direct Cypher (NOT from any
cached `.cypher` export, NOT from any `_summary.json` written
earlier in the run — those baselines are stale by construction).
Compare against the `graph.baseline` field this run wrote to
`release-status.json` at Step 0 (also live). Any delta on:

- total node count
- any label-count entry
- any rel-type-count entry

is a STALE_GRAPH refusal. Workflow detail: `graph-stale`. The
baseline-from-stale-export episode (Project-Alpha) is the canonical
prevention case. In `graph.mode: remote` the delta downgrades to a
recorded WARNING (`graph.baseline_delta` in `release-status.json`)
instead of a refusal — see condition #3's mode-aware rule.

On success, update `release-status.json`:
```json
"graph": {
  "status": "done",
  "version": "v1.3.0",
  "updated": 3,
  "baseline": {
    "nodes": 1083,
    "labels": { "DomainAttribute": 179, "WorkflowStep": 132, "...": 0 },
    "rels": { "HAS_ATTRIBUTE": 263, "...": 0 }
  }
}
```

The `baseline` block is the Step 0 capture, carried through the run
unchanged — Step 7 records the post-stamp `status` / `version` /
`updated` fields beside it as an audit record, and must not
overwrite it. A run that reaches Step 7 with no `graph.baseline`
cannot prove the graph stayed fresh and refuses with
`Status: BLOCKED (graph-baseline-missing)`; the remedy is to re-run
from Step 0, which captures it. The next release captures its own
baseline at its own Step 0 and never reads this one.

**`graph.status` is a closed vocabulary.** The only values this skill
may read or write are `pending`, `done`, and `blocked`. Before
trusting a resumed `release-status.json`, validate the field:

- a value outside that set — `skipped`, `warn`, `deferred`, anything
  invented by an operator pass — is **not** a completed gate. Refuse
  with `Status: BLOCKED (graph-status-invalid)` and state the value
  found.
- `blocked` is only sanctioned when `.tl/exceptions/` holds a valid,
  unexpired exception whose `affected_gates` includes `graph-stale`
  and/or `stale-downstream`, matching what is actually being bypassed.
  Without it, refuse with
  `Status: BLOCKED (graph-skipped-without-exception)`.
- `done` without a `baseline` block is the corrupt state above.

This is a real bypass, not a hypothetical: a shipped release was
observed carrying
`"graph": {"status": "skipped", "note": "graph stamping not run in
this operator pass — orchestrator to follow up"}` with `exceptions: []`
and no baseline. A free-text note in a state file is not an exception,
and the strict-only rule above (no `--skip-*` flag, no inline override)
is worth nothing if an unrecognised status value walks straight
through. Validate the enum, or the gate is advisory.

→ **Output:** count of IntakeItem nodes stamped with the release version

---

### Step 8: CREATE GITHUB RELEASE (optional)

Create a GitHub release using `gh` CLI:

```bash
gh release create v1.3.0 \
  --title "v1.3.0 — Analytics Funnel Dashboard" \
  --notes "$(cat <<'EOF'
## Features
- UC-028: Funnel event tracking
- UC-029: Admin funnel dashboard

## Bug Fixes
- Session ID resolution
- Dexie store sync

Full changelog: .tl/changelog.md
EOF
)"
```

If `deploy.production.url` is set in config.yaml, include it in the release notes body.

### Step 9: GITHUB PROJECTS NOTIFICATION

If GitHub Projects configured:

1. Post release notes to the GitHub Projects board (or a dedicated channel task):
   ```
   Release v1.3.0 — Analytics Funnel Dashboard

   Features:
   - Funnel event tracking (UC-028)
   - Admin dashboard (UC-029)

   Bug Fixes:
   - Session ID resolution
   - Dexie store sync

   Merged PRs: #42, #45
   Deployed: https://example.com
   Tag: v1.3.0
   ```

2. `tracker.set_status(<issue>, config.github.status.done)` for all feature issues still in ToRelease

3. Close parent UserRequest issues (if all subtasks are Done)

---

## Resumption Logic

On start, if `.tl/release-status.json` exists:

1. Read status file
2. **Check the two overrides first** — they are not "first incomplete step"
   rules and a plain top-down scan gets both wrong:
   ```
   every section "done"        → not a resume at all: archive the file per
                                 Step 0 item 3 and run fresh
   production.status "failed"  → retire the failed attempt (move `production`
                                 to failed_attempts[]; reset production and tag
                                 to "pending"; leave health alone), then resume
                                 from Step 4
                                 with a NEW version (version/tag are "done" for
                                 the dead attempt; never re-verify or re-push a
                                 failed tag — and never leave the record set to
                                 "failed", or the next resume takes this same
                                 branch again)
   ```
3. Otherwise find the first incomplete step:
   ```
   merge.status != "done"       → resume from Step 2 (skip already-merged PRs)
   ci.status != "done"          → resume from Step 3
   health.status != "done"      → resume from Step 3b   (merge topology)
   production.status != "done"  → resume from Step 3c   (merge topology)
                                → resume from Step 6.5  (tag topology, after
                                  tag.status == "done"; before that the tag it
                                  verifies does not exist yet)
   version.status != "done"     → resume from Step 4
   tag.status != "done"         → resume from Step 6
   graph.status != "done"       → resume from Step 7
   release.status != "done"     → resume from Step 8
   tracker.status != "done"     → resume from Step 9
   all done                     → show report
   ```

   `"deferred_to_tag"` is a sentinel with **two different lifetimes**, and
   collapsing them reintroduces the unreachable-Step-6.5 bug through the back
   door:

   - `health = "deferred_to_tag"` is complete **permanently** in `tag` topology.
     Step 3b must never run there; treating it as incomplete sends a resume back
     to a probe that would measure the previous release.
   - `production = "deferred_to_tag"` is complete **only while
     `tag.status != "done"`**. Once the tag is pushed, the deploy it defers to
     exists, and the sentinel means "Step 6.5 still owes this run a
     verification" — so it is **incomplete** and the resume lands on Step 6.5.
     Reading it as complete after the tag lets a run interrupted between Step 6
     and Step 6.5 scan straight past production to `graph` and resume at Step 7,
     stamping and releasing a deployment nobody verified.

4. Report resume point:
   ```
   Resuming release.
   Merge: done (2 PRs merged)
   CI: done (passed)
   Resuming from: Version bump
   ```

---

## Edge Cases

| Scenario | Behavior |
|----------|----------|
| `git.strategy == "direct"` on `project_kind: prototype` with signed exception covering `skipped-pr`/`skipped-ci` | Skip the merge action of Step 2 (no PRs to merge). UC status gate STILL runs over commits-since-last-tag. |
| `git.strategy == "direct"` on `project_kind: standard` | `RELEASE HALTED — UNVERIFIED (direct-strategy-on-standard-project)` — refuse VERIFIED. |
| `git.strategy == "direct"` on `project_kind: prototype` WITHOUT signed exception | `RELEASE HALTED — UNVERIFIED (skipped-pr-without-prototype-exception)` — refuse VERIFIED. |
| No PRs found in ToRelease or GitHub | Tag-only mode: skip Steps 2–3a. In `merge` topology Steps 3b and 3c STILL run (production is already deployed and must still be verified); in `tag` topology verification happens at Step 6.5. Then proceed to version/tag, subject to all Strict-Only gates. |
| `release-status.json` exists with every section `done` | Not a resume: archive to `.tl/releases/<version>-status.json` and run fresh (Step 0 item 3). |
| Step 6.5 finds no CI run for the tag (`NO_RUN_REQUIRED` / `NO_CI_REQUIRED`) | `RELEASE HALTED — UNVERIFIED (production deploy failed)`. "No run" means the deploy never started; `--require-run` is what turns the helper's warn-and-continue into a failure. |
| `production.status == "failed"` on re-run | Resume at Step 4 with a NEW version. Never re-verify or re-push the failed tag. |
| `production.deployed_sha` ≠ the commit being tagged (Step 6, `merge` topology) | `RELEASE HALTED — UNVERIFIED (missing-prod-golden-path)` — main moved after the golden path ran; the verified build is not the released build. Re-run Step 3c. |
| One PR has merge conflicts | Stop at that PR, report which merged / which remain |
| CI fails after merge | Stop before tagging, report. User fixes via follow-up PR or `/nacl:tl-hotfix`. |
| No CI configured | `RELEASE HALTED — UNVERIFIED (skipped-ci-without-prototype-exception)` unless covered by signed exception. |
| No production URL configured | `RELEASE HALTED — UNVERIFIED (no-production-url-without-exception)` unless covered by signed exception with `affected_gates: [missing-prod-golden-path]`. The Step 3b "skip and warn" path was removed in W4-blocking-release (project-beta health-only episode prevention). |
| `deploys_from: tag` and the tag-triggered deploy fails at Step 6.5 | `RELEASE HALTED — UNVERIFIED (production deploy failed)` — the tag stays published; mark the release FAILED and ship a new version. Never re-push or delete the tag. |
| `deploys_from: tag` and Step 3b/3c was reached anyway | Configuration or skill error: a health probe or golden path before the tag exists measures the previous release. Record `deferred_to_tag`, skip to Step 4, verify at Step 6.5. |
| No changes since last tag | Report "nothing to release" |
| Single PR release | Same flow, one PR in list |
| `--dry-run` flag | Show merge plan + version bump, no action |
| Session interrupted mid-merge | Resume from release-status.json, skip already-merged PRs |
| Neo4j unavailable (Step 7) | `RELEASE HALTED — UNVERIFIED (graph-stale)` — refuse VERIFIED. (Was: log warning, continue. Removed in W4-blocking-release per Project-Alpha stale-graph episode.) |
| Live graph differs from baseline (Step 7 pre-flight) | `RELEASE HALTED — UNVERIFIED (graph-stale)` — refuse VERIFIED. |
| `/nacl:sa-validate full` returns CRITICAL findings | `RELEASE HALTED — UNVERIFIED (sa-validate-critical)` — refuse VERIFIED. |
| Upstream `tl-sync` verdict is UNVERIFIED | `RELEASE HALTED — UNVERIFIED (upstream-sync-unverified)` — refuse VERIFIED. (W2.) |
| Upstream `tl-qa` aggregate is UNVERIFIED | `RELEASE HALTED — UNVERIFIED (upstream-qa-unverified)` — refuse VERIFIED. (W3.) |
| PROD_GOLDEN_PATH not verified against the deployed build on a UC where the W3 matrix marks it mandatory | `RELEASE HALTED — UNVERIFIED (missing-prod-golden-path)` — refuse VERIFIED. HEALTH_ONLY is NOT a substitute, and the pre-merge `tl-qa` aggregate is not the source of truth: `production.golden_path` of this run is. |
| `tl-qa` aggregate shows `PROD_GOLDEN_PATH: NOT_RUN` | Normal — the stage cannot run before the deploy. It does not fire gate #2 or gate #5. The release run produces the evidence at Step 3c / 6.5. |
| Feature PR: Task node missing in graph (Step 2 / 1a) | RELEASE HALTED — MISSING TASK NODE. Run /nacl:tl-diagnose. Do NOT fall back to status.json. |
| Fix PR: spec-changing fix with no accepted Decision (Step 2 / 1b) | RELEASE HALTED — UNRECORDED SPEC DRIFT. Run /nacl:tl-fix to record the Decision, or /nacl:tl-diagnose. (A fix PR is never halted for lacking a Task node.) |
| PR merged but UC was UNVERIFIED | Halt BEFORE merge. Ask user: "UC### is UNVERIFIED — merge to main without test coverage? [yes/no] Default: no". Never auto-merge UNVERIFIED. If user answers yes, merge proceeds with override note. |
| Any UC has REGRESSION status | RELEASE INCOMPLETE — REGRESSION. Do NOT merge, do NOT tag. |
| Open blocking Tiger on a release task (Step 2 premortem gate) | RELEASE HALTED — OPEN BLOCKING RISK. Complete the mitigation task, or user overrides with rationale. |
| `NACL_EMERGENCY=1` + companion env vars set | Emergency mode: every Strict-Only gate refusal prints a banner, the run advances, the terminal Status: carries `(emergency-bypass)` suffix (NEVER VERIFIED), event recorded in `.tl/emergencies/`. See `${CLAUDE_PLUGIN_ROOT}/nacl-tl-core/references/emergency-mode.md`. |
| All Strict-Only gates pass AND all UCs PASS | Proceed normally; RELEASE COMPLETE headline |

---

## Output

```
===============================================
  RELEASE COMPLETE
===============================================

Merge:
  PR   Title                              Method   UC status    Evidence level
  ---  ---------------------------------  -------  -----------  ---------------
  #42  feat: UC-028 Funnel event tracking squash   PASS         test-GREEN (regression test path: .tl/tasks/UC028/regression-test.md)
  #45  feat: UC-029 Scene prompt display  squash   PASS         test-GREEN (regression test path: .tl/tasks/UC029/regression-test.md)
  #46  feat: TECH-013 Docker Compose stack squash  PASS         verify-GREEN (verification record: .tl/tasks/TECH013/verification.md)

Deploy:
  CI: passed (4m 22s)
  Health: 200 OK (https://example.com/api/health)   [HEALTH_ONLY]
  Golden path (verified at Step 3c against 9f2c1ab):
    UC-028 VERIFIED — .tl/reports/v1.3.0/uc-028-golden-path/
    UC-029 VERIFIED — .tl/reports/v1.3.0/uc-029-golden-path/

Version: v1.3.0 (minor bump)
Tag: v1.3.0 (pushed)

Graph:
  IntakeItems stamped with v1.3.0: 3 nodes updated

Release: https://github.com/org/repo/releases/tag/v1.3.0

Changelog:
  2 features, 0 bug fixes

GitHub Projects:
  Release notes posted
  Issues closed: UC-028, UC-029

Risk reminders:
  RISK-014 (hotfix, opened 2026-08-02) — UC-028: payment webhook retry storm under provider outage
  RISK-021 (hotfix, opened 2026-08-10) — UC-029: scene prompt cache poisoning on concurrent edits

===============================================
```

**Risk reminders** — same read pattern as the Step 2 premortem gate, filtered
to `urgency:'hotfix'` instead of `urgency:'blocking'` (still `status:'open'`),
for the tasks in this release:

    // mcp__neo4j__read-cypher — Params: $taskIds
    MATCH (pm:Premortem)-[:ASSESSES]->(t:Task) WHERE t.id IN $taskIds
    MATCH (pm)-[:FOUND]->(r:Risk {urgency:'hotfix', status:'open'})
    RETURN r.id, r.scenario, pm.date AS date, t.id AS task

List each row as `<r.id> (hotfix, opened <pm.date>) — <t.id>: <r.scenario>`
(`Risk` carries no date of its own; the date is the pre-mortem run's `pm.date`
that found it). This does NOT halt the release (hotfix, not blocking) — it is
a reminder line only. If the query returns no rows, print `Risk reminders: none`.

**Per-UC evidence-level values** (populate from `t.verification_evidence` in the graph query from Step 2):

| Evidence level | Meaning |
|----------------|---------|
| `test-GREEN` | Regression test ran RED→GREEN; path recorded in graph |
| `verify-GREEN` | Infrastructure verification command re-ran cleanly post-change (Workflow B); verification record path recorded in graph. NOT a verification gap. |
| `test-UNVERIFIED` | Tests passed but no RED→GREEN artifact in graph |
| `no-test` | Legacy (pre-W4 graphs only): shipped under the since-removed user override |
| `unknown` | Graph node existed but `verification_evidence` field is null/empty |

Parsing: prefix `test-GREEN:` → `test-GREEN` (path extracted); prefix `verify-GREEN:` →
`verify-GREEN` (path extracted); literal `test-UNVERIFIED` / `no-test` → as-is;
null/empty/unrecognised → `unknown`.

If any UC in the merged set has evidence level `no-test` or `unknown`, append a footer line
(`verify-GREEN` does NOT trigger this footer):
```
Verification gaps: UC-029 (no-test), UC-031 (unknown) — review before next release.
```

**Excluded from release (UNVERIFIED upstream — Step 7):**

If the Step 7 excluded query returns any rows, append this section verbatim
to the final report:

```
Excluded from this release artifact (no IntakeItem stamped):
  IntakeItem  Underlying UC  UC status         Skip reason
  ----------  -------------  ----------------  -------------------------------
  FAM-58      UC-029         verified-pending  upstream-qa-unverified
  FAM-61      UC-031         blocked           upstream-sync-unverified

These items remain in the graph as 'delivered' but were NOT stamped with
the release version. Re-run /nacl:tl-deliver after restoring PASS status,
then re-run /nacl:tl-release for those items.
```

The pre-W4 skip-reason vocabulary (`deliver SKIP-VERIFY-FLAG`,
`deliver health failed (override)`) is no longer producible — those
flag-driven and override-driven exclusions were removed in
W4-blocking-release. Current exclusion reasons map to the
six Strict-Only block conditions documented above plus the
upstream verdict tokens (`upstream-sync-unverified`,
`upstream-qa-unverified`).

**Headline selection (P1 — `Status:` is the authoritative classifier):**

  RELEASE COMPLETE
    — every candidate UC PASS, every Strict-Only gate PASSED (or
      covered by a valid signed exception), health 200 OK, tag pushed.
  RELEASE COMPLETE — emergency-bypass
    — emergency mode invoked; one or more Strict-Only gates were
      bypassed under NACL_EMERGENCY=1; tag pushed; Status: carries
      (emergency-bypass) suffix; closed-set status is
      PARTIALLY_VERIFIED, never VERIFIED.
  RELEASE HALTED — UNVERIFIED (production health failed)
    — Step 3b health failed; tag NOT pushed. (No inline operator
      override exists post-W4; override paths are signed exception
      or emergency mode only.)
  RELEASE HALTED — UNVERIFIED (upstream-sync-unverified)
    — W2 upstream tl-sync verdict is UNVERIFIED.
  RELEASE HALTED — UNVERIFIED (upstream-qa-unverified)
    — W3 upstream tl-qa aggregate is UNVERIFIED.
  RELEASE HALTED — UNVERIFIED (graph-stale)
    — Step 7 pre-flight or query detected stale graph (Project-Alpha
      episode prevention).
  RELEASE HALTED — UNVERIFIED (sa-validate-critical)
    — `/nacl:sa-validate full` reported FAIL with CRITICAL findings.
  RELEASE HALTED — UNVERIFIED (missing-prod-golden-path)
    — PROD_GOLDEN_PATH evidence missing on a UC where the W3
      mandatory-stage matrix marks it mandatory (project-beta
      episode prevention; HEALTH_ONLY is not a substitute).
  RELEASE HALTED — UNVERIFIED (skipped-pr-without-prototype-exception)
    — direct-strategy release with no PR and `config.yaml` does
      NOT declare `project_kind: prototype` OR no signed exception
      covers `skipped-pr`.
  RELEASE HALTED — UNVERIFIED (skipped-ci-without-prototype-exception)
    — direct-strategy release with no CI and `config.yaml` does
      NOT declare `project_kind: prototype` OR no signed exception
      covers `skipped-ci`.
  RELEASE HALTED — UNVERIFIED
    — operator declined an UNVERIFIED-UC user gate at Step 2.
  RELEASE HALTED — MISSING TASK NODE
    — Step 2 / 1a feature-PR graph query found a UC with no Task node.
  RELEASE HALTED — UNRECORDED SPEC DRIFT
    — Step 2 / 1b fix PR changes behavior but no accepted Decision node
      backs it (and no L0/L1 code-only Fix-level marker explains it).
  RELEASE HALTED — OPEN BLOCKING RISK
    — Step 2 premortem gate found an open blocking Risk (Tiger) on a release task.
  RELEASE INCOMPLETE — REGRESSION
    — any UC has REGRESSION status.

If merge-only (no deploy verification configured):

```
===============================================
  RELEASE COMPLETE
===============================================

Merge:
  #42  feat: UC-028 — merged (squash)

Deploy:
  CI: no pipeline detected (skipped)
  Health: no production URL configured (skipped)

Version: v0.1.0 (minor bump)
Tag: v0.1.0 (pushed)

Graph:
  IntakeItems stamped with v0.1.0: 1 node updated

Release: https://github.com/org/repo/releases/tag/v0.1.0

Risk reminders: none

===============================================
```

---

## References

- `config.yaml` → git strategy, merge method, deploy settings, github
- `.tl/changelog.md` — source for release notes
- `.tl/release-status.json` — release state (created by this skill)
- `config.yaml` → deploy.production.url — link in release notes
- `config.yaml` → github — for notifications and PR discovery
- `mcp__neo4j__write-cypher` → stamps IntakeItem nodes with release version (Step 7)
