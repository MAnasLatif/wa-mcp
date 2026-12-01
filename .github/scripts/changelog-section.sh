#!/usr/bin/env bash
# Prints the part of CHANGELOG.md for one version, and fails when there is none.
set -euo pipefail
version="${1:?Give a version, such as 0.2.0}"
section="$(awk -v heading="## [${version}]" '
  index($0, heading) == 1 { inside = 1; next }
  /^## \[/ || /^\[[^]]+\]: / { inside = 0 }
  inside
' "${2:-CHANGELOG.md}")"
if [ -z "${section//[[:space:]]/}" ]; then
  echo "CHANGELOG.md has no section for ${version}." >&2
  exit 1
fi
printf '%s\n' "$section"
