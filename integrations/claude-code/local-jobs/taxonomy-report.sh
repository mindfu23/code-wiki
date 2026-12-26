#!/bin/bash
# Daily, report-only taxonomy inference (never --apply). Output: ~/.cache/code-wiki/taxonomy-proposals.txt
# Review it, then run `npm run seed-taxonomy:apply -- --create-stubs` in code-wiki by hand if the proposals look right
# (export SKIP_REPOS from mcp-server/.env first, as below, or skipped repos are processed too).
# CW_NODE_BIN overrides the Node bin folder (hooks run with a minimal PATH).
HERE="$(cd "$(dirname "$(realpath "$0")")" && pwd)"; CW="$(cd "$HERE/../../.." && pwd)"
export PATH="${CW_NODE_BIN:-$HOME/.nvm/versions/node/v22.23.4/bin}:/usr/bin:/bin"
OUT="$HOME/.cache/code-wiki/taxonomy-proposals.txt"; mkdir -p "$(dirname "$OUT")"
"$HERE/private-sync.sh"   # refresh the private clone first; never fatal
cd "$CW" || exit 1
export $(grep -E '^SKIP_REPOS=' "$CW/mcp-server/.env" 2>/dev/null)   # same exclude list as the MCP server
{
  echo "Generated $(date '+%Y-%m-%d %H:%M') (dry run)"
  npx --no-install tsx scripts/seed-taxonomy.ts --create-stubs 2>&1
} > "$OUT.tmp" && mv "$OUT.tmp" "$OUT"
