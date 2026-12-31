#!/usr/bin/env bash
# Branch-name guard (docs/agents/git-workflow.md, "Branch naming").
# Usage: check_branch_name.sh <branch-name> [local|publish]
# Options:
#   --op, --operation <local|publish>
#   --local, --create, --publish, --push, --pr
# Reads canonical contributor handles from root AUTHORS (override via AUTHORS_FILE).
# Exits 0 for any branch the lane/operation allows, 1 for a naming bug or publication violation.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
AUTHORS_FILE="${AUTHORS_FILE:-$REPO_ROOT/AUTHORS}"

operation="local"
branch=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --operation=*|--op=*)
      operation="${1#*=}"
      shift
      ;;
    --operation|--op)
      operation="${2:?Missing operation after $1}"
      shift 2
      ;;
    --publish|--push|--pr)
      operation="publish"
      shift
      ;;
    --local|--create)
      operation="local"
      shift
      ;;
    -*)
      echo "::error::Unknown option: $1" >&2
      exit 1
      ;;
    *)
      if [[ -z "$branch" ]]; then
        branch="$1"
      else
        operation="$1"
      fi
      shift
      ;;
  esac
done

if [[ -z "$branch" ]]; then
  echo "Usage: check_branch_name.sh <branch-name> [local|publish]" >&2
  exit 1
fi

case "$operation" in
  local|create|checkout|commit|worktree)
    op_mode="local"
    ;;
  publish|push|pr|remote)
    op_mode="publish"
    ;;
  *)
    echo "::error::Unknown operation '$operation'. Allowed operations: local (create, checkout), publish (push, pr)." >&2
    exit 1
    ;;
esac

# Load canonical contributor handles from root AUTHORS (pure bash).
if [[ ! -f "$AUTHORS_FILE" ]]; then
  echo "::error::AUTHORS file not found at '$AUTHORS_FILE'." >&2
  exit 1
fi

canonical_contributors=()
while IFS= read -r line || [[ -n "$line" ]]; do
  line="${line%$'\r'}"
  line="${line%%#*}"
  line="${line#"${line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"
  if [[ -n "$line" ]]; then
    canonical_contributors+=("$line")
  fi
done < "$AUTHORS_FILE"

if [[ "${#canonical_contributors[@]}" -eq 0 ]]; then
  echo "::error::AUTHORS file '$AUTHORS_FILE' contains no contributor handles." >&2
  exit 1
fi

is_canonical_contributor() {
  local candidate="$1"
  local member
  for member in "${canonical_contributors[@]}"; do
    if [[ "$member" == "$candidate" ]]; then
      return 0
    fi
  done
  return 1
}

# Explicit harness prefix check: no blanket t3 exception exists.
case "$branch" in
  t3/*)
    echo "::error::Branch '$branch': harness prefix 't3/' is not an allowed lane; no blanket t3 exception exists. See docs/agents/git-workflow.md." >&2
    exit 1
    ;;
esac

# Long-lived and lane keywords.
case "$branch" in
  main)
    exit 0
    ;;
  personal/*)
    if [[ "$branch" =~ ^personal/([^/]+)/([a-z0-9]+(-[a-z0-9]+)*)$ ]]; then
      if [[ "$op_mode" == "publish" ]]; then
        echo "::error::Branch '$branch': personal lane is local-only and cannot be published (push/PR). See docs/agents/git-workflow.md." >&2
        exit 1
      fi
      exit 0
    fi
    echo "::error::Branch '$branch': personal branch must be personal/<user>/<topic> with lowercase kebab-case topic. See docs/agents/git-workflow.md." >&2
    exit 1
    ;;
esac

# Placeholder slugs an agent may invent instead of the ticket slug.
bare_slugs='(feature-branch|feature|issue|work|fix|stuff|test)'

check_placeholder_slug() {
  local target_slug="$1"
  if [[ "$target_slug" =~ ^${bare_slugs}$ ]]; then
    echo "::error::Branch '$branch': slug '$target_slug' is a placeholder. Derive the slug from the GitHub issue title per docs/agents/git-workflow.md." >&2
    exit 1
  fi
}

# Scoped: NN-<slug>.
if [[ "$branch" =~ ^([0-9]+)-([a-z0-9]+(-[a-z0-9]+)*)$ ]]; then
  slug="${BASH_REMATCH[2]}"
  check_placeholder_slug "$slug"
  exit 0
fi

# Contributor branch: <username>/NN-<slug>.
if [[ "$branch" =~ ^([^/]+)/([0-9]+)-([a-z0-9]+(-[a-z0-9]+)*)$ ]]; then
  user="${BASH_REMATCH[1]}"
  slug="${BASH_REMATCH[3]}"
  if ! is_canonical_contributor "$user"; then
    joined="$(IFS='|'; echo "${canonical_contributors[*]}")"
    echo "::error::Branch '$branch': contributor '$user' is not listed in AUTHORS (${joined}). See docs/agents/git-workflow.md." >&2
    exit 1
  fi
  check_placeholder_slug "$slug"
  exit 0
fi

echo "::error::Branch '$branch' matches no allowed lane: [0-9]+-<slug>, <username>/[0-9]+-<slug>, personal/<user>/<topic>, main. See docs/agents/git-workflow.md." >&2
exit 1
