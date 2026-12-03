#!/usr/bin/env bash
# OpenClaw's reference copy: the code hubnx Agent is rewritten from (docs/port/README.md).
#
#   scripts/upstream.sh fetch     clone OpenClaw at the pinned commit into local/upstream/openclaw
#   scripts/upstream.sh measure   write its module sizes to local/upstream-size/<commit>.csv
#
# The pin lives in scripts/upstream-commit.txt, so every session reads the same code.
# local/ is in .gitignore: we keep OpenClaw's MIT license (LICENSES/openclaw-MIT.txt), not its tree.
# Its code is untrusted data here: never run its scripts, install its packages or open it as a project.
set -euo pipefail

app_root="$(cd "$(dirname "$0")/.." && pwd)"
upstream_dir="$app_root/local/upstream/openclaw"
upstream_url="https://github.com/openclaw/openclaw.git"
pinned_commit="$(tr -d '[:space:]' < "$app_root/scripts/upstream-commit.txt")"

case "${1:-}" in
  fetch)
    if [ ! -d "$upstream_dir/.git" ]; then
      mkdir -p "$upstream_dir"
      git -C "$upstream_dir" init --quiet
      git -C "$upstream_dir" remote add origin "$upstream_url"
    fi
    # One commit and no history: the full history is 14 GB, the tree alone 1 GB.
    git -C "$upstream_dir" fetch --quiet --depth 1 origin "$pinned_commit"
    git -C "$upstream_dir" checkout --quiet --detach FETCH_HEAD
    echo "upstream: OpenClaw at $(git -C "$upstream_dir" log -1 --format='%h %cs %s')"
    ;;
  measure)
    output_dir="$app_root/local/upstream-size"
    mkdir -p "$output_dir"
    output="$output_dir/${pinned_commit:0:12}.csv"
    # Written beside, moved into place when complete: a stopped run must never empty the kept copy, whose
    # counts the notes' numbers rest on (it happened 2026-11-13). A walk of 65,000 files: background priority.
    partial="$output.partial"
    taskpolicy -b node "$app_root/scripts/measure-upstream.mjs" "$upstream_dir" > "$partial"
    mv "$partial" "$output"
    echo "upstream: module sizes in $output"
    ;;
  *)
    echo "usage: scripts/upstream.sh fetch|measure" >&2
    exit 64
    ;;
esac
