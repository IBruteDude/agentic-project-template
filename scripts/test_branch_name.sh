#!/usr/bin/env bash
# Direct executable test runner for scripts/check_branch_name.sh
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VALIDATOR="$SCRIPT_DIR/check_branch_name.sh"

passed=0
failed=0

assert_exit() {
  local expected_exit="$1"
  local desc="$2"
  shift 2
  local actual_exit=0
  "$VALIDATOR" "$@" >/dev/null 2>&1 || actual_exit=$?
  if [[ "$actual_exit" -eq "$expected_exit" ]]; then
    passed=$((passed + 1))
  else
    echo "FAIL: $desc (expected exit $expected_exit, got $actual_exit) -> $*" >&2
    failed=$((failed + 1))
  fi
}

echo "Running branch name guard tests..."

# 1. Historical placeholder rejection (must fail with exit 1)
assert_exit 1 "Reject 31-feature-branch" 31-feature-branch
assert_exit 1 "Reject 31-feature" 31-feature
assert_exit 1 "Reject 31-issue" 31-issue
assert_exit 1 "Reject 31-work" 31-work
assert_exit 1 "Reject 31-fix" 31-fix
assert_exit 1 "Reject 31-stuff" 31-stuff
assert_exit 1 "Reject 31-test" 31-test
assert_exit 1 "Reject IBruteDude/31-feature-branch" IBruteDude/31-feature-branch
assert_exit 1 "Reject Yasser0Hamoda/31-test" Yasser0Hamoda/31-test
assert_exit 1 "Reject mennawageh/14-fix" mennawageh/14-fix

# 2. Legitimate multiword slugs including ones ending in placeholder-resembling words (must pass)
assert_exit 0 "Accept 31-adopt-rozaparty-workflow-rails" 31-adopt-rozaparty-workflow-rails
assert_exit 0 "Accept 31-add-unit-test" 31-add-unit-test
assert_exit 0 "Accept 42-repair-acceptance-gaps-fix" 42-repair-acceptance-gaps-fix
assert_exit 0 "Accept 10-passive-recon-work" 10-passive-recon-work
assert_exit 0 "Accept 06-passive-recon-legal" 06-passive-recon-legal

# 3. Canonical contributor roster from root AUTHORS (read dynamically; unknown/wrong-case rejected)
AUTHORS_PATH="$SCRIPT_DIR/../AUTHORS"
roster=()
while IFS= read -r line || [[ -n "$line" ]]; do
  line="${line%$'\r'}"
  line="${line%%#*}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  if [[ -n "$line" ]]; then
    roster+=("$line")
  fi
done < "$AUTHORS_PATH"

if [[ "${#roster[@]}" -gt 0 ]]; then
  passed=$((passed + 1))
else
  echo "FAIL: Root AUTHORS must list at least one contributor handle" >&2
  failed=$((failed + 1))
fi

for member in "${roster[@]}"; do
  assert_exit 0 "Accept ${member}/31-adopt-workflow-rails (local)" "${member}/31-adopt-workflow-rails" local
  assert_exit 0 "Accept ${member}/31-adopt-workflow-rails (publish)" "${member}/31-adopt-workflow-rails" publish
done
assert_exit 1 "Reject unrecognized contributor" "unknown-dev/31-adopt-workflow-rails"
assert_exit 1 "Reject wrong-case contributor handle" "ibrutedude/31-adopt-workflow-rails"

# 4. Personal lane: valid locally (exit 0), refused for publication (exit 1)
personal_branches=(
  "personal/IBruteDude/recon-notes"
  "personal/mennawageh/31-workflow-check"
  "personal/malak-158/pdpl-deletion-spike"
)

for b in "${personal_branches[@]}"; do
  assert_exit 0 "Accept local personal $b (default)" "$b"
  assert_exit 0 "Accept local personal $b (local)" "$b" local
  assert_exit 0 "Accept local personal $b (--local)" --local "$b"
  assert_exit 1 "Refuse publish personal $b" "$b" publish
  assert_exit 1 "Refuse push personal $b" "$b" push
  assert_exit 1 "Refuse pr personal $b" "$b" pr
  assert_exit 1 "Refuse --publish personal $b" --publish "$b"
done

# 5. Long-lived lane (exit 0)
assert_exit 0 "Accept main (local)" main local
assert_exit 0 "Accept main (publish)" main publish

# 6. Invalid/retired lanes, issue-numberless prototype/*, and no blanket t3 exception (exit 1)
assert_exit 1 "Reject retired production (local)" production local
assert_exit 1 "Reject retired production (publish)" production publish
assert_exit 1 "Reject prototype/recon-aggregation (local)" prototype/recon-aggregation local
assert_exit 1 "Reject prototype/recon-aggregation (publish)" prototype/recon-aggregation publish
assert_exit 1 "Reject t3/validate-branch-slugs (local)" t3/validate-branch-slugs local
assert_exit 1 "Reject t3/validate-branch-slugs (publish)" t3/validate-branch-slugs publish
assert_exit 1 "Reject t3/31-adopt-rozaparty-workflow-rails" t3/31-adopt-rozaparty-workflow-rails
assert_exit 1 "Reject unknown-lane-branch" unknown-lane-branch
assert_exit 1 "Reject prototype/Bad_Topic" prototype/Bad_Topic
assert_exit 1 "Reject personal/IBruteDude/Invalid_Topic" personal/IBruteDude/Invalid_Topic
assert_exit 1 "Reject missing topic in personal" personal/IBruteDude

# 7. AUTHORS_FILE error handling (missing or comment-only AUTHORS fails loud)
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT

printf '# only comments\n\n   # indented comment\n' > "$tmp_dir/empty-authors"
actual_exit=0
AUTHORS_FILE="$tmp_dir/empty-authors" "$VALIDATOR" main >/dev/null 2>&1 || actual_exit=$?
if [[ "$actual_exit" -eq 1 ]]; then
  passed=$((passed + 1))
else
  echo "FAIL: Reject empty AUTHORS file (expected exit 1, got $actual_exit)" >&2
  failed=$((failed + 1))
fi

actual_exit=0
AUTHORS_FILE="$tmp_dir/does-not-exist" "$VALIDATOR" main >/dev/null 2>&1 || actual_exit=$?
if [[ "$actual_exit" -eq 1 ]]; then
  passed=$((passed + 1))
else
  echo "FAIL: Reject missing AUTHORS file (expected exit 1, got $actual_exit)" >&2
  failed=$((failed + 1))
fi

printf '# custom roster\r\n  alice-1  # inline comment\r\n' > "$tmp_dir/custom-authors"
actual_exit=0
AUTHORS_FILE="$tmp_dir/custom-authors" "$VALIDATOR" "alice-1/99-custom-roster" publish >/dev/null 2>&1 || actual_exit=$?
if [[ "$actual_exit" -eq 0 ]]; then
  passed=$((passed + 1))
else
  echo "FAIL: Accept CRLF and inline-comment AUTHORS entry (expected exit 0, got $actual_exit)" >&2
  failed=$((failed + 1))
fi

echo "Results: $passed passed, $failed failed."
if [[ "$failed" -gt 0 ]]; then
  exit 1
fi
