#!/usr/bin/env python3
"""Run a Claude Code hook script and say so when it breaks, instead of failing silently.

  run_hook.py <HookEventName> <script.py>      (the hook's JSON payload arrives on stdin)

Healthy hook: its output passes through unchanged. If the script is missing, crashes, times out or exits
non-zero, the user sees a warning (systemMessage), Claude is told (additionalContext), and the details go to
the error log. Always exits 0, so a broken hook never blocks a prompt or a tool call.
Each broken hook warns once per session; every failure is logged.

Environment: CLAUDE_HOOK_ERROR_DIR (default ~/.cache/claude-hook-errors), CLAUDE_HOOK_TIMEOUT (seconds,
default 4; keep it below the "timeout" in settings.json, or Claude Code stops this wrapper first).
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path


def run(script: Path, payload: str) -> tuple[str, str, str]:
    """Return (stdout, problem, details). An empty problem means the hook is healthy."""
    if not script.is_file():
        return "", "script is missing", str(script)
    limit = float(os.environ.get("CLAUDE_HOOK_TIMEOUT", "4"))
    try:
        r = subprocess.run([sys.executable, str(script)], input=payload, capture_output=True,
                           encoding="utf-8", errors="replace", timeout=limit)
    except subprocess.TimeoutExpired:
        return "", f"timed out after {limit:g}s", ""
    if r.returncode == 0:
        return r.stdout, "", ""
    lines = r.stderr.strip().splitlines()
    return r.stdout, (lines[-1][:200] if lines else f"exit status {r.returncode}"), r.stderr[-4000:]


def first_this_session(folder: Path, session: str, name: str) -> bool:
    safe = re.sub(r"[^A-Za-z0-9_-]", "", session)[:64] or "nosession"
    try:
        (folder / "warned").mkdir(parents=True, exist_ok=True)
        (folder / "warned" / f"{safe}.{name}").touch(exist_ok=False)
    except FileExistsError:
        return False
    except OSError:
        pass  # cannot remember: warn again rather than stay quiet
    return True


def context_of(stdout: str) -> str:
    """Whatever the hook managed to say before it failed."""
    try:
        return json.loads(stdout)["hookSpecificOutput"]["additionalContext"]
    except (ValueError, KeyError, TypeError):
        return stdout.strip()


def main() -> int:
    event, script = sys.argv[1], Path(sys.argv[2]).expanduser()
    payload = sys.stdin.read()
    stdout, problem, details = run(script, payload)
    if not problem:
        sys.stdout.write(stdout)
        return 0

    folder = Path(os.environ.get("CLAUDE_HOOK_ERROR_DIR", "~/.cache/claude-hook-errors")).expanduser()
    log = folder / "errors.log"
    try:
        folder.mkdir(parents=True, exist_ok=True)
        with open(log, "a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} {event} {script}: {problem}\n{details}\n")
    except OSError:
        pass
    try:
        session = str(json.loads(payload).get("session_id") or "")
    except (ValueError, AttributeError):
        session = ""

    context, out = context_of(stdout), {}
    if first_this_session(folder, session, script.name):
        warning = f"Hook {script.parent.name}/{script.name} is broken, so its checks are not running: {problem} (log: {log})"
        out["systemMessage"] = warning
        context = "\n".join(p for p in (context, warning + ". Tell the user once.") if p)
    if context:
        out["hookSpecificOutput"] = {"hookEventName": event, "additionalContext": context}
    if out:
        print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
