#!/usr/bin/env python3
"""Refresh seed-stats.json from a COPY of a real DorkOS database (DOR-5740).

Reads row counts per table and nothing else: no ids, no text, no values, no column contents. That
is the whole file, so it is safe to commit. Run it on a copy (never the live file), on the machine
that holds the data. The tables the seed never fills (auth, FTS shadows, bookkeeping) are left out.

Usage: python3 -I make-stats.py <copy of dork.db> <seed-stats.json> "<where the counts came from>"
"""
import json, sqlite3, sys

db, out, label = sys.argv[1:4]
SKIP = {'__drizzle_migrations', 'sqlite_sequence', 'user', 'account', 'session', 'apikey', 'verification',
        'owner_factors', 'passkey', 'two_factor', 'push_subscriptions'}
c = sqlite3.connect(f'file:{db}?mode=ro', uri=True)
tables = [r[0] for r in c.execute("select name from sqlite_master where type='table' and sql not like 'CREATE VIRTUAL%'")]
counts = {}
for t in sorted(tables):
    if t in SKIP or t.startswith('sqlite_') or t.startswith('messages_fts'): continue
    n = c.execute(f'select count(*) from "{t}"').fetchone()[0]
    if n: counts[t] = n
c.close()
with open(out, 'w') as f:
    json.dump({'version': 1, 'source': label, 'kind': 'row counts per table only (no ids, no text, no values)', 'counts': counts}, f, indent=1)
    f.write('\n')
print(f'{len(counts)} tables, {sum(counts.values())} rows -> {out}')
