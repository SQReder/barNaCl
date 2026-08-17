# GitHub Projects Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the YouGile task tracker with GitHub Issues + Projects v2 across the whole NaCl framework, removing YouGile entirely.

**Architecture:** One canonical tracker contract lives in `nacl-tl-core/references/tracker-protocol.md` and defines six verbs as exact `gh` CLI invocations. The 14 skills that touch the tracker keep their current call-site *shape* (`update_task(id, config.yougile.columns.dev_done)` → `tracker.set_status(<item>, config.github.status.dev_done)`) and delegate the mechanics to that reference — the same canon-plus-thin-callers idiom the repo already uses for the graph-down HALT snippet. `config.yaml` gains a `github:` section holding pre-resolved Projects v2 GUIDs so runtime skills never re-discover IDs.

**Tech Stack:** Markdown skills, YAML config, `gh` CLI 2.90+ (`gh project`, `gh issue`), Node build scripts (`scripts/build-plugin.mjs`, `scripts/build-codex-plugin.mjs`), POSIX sh check scripts.

**Spec:** No separate spec document — the decision was made in conversation on 2026-08-17: direct replacement, YouGile is no longer needed, no provider-switch abstraction (YAGNI: one provider).

## Global Constraints

- **This repo is prose, not code.** Almost every task's "test" is a repo check script (`skills-for-codex/scripts/check-root-codex-sync.sh`, `node scripts/build-plugin.mjs --check`, `sh scripts/check-branch-literals.sh`, `node scripts/check-skill-edges.mjs`, `node scripts/check-plugin-docs.mjs`), **not** a unit test. Do not invent test files for SKILL.md edits.
- **Source of truth is the repo root.** Edit `nacl-*/` at the root. `plugin/` and `plugins/nacl/` are generated artifacts, committed, and verified by CI with `--check`. Never hand-edit them.
- **Codex sync gate.** For every changed `nacl-*/SKILL.md`, the same diff must also change `skills-for-codex/<skill>/SKILL.md`, OR a valid exemption must exist at `skills-for-codex/sync-exemptions/<skill>.md` (valid = contains `Source root:`, `Intentional divergence:`, `Next review:` lines).
  - Existing valid exemptions (no codex edit needed): `nacl-init`, `nacl-tl-conductor`, `nacl-tl-deliver`, `nacl-tl-deploy`, `nacl-tl-hotfix`, `nacl-tl-release`, `nacl-tl-ship`.
  - **No exemption — codex file must change:** `nacl-goal`, `nacl-tl-full`, `nacl-tl-intake`, `nacl-tl-qa`, `nacl-tl-reopened`, `nacl-tl-verify`, `nacl-tl-verify-code`.
- **No hardcoded branch names** in shell code fences: use `{main_branch}` / `<git_base_branch>` or a trailing `# branch-literal-ok`.
- **No `/Users/<name>/` absolute paths** anywhere in tracked files.
- **No literal `API_KEY=` / `PASSWORD=` / `SECRET=` assignments** outside env-var references or `<...>`/`{...}` placeholders.
- **Docs ship in pairs:** `docs/<name>.md` (English, primary) and `docs/<name>.ru.md` (Russian). Setup guides under `docs/setup/` are Russian-first per repo discipline but both files exist — update both.
- **Config field naming is fixed by Task 1** and used verbatim by every later task. See the schema block in Task 1; do not invent alternative key names.
- **`gh` requires the `project` token scope.** Verified on 2026-08-17: this machine's token has `gist, read:org, repo` and would fail every `gh project` call. Setup docs and `nacl-init` must instruct `gh auth refresh -s project`.
- **Branch first.** Before Task 1's first commit: `git checkout -b refactor/github-projects-tracker`. None of the nine commits belongs on `main`.
- **Read the staged diff (`git diff --staged`) before every commit** — repo hard gate, applies to all nine commit steps.
- **Never trust a remembered JSON shape.** Every `--jq` path in a shipped file must match a payload actually captured in Task 1 Step 2. This applies to Task 4 and Task 5 as well, not only Task 1.

## Scope Exclusions (do not touch)

These contain YouGile mentions that are **history** and must stay as written:

- `docs/releases/**` — shipped release notes and TG posts.
- `docs/retrospectives/**` — `nacl-gate-baseline.md`, `family-cinema-postmortem.md`.
- `CHANGELOG.md` **existing entries** (a new `[Unreleased]` entry is added in Task 9).
- `skills-for-codex/HANDOFF-*.md`, `PLAN-*.md`, `REPORT-*.md` — historical working docs.

---

## Task 1: Config schema + canonical tracker protocol

This task defines every name later tasks depend on. It ships the config template, the protocol reference, and the schema documentation together because none of them is reviewable alone.

**Files:**
- Create: `nacl-tl-core/references/tracker-protocol.md`
- Modify: `nacl-tl-core/templates/config-yaml-template.yaml:75-110` (the `yougile:` block)
- Modify: `skills-for-codex/nacl-tl-core/templates/config-yaml-template.yaml` (same block, keep the two files in sync)
- Modify: `docs/configuration.md:67-68` (example) and `:230-240` (the `yougile` section)
- Modify: `docs/configuration.ru.md` (same two places)
- Test: `sh scripts/check-branch-literals.sh`, `sh scripts/check-version-pins.sh`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: the `github:` config key names and the six verb names used by every later task —
  `tracker.list_by_status(status_key)`, `tracker.get_task(issue_number)`,
  `tracker.get_messages(issue_number)`, `tracker.set_status(issue_number, status_key)`,
  `tracker.create_task(title, body, labels, status_key)`,
  `tracker.post_message(issue_number, body)`.

- [ ] **Step 1: Grant the `project` scope and confirm the CLI surface**

```bash
gh auth refresh -s project
gh auth status                      # expect 'project' in Token scopes
gh project list --owner @me --limit 5
```

Expected: `gh auth status` lists `project` among scopes; `gh project list` returns without a scope error.
If `gh auth refresh` cannot run non-interactively, stop and ask the user to run it — the rest of this task needs real API output.

- [ ] **Step 2: Create a scratch project and capture the real JSON shapes**

The protocol doc must contain observed output, not remembered output. Create a throwaway project, add one issue, and record what the CLI actually returns.

