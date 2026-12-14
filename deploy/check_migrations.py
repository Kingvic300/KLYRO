#!/usr/bin/env python3
"""
Expand-and-contract guard: a new migration must not break the release that is still serving.
Usage: check_migrations.py <base-ref>. A later "contract" release may drop things: put
"-- contract: <why it is safe now>" in the file.
"""
import re
import subprocess
import sys

BREAKING = [r'\bdrop\s+(table|column|schema|type)\b', r'\brename\s+(to|column)\b', r'\balter\s+column\s+\S+\s+(set\s+data\s+)?type\b', r'\bset\s+not\s+null\b', r'\btruncate\b', r'\bdelete\s+from\b']


def problems(sql):
    if re.search(r'^--\s*contract:\s*\S', sql, re.M):
        return []
    code = re.sub(r'--[^\n]*', '', sql).lower()
    return [p for p in BREAKING if re.search(p, code)]


if __name__ == '__main__':
    files = subprocess.run(['git', 'diff', '--name-only', '--diff-filter=AM', sys.argv[1], 'HEAD', '--', 'backend/migrations'], capture_output=True, text=True, check=True).stdout.split()
    bad = {f: p for f in files if f.endswith('.sql') and (p := problems(open(f).read()))}
    for f, p in bad.items():
        print(f'{f}: would break the running release ({", ".join(p)})', file=sys.stderr)
    sys.exit(1 if bad else 0)
