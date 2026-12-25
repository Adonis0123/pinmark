#!/bin/sh
# Prints the section of CHANGELOG.md for one version: the lines below "## <version> ..." up to the
# next "## " heading. Exits 1 when the section is missing or empty, so that a release never goes out
# without notes.
#
# Usage: sh .github/scripts/changelog-section.sh <version> [file]
set -eu

version="${1:?usage: changelog-section.sh <version> [file]}"
file="${2:-CHANGELOG.md}"

# The version is compared as a string, so the dots in it are not wildcards. "## [1.2.3]" and
# "## v1.2.3" count as the same heading.
notes="$(awk -v v="$version" '
  /^## / {
    if (found) exit
    h = $2
    sub(/^\[/, "", h); sub(/\].*$/, "", h); sub(/^v/, "", h)
    if (h == v) found = 1
    next
  }
  found && (started || NF) { started = 1; print }
' "$file")"

if ! printf '%s' "$notes" | grep -q '[^[:space:]]'; then
  echo "::error file=$file::$file has no section \"## $version\". Add one, then tag again." >&2
  exit 1
fi

printf '%s\n' "$notes"
