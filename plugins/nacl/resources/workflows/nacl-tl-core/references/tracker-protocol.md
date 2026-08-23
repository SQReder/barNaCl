# Tracker Protocol — GitHub Issues + Projects v2

This document is the canonical reference for how `nacl-tl-*` skills talk to
the task tracker. It defines six verbs, backed by `gh` CLI calls against
GitHub Issues and a Projects v2 board; skill-level call sites consume this
document verbatim.

All example JSON below is real output, observed with `gh` against a live
Projects v2 board (`gh project field-list` / `gh project item-list`), not
remembered or invented. `--jq` expressions in this document are written
against the exact shape shown next to them.

## Preconditions

- `gh` >= 2.90, authenticated, and the token carries the `project` scope:

  ```bash
  gh auth refresh -s project
  gh auth status                      # expect 'project' in Token scopes
  ```

- `config.yaml → github` is fully populated (`owner`, `repo`,
  `project_number`, `project_id`, `status_field_id`, all `status.*` and
  `status_names.*` values non-empty).
- If `github.project_id` is empty, the tracker is not configured — see the
  Degradation rule below.

## Verb 1 — `list_by_status(status_key)`

Replaces `get_tasks(columnId)`.

Observed `gh project item-list` output (trimmed):

```text
{
  "items": [
    {
      "content": {
        "body": "...",
        "number": 8,
        "repository": "SQReder/Graphene",
        "title": "Support store as sample filter",
        "type": "Issue",
        "url": "https://github.com/SQReder/Graphene/issues/8"
      },
      "id": "PVTI_lAHOABcwic4A9JzuzgcRauw",
      "repository": "https://github.com/SQReder/Graphene",
      "status": "Done",
      "title": "Support store as sample filter"
    }
  ],
  "totalCount": 2
}
```

`.items[].status` is the Status option's **name** string (e.g. `"Done"`),
not an id. `.items[].content.number` is the issue number. `.items[].id` is
the `PVTI_...` project-item id.

```bash
gh project item-list "$PROJECT_NUMBER" --owner "$OWNER" --limit 500 --format json \
  --jq '[.items[] | select(.status == "<Status option name>") | {number: .content.number, title: .title, itemId: .id}]'
```

`--limit` must bound the board, not the query: Done items accumulate forever,
so a limit that a mature board outgrows silently truncates the result. 500 is
the value used by every `item-list` call in this document — comfortably above
the 200 the `reopened-drain` goal check already uses, and above any board this
methodology produces.

`status_key` (from `config.yaml → github.status.<key>`) is a GitHub Status
option id (a short hex string, e.g. `f75ad846`), not the option name, and
the `--jq select` above needs the **name**. The caller reads it from the
sibling map `config.yaml → github.status_names.<key>` — the display name
`nacl-init` harvested for that same option, in the same `gh project
field-list` pass that harvested the id. No runtime `field-list` call is
needed.

## Verb 2 — `get_task(issue_number)`

Replaces `get_task(id)`.

```bash
gh issue view "$ISSUE" --repo "$REPO" --json number,title,body,labels,state,url
```

## Verb 3 — `get_messages(issue_number)`

Replaces `get_task_messages`.

```bash
gh issue view "$ISSUE" --repo "$REPO" --json comments \
  --jq '.comments[] | {author: .author.login, createdAt: .createdAt, body: .body}'
```

## Verb 4 — `set_status(issue_number, status_key)`

Replaces `update_task(id, columnId)`.

Observed `gh project field-list` output (trimmed to the Status field):

```text
{
  "fields": [
    {
      "id": "PVTSSF_lAHOABcwic4A9Jzuzgw8MBM",
      "name": "Status",
      "options": [
        { "id": "f75ad846", "name": "Todo" },
        { "id": "47fc9ee4", "name": "In Progress" },
        { "id": "98236657", "name": "Done" }
      ],
      "type": "ProjectV2SingleSelectField"
    }
  ],
  "totalCount": 15
}
```

