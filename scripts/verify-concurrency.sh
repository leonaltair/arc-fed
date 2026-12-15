#!/usr/bin/env bash
# Prove concurrency cancellation with two real workflow runs on the default branch.
# Requires gh auth login and a repository where l5-concurrency.yml is on main.

set -euo pipefail

WORKFLOW=l5-concurrency.yml
CHANNEL="verify-$(date +%s)-$$"
TITLE="L5 concurrency · ${CHANNEL}"

json_field() { # json field
  node -e 'const data=JSON.parse(require("node:fs").readFileSync(0,"utf8")); process.stdout.write(String(data[process.argv[1]] ?? ""))' "$2" <<<"$1"
}

find_run() { # optional excluded run id
  local excluded="${1:-0}" id
  for _ in $(seq 1 30); do
    id=$(gh run list --workflow "$WORKFLOW" --event workflow_dispatch --branch main --limit 30 \
      --json databaseId,displayTitle \
      --jq "map(select(.displayTitle == \"${TITLE}\" and .databaseId != ${excluded})) | .[0].databaseId // empty")
    if [ -n "$id" ]; then
      printf '%s\n' "$id"
      return 0
    fi
    sleep 2
  done
  echo "::error::could not find dispatched run '${TITLE}'" >&2
  return 1
}

wait_status() { # run-id desired-status
  local id="$1" wanted="$2" status
  for _ in $(seq 1 60); do
    status=$(gh run view "$id" --json status --jq .status)
    if [ "$status" = "$wanted" ]; then return 0; fi
    if [ "$status" = completed ]; then
      echo "::error::run ${id} completed before reaching ${wanted}" >&2
      return 1
    fi
    sleep 2
  done
  echo "::error::timed out waiting for run ${id} to become ${wanted}" >&2
  return 1
}

wait_completed() { # run-id
  local id="$1" status
  for _ in $(seq 1 90); do
    status=$(gh run view "$id" --json status --jq .status)
    if [ "$status" = completed ]; then return 0; fi
    sleep 2
  done
  echo "::error::timed out waiting for run ${id}" >&2
  return 1
}

echo "Dispatching first run in ${TITLE}"
gh workflow run "$WORKFLOW" --ref main -f channel="$CHANNEL" -f hold_seconds=90
FIRST=$(find_run)
wait_status "$FIRST" in_progress

echo "Dispatching replacement; first run is ${FIRST}"
gh workflow run "$WORKFLOW" --ref main -f channel="$CHANNEL" -f hold_seconds=1
SECOND=$(find_run "$FIRST")
wait_completed "$FIRST"
wait_completed "$SECOND"

FIRST_JSON=$(gh run view "$FIRST" --json conclusion,url)
SECOND_JSON=$(gh run view "$SECOND" --json conclusion,url)
FIRST_CONCLUSION=$(json_field "$FIRST_JSON" conclusion)
SECOND_CONCLUSION=$(json_field "$SECOND_JSON" conclusion)

if [ "$FIRST_CONCLUSION" != cancelled ] || [ "$SECOND_CONCLUSION" != success ]; then
  echo "::error::expected old=cancelled and new=success, got old=${FIRST_CONCLUSION}, new=${SECOND_CONCLUSION}"
  exit 1
fi

printf '\nPASS: L5-09 old run was cancelled; L5-09b replacement succeeded.\n'
printf 'old (cancelled): %s\n' "$(json_field "$FIRST_JSON" url)"
printf 'new (success):   %s\n' "$(json_field "$SECOND_JSON" url)"
