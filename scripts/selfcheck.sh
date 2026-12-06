#!/usr/bin/env bash
# Grades this repository with agent-ready and fails below grade A.
#
# The release tarball is pinned by SHA-256: it is downloaded, checked, and only then run, so a
# replaced release asset can't run here. To upgrade, change VERSION and SHA256 together; get the
# new hash with `curl -fsSL <url> | sha256sum`.
set -euo pipefail

VERSION=0.1.0
SHA256=39aa15ed33ba028d31f200dfea65f2df444b55f57e6589ed6b0d0badac520a6e
URL="https://github.com/thepolytheist/agent-ready/releases/download/v${VERSION}/agent-ready-${VERSION}.tgz"

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
tarball="$dir/agent-ready-${VERSION}.tgz"
curl -fsSL --retry 3 -o "$tarball" "$URL"

if command -v sha256sum >/dev/null; then
	actual=$(sha256sum "$tarball" | cut -d' ' -f1)
else
	actual=$(shasum -a 256 "$tarball" | cut -d' ' -f1)
fi
if [ "$actual" != "$SHA256" ]; then
	echo "selfcheck: agent-ready ${VERSION} tarball has SHA-256 ${actual}, expected ${SHA256}; refusing to run it" >&2
	exit 1
fi

pnpm dlx "file:${tarball}" --min-grade A "$@"
