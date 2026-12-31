#!/usr/bin/env python3
"""Claude Code UserPromptSubmit hook: point the model at relevant notes before it starts.

Scores each note in the configured knowledge directories against the prompt and, when a
note clears the threshold, injects up to three one-line pointers ("read this first").
It injects pointers, not content, so the cost stays at roughly 60 tokens per hit.

Configuration (environment, e.g. the `env` block of your Claude Code settings):
  CODE_WIKI_KNOWLEDGE_DIRS   directories of markdown notes, separated by ':' or ','.
                             `~` is expanded. Unset or empty -> the hook does nothing.
  CODE_WIKI_RECALL_MIN_SCORE optional score threshold. Default scales with the number of
                             notes (about 9 at 300 notes); calibrate with --query.
  CODE_WIKI_RECALL_LOG       optional JSONL hit log path, or "off".
  CODE_WIKI_ACTION_RULES     rules file (default ~/.config/code-wiki/action-rules.json); its optional
                             "prompt_hints" list [{"pattern": regex, "message": text}] adds a one-line
                             routing hint when the prompt matches (e.g. send cross-project questions
                             to a specific tool). Works even when no knowledge dirs are configured.
                             Default: ~/.cache/code-wiki/recall-hits-<host>.jsonl
                             Its optional "common_words" list names words that appear in most of your
                             prompts (your own folder names, "push", ...); they are ignored when scoring.

Prompts that the client generates (task notifications, slash-command wrappers, continuation
summaries) are skipped, and editor preambles are removed before scoring. Each note is shown at
most once per session, and again after 24 hours in a long one (literal symptom matches always show).

A note is any `*.md` file with YAML-style frontmatter. Fields used: `name`,
`description`, optional `symptoms` (literal error strings, as an inline list or a
block list). Files whose stem is all upper case (index files such as INDEX.md) are skipped.

Fail-safe: any error, missing configuration or slow filesystem results in no output and
exit status 0, so the prompt is never blocked.

CLI for testing:  recall_hint.py --query "text"   (prints the scored hits)
"""
from __future__ import annotations

import json
import math
import os
import re
import socket
import sys
import time
from pathlib import Path

MAX_HITS = 3
RELATIVE_CUTOFF = 0.6  # later hits must score at least this fraction of the top hit
DESC_CHARS = 150
MIN_PROMPT_CHARS = 15
MAX_PROMPT_CHARS = 6000
REPEAT_AFTER_S = 24 * 3600  # a note already shown in this session stays quiet for this long

# Text the client writes, not the user: nothing in it is a question to look up.
GENERATED_PROMPT = re.compile(
    r"\s*(<task-notification|<agent-message|\[SYSTEM NOTIFICATION|\[Subagent hand-back\]|<command-(message|name)|<local-command-|\[Request interrupted"
    r"|This session is being continued from|Another Claude session sent)")
PREAMBLE = re.compile(
    r"<(ide_opened_file|ide_selection|system-reminder|local-command-caveat|local-command-stdout)>.*?</\1>"
    r"|\[Image[^\]]*\]", re.S)

STOPWORDS = set("""
about above after again against all also always among another any anything are around because been
before being below between both but can cannot could did does doing done down during each either
else even every few find first from further get gets getting give going good had has have having
here how however into its itself just keep know last later least less like look looks made make
many may maybe might more most much must need needs never new next not now off once one only other
our out over own please quite rather really right same see seem seems should show since some
something still such sure take than that the their them then there these they thing things this
those though through thus too try trying under until upon use used uses using very want wants was
way well were what when where whether which while who whom why will with within without would yes
yet you your able added adding also across already another back based best better both came come
does done else ever fine found gave given goes gone great half help here high hold idea into just
keep kind left line long lots main mean meant mind mine move name near note okay open part past
plan point read real said says seen self sent sets side sort start stay step stop sure tell tells
test than them time told took turn type uses view want week went whole wide work works year
file files code app apps project projects issue issues problem problems error errors work working
update updates updated change changes changed version versions local standard keys current status level
place green form account missing needed source general reference category tools patterns learned
stopped testing additions unique option options feature features summary information details
""".split())

TOKEN_RE = re.compile(r"[a-z0-9][a-z0-9._+-]*[a-z0-9]|[a-z0-9]")


def tokens(text: str) -> set[str]:
    out = set()
    for raw in TOKEN_RE.findall(text.lower()):
        for t in {raw, *re.split(r"[._+-]", raw)}:
            if not t or t in STOPWORDS:
                continue
            has_digit = any(c.isdigit() for c in t)
            if t.isdigit() and len(t) < 3:
                continue
            if len(t) >= 4 or (has_digit and len(t) >= 3):
                out.add(t)
    return out


