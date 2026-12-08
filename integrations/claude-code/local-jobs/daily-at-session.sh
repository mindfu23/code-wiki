#!/bin/bash
# SessionStart hook: run the daily code-wiki jobs (private clone sync, then the taxonomy report) at most once a day,
# in the background. Replaces a launchd job: macOS privacy protection (TCC) blocks launchd jobs from reading
# ~/Documents, so their git calls fail with "Operation not permitted". A Claude Code session already has that access.
HERE="$(cd "$(dirname "$(realpath "$0")")" && pwd)"
STAMP="$HOME/.cache/code-wiki/daily-run.date"; today=$(date +%F); mkdir -p "$(dirname "$STAMP")"
[ "$(cat "$STAMP" 2>/dev/null)" = "$today" ] && exit 0
echo "$today" > "$STAMP"
nohup "$HERE/taxonomy-report.sh" </dev/null >/dev/null 2>>"$HOME/.cache/code-wiki/taxonomy-report.err" &
exit 0
