#!/bin/sh
# Prints the path of the extension zip for one version. Exits 1 unless `pnpm release:extension` wrote
# a readable zip with exactly that name.
#
# The release runs it twice: in `verify`, so that a name that differs stops the release before npm
# has the version, and in `github-release`, for the file it uploads.
#
# Usage: sh .github/scripts/extension-zip.sh <version> [directory]
set -eu

version="${1:?usage: extension-zip.sh <version> [directory]}"
dir="${2:-apps/extension/build}"
zip="$dir/pinmark-extension-$version.zip"

if [ ! -f "$zip" ]; then
  found=""
  for other in "$dir"/*.zip; do
    if [ -e "$other" ]; then found="$found ${other##*/}"; fi
  done
  echo "::error::$zip is missing. 'pnpm release:extension' wrote:${found:- no zip}. The name comes from zip.artifactTemplate in apps/extension/wxt.config.ts and must end in the version of apps/extension/package.json." >&2
  exit 1
fi

if ! unzip -tq "$zip" > /dev/null; then
  echo "::error::$zip is not a readable zip. Run 'pnpm release:extension' again." >&2
  exit 1
fi

printf '%s\n' "$zip"