def clean_prompt(prompt: str) -> str:
    """The user's own words: "" for generated prompts, otherwise the text without preambles."""
    return "" if GENERATED_PROMPT.match(prompt) else PREAMBLE.sub(" ", prompt).strip()


def rules_config() -> dict:
    path = Path(os.path.expanduser(os.environ.get("CODE_WIKI_ACTION_RULES", "~/.config/code-wiki/action-rules.json")))
    try:
        data = json.loads(path.read_text())
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def common_words() -> set[str]:
    words = rules_config().get("common_words")
    return {str(w).lower() for w in words} if isinstance(words, list) else set()


def parse_frontmatter(text: str) -> dict:
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end == -1:
        return {}
    meta: dict = {}
    key = None
    for line in text[3:end].splitlines():
        m = re.match(r"^([A-Za-z_][\w-]*):\s*(.*)$", line)
        if m:
            key, val = m.group(1), m.group(2).strip()
            if val.startswith("[") and val.endswith("]"):
                meta[key] = [v.strip().strip("'\"") for v in val[1:-1].split(",") if v.strip()]
            else:
                meta[key] = val.strip("'\"")
        elif key and re.match(r"^\s+-\s+", line):
            item = re.sub(r"^\s+-\s+", "", line).strip().strip("'\"")
            if not isinstance(meta.get(key), list):
                meta[key] = []
            meta[key].append(item)
    return meta


def knowledge_dirs() -> list[Path]:
    raw = os.environ.get("CODE_WIKI_KNOWLEDGE_DIRS", "")
    dirs = []
    for part in re.split(r"[:,]", raw):
        part = part.strip()
        if part:
            p = Path(os.path.expanduser(os.path.expandvars(part)))
            if p.is_dir():
                dirs.append(p)
    return dirs


def load_notes(dirs: list[Path]) -> list[dict]:
    notes = []
    for d in dirs:
        for f in sorted(d.glob("*.md")):
            if f.stem.upper() == f.stem:  # INDEX.md, MEMORY.md, ARCHIVE.md, README.md
                continue
            try:
                head = f.read_text(encoding="utf-8", errors="replace")[:4000]
            except OSError:
                continue
            meta = parse_frontmatter(head)
            desc = str(meta.get("description") or "")
            if not desc:
                body = head.split("\n---", 2)[-1] if head.startswith("---") else head
                desc = " ".join(body.split())[:200]
            symptoms = meta.get("symptoms") or []
            if isinstance(symptoms, str):
                symptoms = [symptoms]
            stem_words = f.stem.replace("_", " ").replace("-", " ")
            name = str(meta.get("name") or "")
            notes.append({
                "verified": str(meta.get("verified") or ""),
                "path": str(f),
                "file": f.name,
                "desc": desc,
                "symptoms": [s for s in symptoms if s],
                # Filename and name words count double: they are the most deliberate labels.
                "tokens": tokens(f"{stem_words} {stem_words} {name} {desc} {' '.join(symptoms)}"),
                "name_tokens": tokens(f"{stem_words} {name}"),
            })
    return notes


def score(prompt: str, notes: list[dict]) -> list[tuple[float, dict, list[str]]]:
    p_tokens = tokens(prompt) - common_words()
    if not notes:
        return []
    n = len(notes)
    df: dict[str, int] = {}
    for note in notes:
        for t in note["tokens"]:
            df[t] = df.get(t, 0) + 1
    p_lower = prompt.lower()
    scored = []
    for note in notes:
        matched = sorted(p_tokens & note["tokens"])
        s = 0.0
        for t in matched:
            idf = math.log((n + 1) / (df[t] + 0.5))
            s += idf * (1.5 if t in note["name_tokens"] else 1.0)
        sym = [x for x in note["symptoms"] if len(x) >= 4 and x.lower() in p_lower]
        s += 12.0 * len(sym)
        if len(matched) >= 2 or sym:
            scored.append((round(s, 2), note, matched + [f'"{x}"' for x in sym]))
    scored.sort(key=lambda x: -x[0])
    return scored