```bash
gh project create --owner @me --title "nacl-tracker-probe" --format json
# note the returned "number" and "id" (PVT_...)
gh project list --owner @me --format json
gh project field-list <number> --owner @me --format json
gh project item-list <number> --owner @me --format json
```

Save all four JSON payloads to `$CLAUDE_JOB_DIR/tmp/probe-*.json` (or any scratch path). Tasks 4 and 5 shipped `--jq` paths are derived from these, so `project list` is not optional. You need, specifically:
- the `id` of the `Status` field (`PVTSSF_...`) and the `id` of each of its options (`PVTSSO_...`) from `field-list`;
- the exact key under which `item-list` exposes an item's status value and its linked issue number.

- [ ] **Step 3: Write `nacl-tl-core/references/tracker-protocol.md`**

Structure the file as: a Preconditions section, then one section per verb, each with the exact command and the exact expected output shape (pasted from Step 2), then the ID-resolution helper, then the degradation rule.

Content requirements — the file MUST specify all of the following:

*Preconditions:*
- `gh` >= 2.90, authenticated, token carries the `project` scope.
- `config.yaml → github` fully populated (all GUIDs non-empty). If `github.project_id` is empty → tracker is not configured → every verb is a no-op and the caller reports locally. This preserves the existing "If YouGile missing → skip task moves, report locally" contract verbatim, with the new key.

*Verb 1 — `list_by_status(status_key)`* (replaces `get_tasks(columnId)`):

```bash
gh project item-list "$PROJECT_NUMBER" --owner "$OWNER" --limit 100 --format json \
  --jq '[.items[] | select(.status == "<Status option name>") | {number: .content.number, title: .title, itemId: .id}]'
```

Paste the observed `item-list` JSON above this block as a fenced `text` example so the reader can see why the jq path is what it is. If Step 2 showed a different key than `.status` or `.content.number`, use the observed one — the jq expression in the shipped doc must match the payload printed next to it.

*Verb 2 — `get_task(issue_number)`* (replaces `get_task(id)`):

```bash
gh issue view "$ISSUE" --repo "$REPO" --json number,title,body,labels,state,url
```

*Verb 3 — `get_messages(issue_number)`* (replaces `get_task_messages`):

```bash
gh issue view "$ISSUE" --repo "$REPO" --json comments \
  --jq '.comments[] | {author: .author.login, createdAt: .createdAt, body: .body}'
```

*Verb 4 — `set_status(issue_number, status_key)`* (replaces `update_task(id, columnId)`):

```bash
ITEM_ID=$(gh project item-list "$PROJECT_NUMBER" --owner "$OWNER" --limit 100 --format json \
  --jq ".items[] | select(.content.number == $ISSUE) | .id")
gh project item-edit \
  --id "$ITEM_ID" \
  --project-id "$PROJECT_ID" \
  --field-id "$STATUS_FIELD_ID" \
  --single-select-option-id "$STATUS_OPTION_ID"
```

State explicitly: `$PROJECT_ID`, `$STATUS_FIELD_ID` and `$STATUS_OPTION_ID` come from `config.yaml → github.project_id / status_field_id / status.<key>` and are never rediscovered at runtime. Only `$ITEM_ID` is looked up per call, because it is per-issue.

*Verb 5 — `create_task(title, body, labels, status_key)`* (replaces `create_task`):

```bash
URL=$(gh issue create --repo "$REPO" --title "$TITLE" --body-file - --label "$LABELS" <<'BODY'
<issue body>
BODY
)
gh project item-add "$PROJECT_NUMBER" --owner "$OWNER" --url "$URL"
```
followed by Verb 4 to place it in the requested status.

*Verb 6 — `post_message(issue_number, body)`* (replaces `send_task_message`):

```bash
gh issue comment "$ISSUE" --repo "$REPO" --body-file - <<'BODY'
<message body>
BODY
```

Always use `--body-file -` with a heredoc: the framework posts multi-line reports containing backticks and `$`, and `--body "..."` mangles them.

*Subtask linking* (replaces `update_task(parentTaskId, subtasks: [...])`):

Append a task list to the parent issue body — GitHub renders `- [ ] #123` as a tracked sub-item and reports progress on the parent.

```bash
gh issue edit "$PARENT" --repo "$REPO" --body-file - <<'BODY'
<original parent body>

### Subtasks
- [ ] #101
- [ ] #102
BODY
```

Note in the doc: GitHub's newer sub-issues API is deliberately **not** used — task lists work on every plan and need no extra scope.

*Retry rule:* every verb retries 3 times on non-zero exit before HALT, matching the existing `create_task` contract in `nacl-tl-intake`.

- [ ] **Step 4: Replace the `yougile:` block in the config template**

In `nacl-tl-core/templates/config-yaml-template.yaml`, replace lines 75–110 with:

```yaml
# Task management (GitHub Issues + Projects v2)
# See /nacl-init output for GitHub Projects setup instructions.
# Requires: gh >= 2.90 authenticated with the `project` scope
#   (gh auth refresh -s project)
github:
  owner: ""              # login that owns the project (user or org)
  repo: ""               # owner/name — the repo where issues live
  project_number: 0      # Projects v2 number, from the project URL
  project_id: ""         # PVT_... node id, resolved once by nacl-init
  status_field_id: ""    # PVTSSF_... id of the single-select "Status" field
  # Option ids (PVTSSO_...) of the Status field, one per workflow stage.
  status:
    user_requests: ""    # User/client creates issues here
    backlog: ""          # Agent decomposes into tasks
    in_work: ""          # Agent picks up for development
    dev_done: ""         # Development complete
    ready_to_test: ""    # Ready for verification
    testing: ""          # Agent verifying
    to_release: ""       # Verified, ready to deploy
    reopened: ""         # Failed verification
    done: ""             # Deployed to production
  # Issue labels replace YouGile stickers. Values are label names, not ids.
  labels:
    task_type:
      task: "type:task"
      bug: "type:bug"
      feature: "type:feature"
    module: {}           # Add your modules: { frontend: "module:frontend" }
    source:
      user: "source:user"
      agent: "source:agent"
  # Auto-create bug issues from QA results
  auto_create_bugs:
    critical: true       # always create (cannot disable)
    major: true          # default: create with the `reopened` status
    minor: false         # default: skip (reduce noise)
```