The Status **field** id is a `PVTSSF_...` node id. The Status field's
**option** ids are NOT `PVTSSO_...` node ids — `gh project field-list`
reports them as short hex strings (observed: `f75ad846`, `47fc9ee4`,
`98236657`). `config.yaml → github.status.<key>` stores this short hex
string.

```bash
ITEM_ID=$(gh project item-list "$PROJECT_NUMBER" --owner "$OWNER" --limit 500 --format json \
  --jq ".items[] | select(.content.number == $ISSUE) | .id")
gh project item-edit \
  --id "$ITEM_ID" \
  --project-id "$PROJECT_ID" \
  --field-id "$STATUS_FIELD_ID" \
  --single-select-option-id "$STATUS_OPTION_ID"
```

`$PROJECT_ID`, `$STATUS_FIELD_ID`, and `$STATUS_OPTION_ID` come from
`config.yaml → github.project_id` / `github.status_field_id` /
`github.status.<key>` and are never rediscovered at runtime. Only `$ITEM_ID`
is looked up per call, because it is per-issue.

An empty `$ITEM_ID` from a successful `item-list` call means the issue is not
on the project board — a distinct condition from an API failure. The Retry
rule below fires on a non-zero exit, so this case consumes no retry
attempts: report the issue as not on the board and stop, instead of calling
`gh project item-edit --id ""` three times.

## Verb 5 — `create_task(title, body, labels, status_key)`

Replaces `create_task`.

```bash
URL=$(gh issue create --repo "$REPO" --title "$TITLE" --body-file - --label "$LABELS" <<'BODY'
<issue body>
BODY
)
gh project item-add "$PROJECT_NUMBER" --owner "$OWNER" --url "$URL"
```

followed by Verb 4 (`set_status`) to place the new item in the requested
status.

## Verb 6 — `post_message(issue_number, body)`

Replaces `send_task_message`.

```bash
gh issue comment "$ISSUE" --repo "$REPO" --body-file - <<'BODY'
<message body>
BODY
```

Always use `--body-file -` with a heredoc: the framework posts multi-line
reports containing backticks and `$`, and `--body "..."` mangles them.

## Subtask linking

Replaces `update_task(parentTaskId, subtasks: [...])`.

Append a task list to the parent issue body — GitHub renders `- [ ] #123` as
a tracked sub-item and reports progress on the parent.

```bash
gh issue edit "$PARENT" --repo "$REPO" --body-file - <<'BODY'
<original parent body>

### Subtasks
- [ ] #101
- [ ] #102
BODY
```

GitHub's newer sub-issues API is deliberately **not** used — task lists work
on every plan and need no extra scope.

## ID-resolution helper

Only one id is looked up per call rather than cached in `config.yaml`,
because it is per-issue, not per-project:

- **Item id** (`PVTI_...`) — resolved from `gh project item-list` filtered
  by `.content.number == $ISSUE` (used in Verb 4, and implicitly by any
  verb that edits an existing project item).

Everything else — `project_id`, `status_field_id`, each status option id
(`status.<key>`), and each status option's display name
(`status_names.<key>`) — is resolved once, by `nacl-init`, in a single
`gh project field-list` pass, and stored in `config.yaml → github`. Verbs
never call `gh project field-list` at runtime.

## Retry rule

Every verb retries 3 times on non-zero exit before HALT, matching the
existing `create_task` contract in `nacl-tl-intake` (`nacl-tl-intake/SKILL.md`
Step 6: "Wrap each API call with retry (3 attempts, 2-second back-off between
attempts)"). Other retry-wrapped calls in that same step (subtask linking,
summary posting) specify only the 3-attempt count, without a back-off
figure.

## Degradation rule

If `github.project_id` is empty, the tracker is not configured: every verb
in this document is a no-op, and the caller reports locally instead of
moving the task.