def log_hits(prompt: str, hits, elapsed_ms: float) -> None:
    dest = os.environ.get("CODE_WIKI_RECALL_LOG", "")
    if dest.lower() == "off":
        return
    if not dest:
        dest = os.path.expanduser(f"~/.cache/code-wiki/recall-hits-{socket.gethostname().split('.')[0]}.jsonl")
    try:
        Path(dest).parent.mkdir(parents=True, exist_ok=True)
        rec = {"ts": time.strftime("%Y-%m-%dT%H:%M:%S"), "ms": round(elapsed_ms, 1),
               "prompt_chars": len(prompt),
               "hits": [{"file": h[1]["file"], "score": h[0], "matched": h[2]} for h in hits]}
        with open(dest, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec) + "\n")
    except OSError:
        pass


def threshold_for(n_notes: int) -> float:
    """Scores grow with corpus size (IDF), so the default threshold scales with it:
    about 9 for a ~300-note store, lower for small ones. An explicit setting wins."""
    explicit = os.environ.get("CODE_WIKI_RECALL_MIN_SCORE")
    if explicit:
        return float(explicit)
    return max(1.5, 9.0 * math.log(n_notes + 1) / math.log(301))


def drop_repeats(hits: list, session_id: str) -> list:
    """Leave out notes this session has already been shown, and remember the rest."""
    safe = re.sub(r"[^A-Za-z0-9_-]", "", session_id)[:64]
    if not hits or not safe:
        return hits
    path = Path(os.path.expanduser(f"~/.cache/code-wiki/recall-seen/{safe}.json"))
    try:
        seen = json.loads(path.read_text())
        seen = seen if isinstance(seen, dict) else {}
    except (OSError, ValueError):
        seen = {}
    now = time.time()
    fresh = [h for h in hits if any(m.startswith('"') for m in h[2])
             or now - float(seen.get(h[1]["file"], 0)) > REPEAT_AFTER_S]
    if fresh:
        seen.update({h[1]["file"]: now for h in fresh})
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(".tmp")
            tmp.write_text(json.dumps(seen))
            os.replace(tmp, path)
        except OSError:
            pass
    return fresh


def recall(prompt: str) -> list:
    dirs = knowledge_dirs()
    prompt = clean_prompt(prompt)
    if not dirs or len(prompt) < MIN_PROMPT_CHARS:
        return []
    notes = load_notes(dirs)
    hits = [h for h in score(prompt[:MAX_PROMPT_CHARS], notes) if h[0] >= threshold_for(len(notes))]
    if hits:
        top = hits[0][0]
        hits = [h for h in hits if h[0] >= RELATIVE_CUTOFF * top]
    return hits[:MAX_HITS]


def prompt_hints(prompt: str) -> list[str]:
    prompt = clean_prompt(prompt)
    hints = rules_config().get("prompt_hints", [])
    out = []
    for h in hints:
        try:
            if h.get("pattern") and h.get("message") and re.search(h["pattern"], prompt, re.IGNORECASE):
                out.append(h["message"])
        except re.error:
            continue
    return out


def format_context(hits) -> str:
    lines = ["Possibly relevant notes from the local knowledge store (read before acting if they apply):"]
    for _, note, _ in hits:
        desc = note["desc"]
        if len(desc) > DESC_CHARS:
            desc = desc[: DESC_CHARS - 1].rstrip() + "…"
        age = ""
        if note.get("verified"):
            try:
                days = (time.time() - time.mktime(time.strptime(note["verified"][:10], "%Y-%m-%d"))) / 86400
                if days > 90:
                    age = f" [verified {int(days)} days ago; re-check before relying on it]"
            except ValueError:
                pass
        lines.append(f"- {note['path']} — {desc}{age}")
    return "\n".join(lines)


def main() -> int:
    if len(sys.argv) >= 3 and sys.argv[1] == "--query":
        q = " ".join(sys.argv[2:])
        for s, note, matched in score(clean_prompt(q), load_notes(knowledge_dirs()))[:8]:
            print(f"{s:6.2f}  {note['file']}  {matched}")
        return 0
    start = time.monotonic()
    try:
        payload = json.load(sys.stdin)
        prompt = str(payload.get("prompt") or "")
        hits = drop_repeats(recall(prompt), str(payload.get("session_id") or ""))
        hints = prompt_hints(prompt)
        elapsed = (time.monotonic() - start) * 1000
        if os.environ.get("CODE_WIKI_KNOWLEDGE_DIRS"):
            log_hits(prompt, hits, elapsed)
        parts = ([f"Routing hint: {h}" for h in hints]) + ([format_context(hits)] if hits else [])
        if parts:
            print(json.dumps({"hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": "\n".join(parts)}}))
    except Exception:  # never block the prompt
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
