#!/bin/bash
# Update the local private content clone that the code-wiki MCP server and the taxonomy report read.
# Fast-forward only, and only when there are no local edits: never stashes, merges or overwrites anything.
# Writes one line to ~/.cache/code-wiki/private-sync.txt ("OK ..." or "ATTENTION ..."), read by attention.py.
# Paths: the clone is <code-wiki>/private-content, found from this script's real location (symlinks resolved).
# Tests: PRIVATE_CLONE and SYNC_STATE override the paths.
HERE="$(cd "$(dirname "$(realpath "$0")")" && pwd)"; CW="$(cd "$HERE/../../.." && pwd)"
D="${PRIVATE_CLONE:-$CW/private-content}"
S="${SYNC_STATE:-$HOME/.cache/code-wiki/private-sync.txt}"
mkdir -p "$(dirname "$S")"
export GIT_TERMINAL_PROMPT=0
say() { echo "$1 $(date '+%Y-%m-%d %H:%M'): $2" > "$S.tmp" && mv "$S.tmp" "$S"; }
git -C "$D" rev-parse --git-dir >/dev/null 2>&1 || { say ATTENTION "private clone not found"; exit 0; }
git -C "$D" fetch -q origin 2>/dev/null || { say ATTENTION "could not reach GitHub, so the private clone was not updated"; exit 0; }
behind=$(git -C "$D" rev-list --count HEAD..@{u} 2>/dev/null || echo "?"); ahead=$(git -C "$D" rev-list --count @{u}..HEAD 2>/dev/null || echo "?")
edits=$(git -C "$D" status --porcelain | wc -l | tr -d ' ')
if [ "$edits" != 0 ]; then say ATTENTION "$edits uncommitted file(s) in the private clone, $behind commit(s) behind; not updated"; exit 0; fi
if [ "$ahead" != 0 ]; then say ATTENTION "$ahead unpushed commit(s) in the private clone, $behind behind; not updated"; exit 0; fi
[ "$behind" = 0 ] && { say OK "up to date"; exit 0; }
git -C "$D" merge -q --ff-only '@{u}' >/dev/null 2>&1 && say OK "updated by $behind commit(s)" || say ATTENTION "update failed; $behind commit(s) behind"
