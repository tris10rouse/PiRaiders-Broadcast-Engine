#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
base=${1:-origin/master}
if ! ancestor=$(git merge-base "$base" HEAD 2>/dev/null); then
  echo "Comment lint unavailable without a merge base for $base. Continuing full checks." >&2
  exit 0
fi
if [[ ! -f .github/comment-lint/node_modules/acorn/package.json ]]; then
  npm ci --prefix .github/comment-lint --ignore-scripts --no-audit --no-fund
fi
node .github/comment-lint/check.cjs "$ancestor"