Copy the identical block into `skills-for-codex/nacl-tl-core/templates/config-yaml-template.yaml`.

- [ ] **Step 5: Update `docs/configuration.md`**

Replace the `yougile:` example at line 67 with the `github:` example, and rewrite the `### yougile (optional)` section at line 230 as `### github (optional)`. The prose must state:
- "GitHub Issues + Projects v2 integration for task tracking. If omitted, ship/deploy skills skip status moves and just report locally."
- "There is no API token key in config.yaml — authentication is `gh` CLI authentication. The `project` scope is required: `gh auth refresh -s project`."
- A field table with rows for `owner`, `repo`, `project_number`, `project_id`, `status_field_id`, `status.*`, `labels.*`, `auto_create_bugs.*`, marking `project_id` as the key `nacl-init` checks to decide whether the tracker is configured.
- Update the "TL-only project (no graph, no YouGile)" example at line 408 to say "no GitHub Projects".

Mirror all of it into `docs/configuration.ru.md`.

- [ ] **Step 6: Run the lint gates**

```bash
sh scripts/check-branch-literals.sh
sh scripts/check-version-pins.sh
```

Expected: both print their success line and exit 0. `check-version-pins.sh` is relevant because the new doc names `gh >= 2.90` — if it flags the version mention, add a trailing `# version-pin-ok` comment with a one-line justification (the gate is about project-facing infra templates, and a CLI floor in a framework reference is not a project technology choice).

- [ ] **Step 7: Commit**

```bash
git add nacl-tl-core/references/tracker-protocol.md \
        nacl-tl-core/templates/config-yaml-template.yaml \
        skills-for-codex/nacl-tl-core/templates/config-yaml-template.yaml \
        docs/configuration.md docs/configuration.ru.md
git commit -m "feat(tracker): define GitHub Projects tracker protocol and config schema"
```

---

## Task 2: Rewrite the seven exempted skills' call sites

These seven root skills have valid Codex sync exemptions, so no `skills-for-codex/` edit is required. They are grouped into one task because each edit is the same mechanical substitution and a reviewer would accept or reject them together.

**Files:**
- Modify: `nacl-tl-ship/SKILL.md` (17 mentions; call sites at `:103`, `:129`, `:417-442`)
- Modify: `nacl-tl-deploy/SKILL.md` (9 mentions; `:96`, `:102`, `:184`, `:229`)
- Modify: `nacl-tl-deliver/SKILL.md` (9 mentions)
- Modify: `nacl-tl-release/SKILL.md` (14 mentions)
- Modify: `nacl-tl-hotfix/SKILL.md` (8 mentions; `send_task_message` at `:672`)
- Modify: `nacl-tl-conductor/SKILL.md` (8 mentions)
- Modify: `nacl-init/SKILL.md` — **only** the `config.yaml` key references in this task; the setup workflow at `:412-457` is Task 4
- Test: `sh skills-for-codex/scripts/check-root-codex-sync.sh origin/main HEAD`

**Interfaces:**
- Consumes: the `github:` config keys and six verb names from Task 1.
- Produces: nothing new — later tasks only need the substitution table below to stay consistent.

- [ ] **Step 1: Verify each exemption is actually valid before relying on it**

```bash
for s in nacl-init nacl-tl-conductor nacl-tl-deliver nacl-tl-deploy \
         nacl-tl-hotfix nacl-tl-release nacl-tl-ship; do
  f="skills-for-codex/sync-exemptions/$s.md"
  printf '%-20s ' "$s"
  if grep -q '^Source root:' "$f" && grep -q '^Intentional divergence:' "$f" \
     && grep -q '^Next review:' "$f"; then echo VALID; else echo INVALID; fi
done
```

Expected: seven `VALID` lines. Any `INVALID` means that skill moves to Task 3's list (its Codex file must be edited too).

- [ ] **Step 2: Apply the substitution table to all seven files**

| Old | New |
|---|---|
| `YouGile` (prose) | `GitHub Projects` |
| `YouGile task chat` | `the issue thread` |
| `config.yougile.columns.<key>` | `config.github.status.<key>` |
| `config.yaml -> yougile.columns.<key>` | `config.yaml -> github.status.<key>` |
| `config.yaml -> yougile.stickers.module` | `config.yaml -> github.labels.module` |
| `update_task(taskId, columnId: ...)` | `tracker.set_status(<issue>, config.github.status.<key>)` |
| `send_task_message(taskId, "...")` | `tracker.post_message(<issue>, "...")` |
| `get_tasks(columnId: ...)` | `tracker.list_by_status("<key>")` |
| `get_task(id=...)` | `tracker.get_task(<issue>)` |
| `get_task_messages(taskId=...)` | `tracker.get_messages(<issue>)` |
| `create_task(...)` | `tracker.create_task(...)` |
| "If YouGile missing → skip task moves" | "If GitHub Projects is not configured → skip status moves" |
| "task moved to DevDone" | "issue status set to DevDone" |
| "YouGile: not configured" | "GitHub Projects: not configured" |

- [ ] **Step 3: Add the protocol pointer to each of the seven files**

In each file's inputs/references section (the table that already lists `config.yaml` rows), add one row:

```markdown
| Tracker verbs | `nacl-tl-core/references/tracker-protocol.md` — exact `gh` commands for every status move and comment |
```

- [ ] **Step 4: Verify no YouGile references survive in these files**

```bash
grep -rn -i yougile nacl-tl-ship/ nacl-tl-deploy/ nacl-tl-deliver/ \
  nacl-tl-release/ nacl-tl-hotfix/ nacl-tl-conductor/
```

Expected: no output. `nacl-init/SKILL.md` is expected to still match here — its setup section is Task 4.

- [ ] **Step 5: Run the sync gate**

```bash
sh skills-for-codex/scripts/check-root-codex-sync.sh origin/main HEAD
```

Expected: `Status: VERIFIED`, with `VERIFIED existing exemption:` lines for the changed skills.

- [ ] **Step 6: Commit**

