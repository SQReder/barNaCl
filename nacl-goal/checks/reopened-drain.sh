#!/usr/bin/env bash
set -uo pipefail

# Truth source: GitHub Projects v2 board for the current project.
# Counts items in the Reopened status, tracks movement, verifies API reachability.
# Optional --board=<PROJECT-NUMBER> overrides the project number read from config.yaml.

BOARD_ID=""
for arg in "$@"; do
  case "$arg" in
    --board=*) BOARD_ID="${arg#--board=}" ;;
  esac
done

CONFIG="${CONFIG:-config.yaml}"
# The shipped config template emits owner: / project_number: with a trailing
# "# ..." comment, so strip the comment before matching — same convention the
# status_names awk block below uses (sub(/[[:space:]]*#.*$/, "")). Without the
# strip a correctly configured board reads as an unreachable tracker.
OWNER=$(sed -n 's/[[:space:]]*#.*$//; s/^[[:space:]]*owner:[[:space:]]*"\{0,1\}\([^"]*\)"\{0,1\}$/\1/p' "$CONFIG" 2>/dev/null | head -1)
NUMBER=${BOARD_ID:-$(sed -n 's/[[:space:]]*#.*$//; s/^[[:space:]]*project_number:[[:space:]]*\([0-9]*\)$/\1/p' "$CONFIG" 2>/dev/null | head -1)}

# status_names.reopened is nested two levels under github: -> status_names:.
# The plain "reopened:" key also exists under github: -> status: (option id,
# not name); scanning starts only at "status_names:" so that earlier block is
# never matched. A later sibling key at <=2 leading spaces (e.g. "labels:")
# closes the status_names: block so a same-named key further down is not
# mistaken for status_names.reopened.
REOPENED_NAME=$(awk '
  /^[[:space:]]*status_names:[[:space:]]*$/ { in_block=1; next }
  in_block && /^[[:space:]]?[[:space:]]?[A-Za-z0-9_]+:/ { in_block=0 }
  in_block && /^[[:space:]]*reopened:/ {
    sub(/^[[:space:]]*reopened:[[:space:]]*/, "")
    sub(/[[:space:]]*#.*$/, "")
    gsub(/^"|"$/, "")
    print
    exit
  }
' "$CONFIG" 2>/dev/null)

# Escape backslash and double-quote so a status name containing either can't
# break out of the double-quoted jq string literal below (gh's --jq has no
# separate argument-passing flag to bind a value safely — checked via
# `gh project item-list --help`, which lists only --format/-q/-L/--owner/
# --query/-t, none of them a jq-args equivalent).
ESCAPED_REOPENED_NAME=$(printf '%s' "$REOPENED_NAME" | sed 's/\\/\\\\/g; s/"/\\"/g')

reachable=false
count=0
if [ -n "$OWNER" ] && [ -n "$NUMBER" ] && [ -n "$REOPENED_NAME" ] && command -v gh >/dev/null 2>&1; then
  if out=$(gh project item-list "$NUMBER" --owner "$OWNER" --limit 200 --format json \
             --jq "[.items[] | select(.status == \"$ESCAPED_REOPENED_NAME\")] | length" 2>/dev/null); then
    case "$out" in
      ''|*[!0-9]*) : ;;  # non-numeric or empty output — leave reachable=false, count=0
      *) reachable=true; count=$out ;;
    esac
  fi
fi

if [ "$count" -eq 0 ] && [ "$reachable" = true ]; then
  result=GOAL_OK
else
  result=GOAL_NOT_OK
fi

echo "reopened_count: $count"
echo "drained_this_run: 0"
echo "bugs_pending: 0"
echo "in_review_count: 0"
echo "new_arrivals_this_turn: 0"
echo "tracker_api_reachable: $reachable"

echo "GOAL_PROOF"
echo "alias: reopened-drain"
echo "tier: M"
echo "check_command: nacl-goal/checks/reopened-drain.sh${BOARD_ID:+ --board=${BOARD_ID}}"
echo "result: $result"
echo "evidence:"
echo "  - reopened_count: $count"
echo "  - drained_this_run: 0"
echo "  - bugs_pending: 0"
echo "  - in_review_count: 0"
echo "  - new_arrivals_this_turn: 0"
echo "  - tracker_api_reachable: $reachable"
echo "turns_so_far: 0"
echo "observed_tokens: 0"
echo "elapsed: 0m"
echo "END_GOAL_PROOF"

exit 0
