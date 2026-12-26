#!/usr/bin/env python3
"""Claude Code SessionStart hook: one line when code-wiki needs a person, otherwise silent.
Checks: last private-clone sync (private-sync.txt), uncommitted private edits, and reports whose content
changed since they were last marked read. No network. Never blocks a session.
  attention.py            hook output (JSON) or nothing
  attention.py --seen     mark the current reports as read"""
import datetime, hashlib, json, os, re, subprocess, sys
H = os.path.expanduser('~'); C = os.environ.get('CW_CACHE', H + '/.cache/code-wiki'); SEEN = C + '/reports-seen.json'
# <code-wiki>/private-content, from this script's real location (it is usually run through a symlink).
CLONE = os.environ.get('PRIVATE_CLONE', os.path.join(os.path.dirname(os.path.realpath(__file__)), '..', '..', '..', 'private-content'))

def read(n):
    try: return open(f'{C}/{n}', errors='replace').read()
    except OSError: return ''
def reports():
    """name -> (has something to read, hash of its content without dates)"""
    t, k = read('taxonomy-proposals.txt'), read('knowledge-freshness.txt')
    n = sum(int(x) for x in re.findall(r'(?:Pending updates|New stubs):\s+(\d+)', t))
    h = lambda s: hashlib.sha256(re.sub(r'\d{4}-\d\d-\d\d( \d\d:\d\d)?|\d+ days ago', '', s).encode()).hexdigest()[:16]
    return {'taxonomy-proposals.txt': (n > 0, h(t)), 'knowledge-freshness.txt': (bool(re.search(r'overdue: [1-9]|`verified:`: [1-9]', k)), h(k))}
def main():
    R = reports()
    if '--seen' in sys.argv:
        json.dump({n: h for n, (_, h) in R.items()}, open(SEEN, 'w')); print('reports marked as read'); return
    out = []; s = read('private-sync.txt').strip()
    edits = subprocess.run(['git', '-C', CLONE, 'status', '--porcelain'], capture_output=True, text=True, timeout=3).stdout.splitlines()
    m = re.match(r'(\w+) (\d{4}-\d\d-\d\d)', s)
    if m and m[1] == 'ATTENTION' and not ('uncommitted' in s and not edits): out.append(s.split(': ', 1)[-1] + f' ({m[2]})')
    elif m and (datetime.date.today() - datetime.date.fromisoformat(m[2])).days > 3: out.append(f'private clone last synced {m[2]}')
    elif not m: out.append('private clone has never been synced by private-sync.sh')
    if edits and not any('uncommitted' in o for o in out): out.append(f'{len(edits)} uncommitted file(s) in code-wiki/private-content')
    try: seen = json.load(open(SEEN))
    except (OSError, ValueError): seen = {}
    new = [n for n, (has, h) in R.items() if has and seen.get(n) != h]
    if new: out.append('unread: ' + ', '.join('~/.cache/code-wiki/' + n for n in new) + f' (after reading: python3 {sys.argv[0]} --seen)')
    if out: print(json.dumps({'hookSpecificOutput': {'hookEventName': 'SessionStart', 'additionalContext': 'code-wiki needs attention (mention to the owner once, briefly): ' + '; '.join(out)}}))
try: main()
except Exception: pass