```bash
git add nacl-tl-ship/SKILL.md nacl-tl-deploy/SKILL.md nacl-tl-deliver/SKILL.md \
        nacl-tl-release/SKILL.md nacl-tl-hotfix/SKILL.md nacl-tl-conductor/SKILL.md \
        nacl-init/SKILL.md
git commit -m "refactor(tl): move exempted skills to the GitHub Projects tracker"
```

---

## Task 3: Rewrite the seven non-exempted skills (root + Codex)

These have no sync exemption, so each root edit must be accompanied by an edit to its Codex variant in the same diff.

**Files:**
- Modify: `nacl-tl-reopened/SKILL.md` (40 mentions — the deepest consumer; call sites at `:129`, `:153`, `:158`, `:273`, `:278`, `:624`, `:627`)
- Modify: `nacl-tl-intake/SKILL.md` (25 mentions; `:242`, `:803-846`)
- Modify: `nacl-tl-verify/SKILL.md` (22 mentions; `:262`)
- Modify: `nacl-tl-qa/SKILL.md` (7 mentions; `:551`)
- Modify: `nacl-tl-full/SKILL.md` (8 mentions; `:323`, `:329`)
- Modify: `nacl-tl-verify-code/SKILL.md` (2 mentions)
- Modify: `nacl-goal/SKILL.md` (2 mentions)
- Modify: `skills-for-codex/nacl-tl-reopened/SKILL.md`, `skills-for-codex/nacl-tl-intake/SKILL.md`, `skills-for-codex/nacl-tl-verify/SKILL.md`, `skills-for-codex/nacl-tl-qa/SKILL.md`, `skills-for-codex/nacl-tl-full/SKILL.md`, `skills-for-codex/nacl-tl-verify-code/SKILL.md`, `skills-for-codex/nacl-goal/SKILL.md`
- Test: `sh skills-for-codex/scripts/check-root-codex-sync.sh origin/main HEAD`

**Interfaces:**
- Consumes: the substitution table from Task 2 Step 2 and the verb names from Task 1.
- Produces: the reopened-drain semantics (`Reopened` status is empty) that Task 5 verifies programmatically.

- [ ] **Step 1: Apply the Task 2 Step 2 substitution table to the seven root files**

Use the identical table — it is repeated here rather than cross-referenced because tasks may be executed out of order:

| Old | New |
|---|---|
| `YouGile` (prose) | `GitHub Projects` |
| `YouGile task chat` | `the issue thread` |
| `config.yougile.columns.<key>` | `config.github.status.<key>` |
| `config.yaml -> yougile.stickers.module` | `config.yaml -> github.labels.module` |
| `update_task(taskId, columnId: ...)` | `tracker.set_status(<issue>, config.github.status.<key>)` |
| `send_task_message(taskId, "...")` | `tracker.post_message(<issue>, "...")` |
| `get_tasks(columnId: ...)` | `tracker.list_by_status("<key>")` |
| `get_task(id=...)` | `tracker.get_task(<issue>)` |
| `get_task_messages(taskId=...)` | `tracker.get_messages(<issue>)` |
| `create_task(...)` | `tracker.create_task(...)` |

- [ ] **Step 2: Handle the four call sites that are not a plain rename**

*`nacl-tl-reopened/SKILL.md:198` — module detection from a sticker.* Rewrite as:

```markdown
1. **Issue label:** If the issue carries a module label (a value from
   `config.yaml -> github.labels.module`), use it directly
```

*`nacl-tl-reopened/SKILL.md:94` — lookup by task code.* YouGile task codes (`ELE-644`) do not exist on GitHub. Replace the two invocation examples with:

```markdown
/nacl-tl-reopened --issue 644        # Process a specific issue by number
/nacl-tl-reopened UC028              # Process by UC ID (searches issue titles)
```

and change `:94`'s "looks up in YouGile" to "searches issue titles via `gh issue list --repo <repo> --search`".

*`nacl-tl-reopened/SKILL.md:226-227` — the "no .tl context" path.* Rewrite "Task was likely created directly in YouGile" as "The issue was likely created directly on GitHub (by `/nacl-tl-qa` bug auto-creation, or by a human)" and "Context comes entirely from YouGile chat messages" as "Context comes entirely from the issue comments".

*`nacl-tl-intake/SKILL.md:820` — subtask linking.* Replace `update_task(parentTaskId, subtasks: [...])` with the parent-body task-list edit, per `tracker-protocol.md` § Subtask linking:

```markdown
3. Link children to the parent: append a `### Subtasks` task list of `- [ ] #<number>`
   entries to the parent issue body (see `nacl-tl-core/references/tracker-protocol.md`
   § Subtask linking). Retry 3 times; on failure HALT with:
   Reason: subtask linking to parent issue #[parent] failed after 3 attempts
```

- [ ] **Step 3: Update the seven Codex variants**

Codex variants are deliberately tracker-agnostic (`nacl-tl-ship`'s says "possibly external trackers"). Most need only a wording touch so the sync gate sees a paired change. For each file, find the sentence naming the tracker and make it concrete:

- Where it says "external trackers" / "external tracker", leave the phrasing but add: "For NaCl projects the tracker is GitHub Issues + Projects v2; see `../nacl-tl-core/references/tracker-protocol.md`."
- Where it names YouGile explicitly (grep first — the earlier sweep found zero hits, so this is likely a no-op), apply the Step 1 table.

```bash
grep -rn -i "yougile\|external tracker" skills-for-codex/nacl-tl-reopened/SKILL.md \
  skills-for-codex/nacl-tl-intake/SKILL.md skills-for-codex/nacl-tl-verify/SKILL.md \
  skills-for-codex/nacl-tl-qa/SKILL.md skills-for-codex/nacl-tl-full/SKILL.md \
  skills-for-codex/nacl-tl-verify-code/SKILL.md skills-for-codex/nacl-goal/SKILL.md
```

Every one of the seven files must end up with at least one changed line, or the gate fails.

- [ ] **Step 4: Run the sync gate**

```bash
sh skills-for-codex/scripts/check-root-codex-sync.sh origin/main HEAD
```

Expected: `Status: VERIFIED` with `VERIFIED sync response:` lines for all seven skills.

- [ ] **Step 5: Verify no YouGile references survive**

```bash
grep -rn -i yougile nacl-tl-reopened/ nacl-tl-intake/ nacl-tl-verify/ \
  nacl-tl-qa/ nacl-tl-full/ nacl-tl-verify-code/ nacl-goal/SKILL.md
