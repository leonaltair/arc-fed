#!/usr/bin/env bash
# scripts/lib/assert.sh — shared assertion helpers for the orchestration suite.
#
# Contract:
#   * bash 3.2 compatible (macOS runners still ship /bin/bash 3.2).
#   * never calls `set -e`; failures accumulate so one step can report every case.
#   * caller pattern:
#         . scripts/lib/assert.sh
#         suite_header "L1 · contexts"
#         assert_eq L1-03 workflow_dispatch "$EV"
#         assert_finish          # returns 1 when any assertion failed
#   * every assertion appends a markdown row to $GITHUB_STEP_SUMMARY and emits an
#     ::error:: annotation on failure, so the job summary is the single report.
#
# `record` rows are informational: they pin down behavior that the community
# disagrees on (or that depends on the runner image). Once a `record` result is
# stable across a few runs, promote it to a strict assertion.

if [ "${ASSERT_LIB_LOADED:-0}" = "1" ]; then
  return 0 2>/dev/null || exit 0
fi
ASSERT_LIB_LOADED=1

ASSERT_PASS="${ASSERT_PASS:-0}"
ASSERT_FAIL="${ASSERT_FAIL:-0}"
ASSERT_SUMMARY="${GITHUB_STEP_SUMMARY:-}"

# Collapse whitespace/newlines and escape pipes so the value survives a markdown table cell.
_assert_cell() {
  printf '%s' "${1:-}" | tr '\n\r\t' '   ' | sed -e 's/|/\\|/g' | cut -c1-160
}

_assert_emit() { # id expected actual status [note]
  local id="$1" expected="$2" actual="$3" status="$4" note="${5:-}"
  printf '[%s][%s] expected=<%s> actual=<%s>%s\n' \
    "$id" "$status" "$expected" "$actual" "${note:+ note=<$note>}"
  if [ -n "$ASSERT_SUMMARY" ] && [ -e "$ASSERT_SUMMARY" ]; then
    printf '| `%s` | %s | %s | %s |\n' \
      "$id" "$(_assert_cell "$expected")" "$(_assert_cell "$actual")" "$status" \
      >> "$ASSERT_SUMMARY"
  fi
}

suite_header() { # title
  local title="$1"
  if [ -n "$ASSERT_SUMMARY" ] && [ -e "$ASSERT_SUMMARY" ]; then
    {
      printf '\n### %s\n\n' "$title"
      printf '| 用例 | 期望 | 实际 | 结果 |\n'
      printf '| --- | --- | --- | --- |\n'
    } >> "$ASSERT_SUMMARY"
  fi
}

assert_eq() { # id expected actual [note]
  if [ "${2:-}" = "${3:-}" ]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    _assert_emit "$1" "${2:-}" "${3:-}" PASS "${4:-}"
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    _assert_emit "$1" "${2:-}" "${3:-}" "**FAIL**" "${4:-}"
    echo "::error title=$1::expected '${2:-}' got '${3:-}'"
  fi
}

assert_ne() { # id unexpected actual [note]
  if [ "${2:-}" != "${3:-}" ]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    _assert_emit "$1" "!=${2:-}" "${3:-}" PASS "${4:-}"
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    _assert_emit "$1" "!=${2:-}" "${3:-}" "**FAIL**" "${4:-}"
    echo "::error title=$1::value must not be '${2:-}'"
  fi
}

assert_true() { # id value [note]
  assert_eq "${1:-}" true "${2:-}" "${3:-}"
}

assert_false() { # id value [note]
  assert_eq "${1:-}" false "${2:-}" "${3:-}"
}

assert_empty() { # id value [note]
  if [ -z "${2:-}" ]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    _assert_emit "$1" "<empty>" "<empty>" PASS "${3:-}"
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    _assert_emit "$1" "<empty>" "${2:-}" "**FAIL**" "${3:-}"
    echo "::error title=$1::expected empty value"
  fi
}

assert_nonempty() { # id value [note]
  if [ -n "${2:-}" ]; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    _assert_emit "$1" "<non-empty>" "${2:-}" PASS "${3:-}"
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    _assert_emit "$1" "<non-empty>" "<empty>" "**FAIL**" "${3:-}"
    echo "::error title=$1::expected a non-empty value"
  fi
}

assert_contains() { # id haystack needle [note]
  local needle="${3:-}"
  if [ -z "$needle" ]; then
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    _assert_emit "$1" "contains:<empty needle>" "${2:-}" "**FAIL**" "${4:-}"
    echo "::error title=$1::empty needle"
    return 0
  fi
  case "${2:-}" in
    *"$needle"*)
      ASSERT_PASS=$((ASSERT_PASS + 1))
      _assert_emit "$1" "contains:${needle}" "hit" PASS "${4:-}"
      ;;
    *)
      ASSERT_FAIL=$((ASSERT_FAIL + 1))
      _assert_emit "$1" "contains:${needle}" "${2:-}" "**FAIL**" "${4:-}"
      echo "::error title=$1::value does not contain '${needle}'"
      ;;
  esac
}

assert_not_contains() { # id haystack needle [note]
  local needle="${3:-}"
  case "${2:-}" in
    *"$needle"*)
      ASSERT_FAIL=$((ASSERT_FAIL + 1))
      _assert_emit "$1" "not-contains:${needle}" "${2:-}" "**FAIL**" "${4:-}"
      echo "::error title=$1::value unexpectedly contains '${needle}'"
      ;;
    *)
      ASSERT_PASS=$((ASSERT_PASS + 1))
      _assert_emit "$1" "not-contains:${needle}" "clean" PASS "${4:-}"
      ;;
  esac
}

assert_match() { # id regex value [note]
  if printf '%s\n' "${3:-}" | grep -Eq "${2:-}"; then
    ASSERT_PASS=$((ASSERT_PASS + 1))
    _assert_emit "$1" "match:${2:-}" "${3:-}" PASS "${4:-}"
  else
    ASSERT_FAIL=$((ASSERT_FAIL + 1))
    _assert_emit "$1" "match:${2:-}" "${3:-}" "**FAIL**" "${4:-}"
    echo "::error title=$1::value does not match /${2:-}/"
  fi
}

# Informational: never fails the step, but lands in the summary table.
record() { # id expected actual [note]
  _assert_emit "${1:-}" "观测" "${3:-}" "INFO" "${4:-}"
}

assert_finish() { # [title]
  local total=$((ASSERT_PASS + ASSERT_FAIL))
  printf '\n== %s == pass=%d fail=%d total=%d\n' \
    "${1:-assertions}" "$ASSERT_PASS" "$ASSERT_FAIL" "$total"
  if [ -n "$ASSERT_SUMMARY" ] && [ -e "$ASSERT_SUMMARY" ]; then
    printf '\n**合计**：pass=%d fail=%d total=%d\n' \
      "$ASSERT_PASS" "$ASSERT_FAIL" "$total" >> "$ASSERT_SUMMARY"
  fi
  if [ "$ASSERT_FAIL" -gt 0 ]; then
    echo "::error title=assertions::${ASSERT_FAIL} of ${total} assertions failed"
    return 1
  fi
  return 0
}