```

Expected: no output. (`nacl-goal/aliases.md`, `plan-lock-schema.md`, and `checks/reopened-drain.sh` are Task 5 — they will still match if you grep the whole `nacl-goal/` directory.)

- [ ] **Step 6: Commit**

```bash
git add nacl-tl-reopened/SKILL.md nacl-tl-intake/SKILL.md nacl-tl-verify/SKILL.md \
        nacl-tl-qa/SKILL.md nacl-tl-full/SKILL.md nacl-tl-verify-code/SKILL.md \
        nacl-goal/SKILL.md skills-for-codex/nacl-tl-reopened/SKILL.md \
        skills-for-codex/nacl-tl-intake/SKILL.md skills-for-codex/nacl-tl-verify/SKILL.md \
        skills-for-codex/nacl-tl-qa/SKILL.md skills-for-codex/nacl-tl-full/SKILL.md \
        skills-for-codex/nacl-tl-verify-code/SKILL.md skills-for-codex/nacl-goal/SKILL.md
git commit -m "refactor(tl): move remaining skills to the GitHub Projects tracker"
```

---

## Task 4: Replace the setup path — `nacl-init` and delete `yougile-setup/`

**Files:**
- Modify: `nacl-init/SKILL.md:405-460` (the YouGile setup phase)
- Modify: `nacl-tl-core/references/tl-protocol.md:831-856`
- Delete: `yougile-setup/` (`src/index.ts`, `package.json`, `package-lock.json`, `tsconfig.json`)
- Modify: `.github/workflows/build-cli.yml:8,16` (path filter and build matrix)
- Modify: `.github/ISSUE_TEMPLATE/bug_report.yml:15` (component dropdown)
- Modify: `scripts/build-plugin.test.mjs:236-238` (R5 fixture referencing the removed tool)
- Test: `node --test scripts/build-plugin.test.mjs`

**Interfaces:**
- Consumes: the `github:` schema from Task 1.
- Produces: the setup contract that `docs/setup/*` documents in Task 7.

- [ ] **Step 1: Rewrite the `nacl-init` setup phase**

Replace `nacl-init/SKILL.md:405-460` with a five-step flow. The old flow shelled out to a compiled Node tool; the new one is `gh` calls the skill runs directly, so no build artifact is needed.

```markdown
**Step A: Check gh authentication and scope**

​```bash
gh auth status
​```
The token must include the `project` scope. If it does not, tell the user:
"Run `gh auth refresh -s project`, then re-run /nacl-init."
Do not attempt the refresh yourself — it is interactive.

**Step B: Resolve the repository**

​```bash
gh repo view --json nameWithOwner --jq .nameWithOwner
​```
This becomes `github.repo`. The owner segment becomes `github.owner`.

**Step C: List projects — let the user pick or create**

​```bash
gh project list --owner "$OWNER" --format json \
  --jq '.projects[] | "\(.number)  \(.title)"'
​```
Present the list. If the user wants a new board:
​```bash
gh project create --owner "$OWNER" --title "$PROJECT_NAME" --format json
​```

Every `--jq` path written into `nacl-init` here (`.projects[]`, `.number`, `.title`, and the field/option paths in Step D) must match the payloads captured in Task 1 Step 2 — extend that probe to also capture `gh project list --owner <me> --format json` and `gh project create --format json`. Do not ship a remembered path.

**Step D: Ensure the Status field has the nine NaCl options**

​```bash
gh project field-list "$NUMBER" --owner "$OWNER" --format json
​```
If a single-select field named `Status` already exists, its options are reused —
only their ids are harvested. If any of the nine NaCl stages is missing, ask the
user before adding it; Projects v2 ships a default `Status` field with
Todo/In Progress/Done, and silently rewriting someone's board is not acceptable.
To create a fresh field when none exists:
​```bash
gh project field-create "$NUMBER" --owner "$OWNER" --name "Status" \
  --data-type SINGLE_SELECT \
  --single-select-options "UserRequests,Backlog,InWork,DevDone,ReadyToTest,Testing,ToRelease,Reopened,Done"
​```

**Step E: Harvest ids into config.yaml**

From the `field-list` JSON take the Status field `id` (`PVTSSF_...`) and each
option `id` (`PVTSSO_...`); from `project list`/`project create` take the project
`id` (`PVT_...`) and `number`. Write them into `config.yaml -> github` using the
key names in `nacl-tl-core/templates/config-yaml-template.yaml`.

Then create the label set from `github.labels` if the labels do not exist:
​```bash
gh label create "type:bug" --repo "$REPO" --color d73a4a --force
​```
(repeat per label value in `github.labels`)
```

- [ ] **Step 2: Delete the obsolete setup tool**

```bash
git rm -r yougile-setup
```

Justification to keep in the commit body: `gh` already handles authentication and project/field/label creation, so a 427-line bespoke TypeScript client is pure duplication.

- [ ] **Step 3: Remove it from CI and the issue template**

In `.github/workflows/build-cli.yml`, drop `- 'yougile-setup/**'` from the `paths` filter (line 8) and remove `yougile-setup` from the `tool:` matrix (line 16). If `docmost-sync` becomes the only matrix entry, keep the matrix — do not restructure the workflow.

In `.github/ISSUE_TEMPLATE/bug_report.yml:15`, change the option `CLI Tools (docmost-sync, yougile-setup)` to `CLI Tools (docmost-sync)`.

- [ ] **Step 4: Fix the build-plugin test fixture**

`scripts/build-plugin.test.mjs:236-238` uses the yougile-setup invocation as the input for the R5 rule (detecting `$HOME/.claude/skills/...` paths). The rule still needs a fixture; only the string is stale. Change both the input and the assertion to a tool that still exists:

```javascript
    const hits = detectR5('node "$(cd -P "$HOME/.claude/skills/docmost-sync" 2>/dev/null && pwd)/dist/index.js"');
    assert.equal(hits.length, 1);
    assert.equal(hits[0], "$HOME/.claude/skills/docmost-sync");
```

- [ ] **Step 5: Run the build-plugin tests**

```bash
node --test scripts/build-plugin.test.mjs
```

Expected: all tests pass. If the R5 test fails, the fixture string and the assertion have drifted apart — they must name the same path.

- [ ] **Step 6: Update the TL protocol reference**

In `nacl-tl-core/references/tl-protocol.md:831-856`, replace:
- "Обработка задач из YouGile Reopened колонки" → "Обработка задач из статуса Reopened на доске GitHub Projects"
- "# YouGile column IDs, модули, git strategy" → "# GitHub Projects status option ids, модули, git strategy"
- "# Commit + push + YouGile update" → "# Commit + push + tracker update"
- "# Код задачи в YouGile (опционально)" → "# Номер issue (опционально)"
- "# Конкретная задача по коду YouGile" → "# Конкретная задача по номеру issue"

- [ ] **Step 7: Commit**

```bash
git add nacl-init/SKILL.md nacl-tl-core/references/tl-protocol.md \
        .github/workflows/build-cli.yml .github/ISSUE_TEMPLATE/bug_report.yml \
        scripts/build-plugin.test.mjs
git commit -m "feat(init): set up GitHub Projects via gh and drop the yougile-setup tool"
```

---

## Task 5: `nacl-goal` files and a working reopened-drain check

The drain check is currently a placeholder that always reports zeros (`nacl-goal/checks/reopened-drain.sh:4`). With a `gh`-based tracker it becomes implementable. This task is independently rejectable: if the reviewer wants only the rename, Steps 3–5 can be dropped and the placeholder retargeted in wording alone.

**Files:**
- Modify: `nacl-goal/checks/reopened-drain.sh` (whole file)
- Modify: `nacl-goal/aliases.md`
- Modify: `nacl-goal/plan-lock-schema.md`
- Modify: `docs/guides/goal-command.md`, `docs/guides/goal-permissions.md`, `docs/guides/goal-proof-protocol.md`
- Test: `sh nacl-goal/checks/reopened-drain.sh` (run twice — configured and unconfigured)

**Interfaces:**
- Consumes: `config.github.status.reopened`, `github.project_number`, `github.owner` from Task 1; `tracker.list_by_status` semantics from Task 1.
- Produces: the `GOAL_PROOF` evidence keys `reopened_count`, `tracker_api_reachable` used by the goal evaluator.

- [ ] **Step 1: Rename the evidence key across the goal files**

The proof protocol currently emits `youGile_api_reachable`. Replace it with `tracker_api_reachable` in every file that names it:

```bash
grep -rn "youGile_api_reachable\|youGile_card_id" nacl-goal/ docs/guides/ nacl-tl-ship/SKILL.md
```

Rename `youGile_api_reachable` → `tracker_api_reachable` and `youGile_card_id` → `issue_number` at every hit. `nacl-tl-ship/SKILL.md:784` references `intake.json` carrying `youGile_card_id` per atom — rename it there too, and change the surrounding sentence from "does not bind to a single YouGile card" to "does not bind to a single tracker issue".

- [ ] **Step 2: Retarget the file header comment**

Replace `nacl-goal/checks/reopened-drain.sh:4-7` with:

```bash
# Truth source: GitHub Projects v2 board for the current project.
# Counts items in the Reopened status, tracks movement, verifies API reachability.
# Optional --board=<PROJECT-NUMBER> overrides the project number read from config.yaml.
```

- [ ] **Step 3: Implement the real count**

Replace the placeholder echo block with a real query. Keep the exact output key order — the goal evaluator parses it positionally in some transcripts.

```bash
CONFIG="${CONFIG:-config.yaml}"
OWNER=$(sed -n 's/^[[:space:]]*owner:[[:space:]]*"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$CONFIG" 2>/dev/null | head -1)
NUMBER=${BOARD_ID:-$(sed -n 's/^[[:space:]]*project_number:[[:space:]]*\([0-9]*\)$/\1/p' "$CONFIG" 2>/dev/null | head -1)}

reachable=false
count=0
if [ -n "$OWNER" ] && [ -n "$NUMBER" ] && command -v gh >/dev/null 2>&1; then
  if out=$(gh project item-list "$NUMBER" --owner "$OWNER" --limit 200 --format json \
             --jq '[.items[] | select(.status == "Reopened")] | length' 2>/dev/null); then
    reachable=true
    count=$out
  fi
fi
```

Use `gh`'s built-in `--jq` — do **not** pipe to a standalone `jq`; the script already requires `gh` and must not acquire a second dependency. The `.status` / `"Reopened"` path must be the one the Task 1 Step 2 probe actually printed; if the probe showed something else, use the observed path and keep it identical to the protocol doc.

Guard: a non-numeric or empty `$out` must degrade to `count=0` with `reachable=false` rather than breaking the `-eq` test below. The script must never exit non-zero — an unreachable board is a `GOAL_NOT_OK` result, not a crash.

- [ ] **Step 4: Emit the proof block with real values**

```bash
if [ "$count" -eq 0 ] && [ "$reachable" = true ]; then
  result=GOAL_OK
else
  result=GOAL_NOT_OK
fi
```

Emit the same `GOAL_PROOF` envelope as today, with `reopened_count: $count`, `tracker_api_reachable: $reachable`, `result: $result`, and **without** the `placeholder: true` evidence line.

- [ ] **Step 5: Run the check in both states**

```bash
bash nacl-goal/checks/reopened-drain.sh                    # no config.yaml here
bash nacl-goal/checks/reopened-drain.sh --board=999
```

Expected: exits 0 in both cases; with no config present it reports `tracker_api_reachable: false` and `result: GOAL_NOT_OK`. It must never exit non-zero — the goal evaluator treats a crash as a broken check, not as a failed goal.

- [ ] **Step 6: Commit**

```bash
git add nacl-goal/ docs/guides/goal-command.md docs/guides/goal-permissions.md \
        docs/guides/goal-proof-protocol.md nacl-tl-ship/SKILL.md
git commit -m "feat(goal): implement reopened-drain against GitHub Projects"
```

---

## Task 6: Agent definitions, repo state files, and test fixtures

**Files:**
- Modify: `.claude/agents/operator.md:28`
- Modify: `.claude/agents/verifier.md:35`
- Modify: `.tl/release-status.json:15`
- Modify: `.tl/exceptions/_template.yaml:133`
- Modify: `analyst-tool/config.yaml:55-65`
- Modify: `tests/fixtures/release-gate-strict/project-alpha-blocked/config.yaml`
- Modify: `tests/fixtures/project-alpha-snapshot/.tl/release-status.json`
- Modify: `tests/fixtures/project-beta-snapshot/.tl/release-status.json`
- Modify: `tests/fixtures/release-gate-strict/project-alpha-blocked/.tl/release-status.json`
- Modify: `tests/fixtures/graph-snapshots/project-gamma/FeatureRequest.json`
- Modify: `tests/fixtures/verify-code-enum-drift-snapshot/README.md`
- Test: `bash scripts/codex-plugin-ci.sh test:skill-edges`, `node --test scripts/build-plugin.test.mjs`

**Interfaces:**
- Consumes: the `github:` key names from Task 1.
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Update the two agent definitions**

`.claude/agents/operator.md:28`:
```markdown
- GitHub Projects task management: status moves, issue comments
```

`.claude/agents/verifier.md:35`:
```markdown
- You post results to the GitHub issue thread when applicable.
```

- [ ] **Step 2: Update the repo's own TL state files**

`.tl/release-status.json:15`:
```json
  "tracker": { "status": "skipped", "reason": "no GitHub Projects config for the NaCl repo" }
```

`.tl/exceptions/_template.yaml:133` — the comment lists example tracker ids. Replace `YouGile/Linear/etc. task id` with `GitHub issue number (e.g. #644), Linear id, etc.`

- [ ] **Step 3: Update `analyst-tool/config.yaml`**

Replace lines 55–65 with the commented-out `github:` equivalent, preserving the existing "not configured for this tool" note:

```yaml
github:
  # Not configured for this tool. Tool development is tracked in the NaCl framework repo.
  # If a dedicated analyst-tool board is needed later, run /nacl-init again or fill manually:
  # owner: ""
  # repo: ""
  # project_number: 0
  # project_id: ""
  # status_field_id: ""
  # status: {}
  # labels: {}
```

- [ ] **Step 4: Update the test fixtures**

Each fixture mirrors a real project's `config.yaml` or `.tl/release-status.json`. Apply the same key rename used in Steps 2–3: `yougile` → `tracker` in release-status JSON, `yougile:` → `github:` with the Task 1 field names in fixture configs. In `tests/fixtures/graph-snapshots/project-gamma/FeatureRequest.json` and `tests/fixtures/verify-code-enum-drift-snapshot/README.md` the mention is prose inside a snapshot — replace the product name only.

- [ ] **Step 5: Run the test suites that read fixtures**

```bash
node --test scripts/build-plugin.test.mjs
bash scripts/codex-plugin-ci.sh test:skill-edges
```

Expected: pass. A fixture-shape failure means a consumer asserts on the literal key `yougile` — find it with `grep -rn '"yougile"' scripts tests` and update the assertion to match the fixture, not the other way around.

- [ ] **Step 6: Commit**

```bash
git add .claude/agents/ .tl/ analyst-tool/config.yaml tests/fixtures/
git commit -m "chore: rename tracker references in agents, state files, and fixtures"
```

---

## Task 7: Documentation sweep (en + ru)

**Files:**
- Modify: `README.md`, `README.ru.md`
- Modify: `PRIVACY.md`
- Modify: `docs/workflows.md`, `docs/workflows.ru.md`
- Modify: `docs/skills-reference.md`, `docs/skills-reference.ru.md`
- Modify: `docs/skill-modifiers.md`, `docs/skill-modifiers.ru.md`
- Modify: `docs/contributing.md`, `docs/contributing.ru.md`
- Modify: `docs/runbooks/framework-release.md`
- Modify: `docs/setup/install-linux.md`, `install-linux.ru.md`, `install-macos.md`, `install-macos.ru.md`, `install-windows.md`, `install-windows.ru.md`
- Modify: `docs/setup/optional-tools.md`, `optional-tools.ru.md`
- Modify: `docs/setup/graph-setup.md`, `graph-setup.ru.md`
- Test: `node scripts/check-plugin-docs.mjs`

**Interfaces:**
- Consumes: the config schema (Task 1), the setup flow (Task 4).
- Produces: nothing consumed by later tasks.

- [ ] **Step 1: Rewrite the PRIVACY.md data-flow entry**

This is the one doc where the change is substantive, not cosmetic — it describes what leaves the machine. Find the YouGile paragraph and replace it with an equivalent for GitHub:

```markdown
- **GitHub** (optional, only when `config.yaml → github` is configured): NaCl skills
  send issue titles, bodies, comments, labels, and project status changes to
  github.com through the `gh` CLI using your existing GitHub authentication.
  NaCl stores no GitHub token of its own — authentication is `gh auth`'s.
```

Do not carry over the YouGile API-key sentence: there is no NaCl-held credential in the new path.

- [ ] **Step 2: Replace the setup instructions in the six install guides**

The install guides currently walk the user through obtaining a YouGile API key and configuring an MCP server. Replace that section in each with:

```markdown
Task tracking uses GitHub Issues + Projects v2 through the `gh` CLI.
Install `gh` (>= 2.90), authenticate, and grant the project scope:

​```bash
gh auth login
gh auth refresh -s project
​```

No API key is stored by NaCl. Run `/nacl-init` in the project to create or
select the board and write the ids into `config.yaml`.
```

Adapt the install command per platform (`apt`/`brew`/`winget`) following each file's existing style. Both `.md` and `.ru.md` of each pair get the change.

- [ ] **Step 3: Sweep the remaining docs mechanically**

For `README.md`, `README.ru.md`, `docs/workflows*.md`, `docs/skills-reference*.md`, `docs/skill-modifiers*.md`, `docs/contributing*.md`, `docs/runbooks/framework-release.md`, `docs/setup/optional-tools*.md`, `docs/setup/graph-setup*.md`: apply the Task 2 substitution table, plus `YouGile MCP` → `gh CLI` and `YouGile board` → `GitHub Projects board`.

`docs/setup/optional-tools.*` lists `yougile-setup` as an installable tool — remove that entry entirely (the tool is deleted in Task 4).

- [ ] **Step 4: Verify the sweep is complete outside the exclusion list**

```bash
git ls-files | xargs grep -ril yougile 2>/dev/null \
  | grep -vE '^(docs/releases/|docs/retrospectives/|CHANGELOG.md|skills-for-codex/(HANDOFF|PLAN|REPORT))'
```

Expected: only `plugin/` and `plugins/` paths (regenerated in Task 8). Anything else is a miss — fix it before committing.

- [ ] **Step 5: Run the docs gate**

```bash
node scripts/check-plugin-docs.mjs
```

Expected: exit 0. This gate cross-checks documented skills against shipped ones; a failure here usually means a skill's documented description drifted from its frontmatter.

- [ ] **Step 6: Commit**

```bash
git add README.md README.ru.md PRIVACY.md docs/
git commit -m "docs: replace YouGile with GitHub Projects across guides and setup"
```

---

## Task 8: Regenerate the committed plugin artifacts

**Files:**
- Modify: `plugin/**` (generated)
- Modify: `plugins/nacl/**` (generated)
- Test: `node scripts/build-plugin.mjs --check`, `node scripts/build-codex-plugin.mjs --check`

**Interfaces:**
- Consumes: every root skill edit from Tasks 1–6.
- Produces: the artifacts CI verifies byte-for-byte.

- [ ] **Step 1: Rebuild the Claude plugin**

```bash
node scripts/build-plugin.mjs
```

- [ ] **Step 2: Rebuild the Codex plugin**

```bash
node scripts/build-codex-plugin.mjs
```

If this script needs different flags, read its `--help` / the `main()` argument handling first — `scripts/build-codex-plugin.test.mjs:85` asserts "committed plugins/nacl is generated and current", so whatever regenerates it is the right invocation.

- [ ] **Step 3: Verify both artifacts match the build**

```bash
node scripts/build-plugin.mjs --check
node scripts/build-codex-plugin.mjs --check
```

Expected: both report the committed tree matches. A mismatch means a root file changed after the build — rerun Steps 1–2.

- [ ] **Step 4: Run the remaining repo gates**

```bash
node scripts/check-plugin-closure.mjs
node scripts/check-skill-edges.mjs
sh scripts/check-graph-halt-snippet.sh
sh scripts/check-branch-literals.sh
sh scripts/check-version-pins.sh
node --test scripts/build-plugin.test.mjs
node --test scripts/build-codex-plugin.test.mjs
```

Expected: all pass. Record the actual output — a completion claim without it violates the repo's honest-reporting gate.

- [ ] **Step 5: Commit**

```bash
git add plugin/ plugins/
git commit -m "build: regenerate plugin artifacts for the GitHub Projects tracker"
```

---

## Task 9: CHANGELOG entry

**Files:**
- Modify: `CHANGELOG.md` (the `[Unreleased]` section, line ~7)

**Interfaces:**
- Consumes: the full change set from Tasks 1–8.
- Produces: nothing.

- [ ] **Step 1: Add Changed / Removed entries under `[Unreleased]`**

```markdown
### Changed
- **Task tracker is now GitHub Issues + Projects v2.** `config.yaml` gains a `github:` section (owner, repo, project number/id, Status field id, nine status option ids, label map) replacing `yougile:`. All fourteen tracker-aware skills now delegate status moves and issue comments to `nacl-tl-core/references/tracker-protocol.md`, which defines each operation as an exact `gh` CLI invocation. Authentication is `gh auth` — NaCl no longer holds a tracker API key. Requires `gh` >= 2.90 with the `project` scope (`gh auth refresh -s project`).
- **`nacl-goal` proof evidence key** `youGile_api_reachable` renamed to `tracker_api_reachable`; `youGile_card_id` in `intake.json` renamed to `issue_number`.

### Removed
- **`yougile-setup/`** CLI tool (427 lines of TypeScript). `gh` handles authentication, project creation, field creation, and labels, so `/nacl-init` drives setup directly. Dropped from the `build-cli` matrix and the bug-report component list.

### Fixed
- **`nacl-goal/checks/reopened-drain.sh`** no longer emits a placeholder proof. It queries the project board for items in the `Reopened` status and reports a real count and reachability.
```

- [ ] **Step 2: Verify the migration note is actionable**

Re-read the Changed entry as an existing user with a populated `yougile:` block. They must be able to tell that (a) their config key changes, (b) they need a new `gh` scope, (c) `/nacl-init` regenerates the config. If any of those is not evident, expand the entry.

- [ ] **Step 3: Commit**

```bash
git add CHANGELOG.md
git commit -m "docs(changelog): record the GitHub Projects tracker migration"
```

---

## Self-Review

**1. Spec coverage.** The decision was "direct replacement, YouGile no longer needed". Every tracked file matching `yougile` outside the stated exclusions is assigned to a task: 14 skills (Tasks 2–3), config template ×2 (Task 1), `tl-protocol.md` (Task 4), `nacl-goal` files (Task 5), `nacl-init` setup + `yougile-setup/` deletion + CI/issue-template/test fixture (Task 4), agents + `.tl` + `analyst-tool` + `tests/fixtures` (Task 6), 29 doc files (Task 7), generated artifacts (Task 8), CHANGELOG (Task 9).

**2. Placeholder scan.** The one place the plan defers to observation rather than asserting is Task 1 Step 2 (the `item-list` JSON path), and it defers *by running a command and pasting the result*, not by saying "TBD". Task 5 Step 3 depends on the same observed path and says so explicitly.

**3. Type consistency.** The verb names (`tracker.set_status`, `tracker.post_message`, `tracker.list_by_status`, `tracker.get_task`, `tracker.get_messages`, `tracker.create_task`) and config keys (`github.owner`, `github.repo`, `github.project_number`, `github.project_id`, `github.status_field_id`, `github.status.<nine keys>`, `github.labels.{task_type,module,source}`, `github.auto_create_bugs`) are defined in Task 1 and used verbatim in Tasks 2, 3, 5, 6. The evidence key `tracker_api_reachable` is defined once in Task 5 Step 1 and emitted in Task 5 Step 4.

**Known risk not resolved by this plan:** the `user_requests` status and the tester role assume non-developer stakeholders file items and post feedback. On GitHub those people need accounts and repo access. That is a process consequence of the migration, not a code gap — flagged here so it is not discovered by a confused client.
