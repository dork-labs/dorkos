#!/usr/bin/env python3
"""Give the made-up home's config.json the edge cases real homes have (DOR-5740).

The old build writes its own defaults on its first start. This then adds what a home that has
been upgraded many times carries, so the upgrade rows can check every one survives:
  - user choices: a few safe settings moved off their default (never anything that widens network
    exposure, signs in, sends data, or starts outside work);
  - legacy keys: settings an older release used and later stopped reading, still on disk because
    nothing deletes a key conf has stopped knowing;
  - unset keys: optional settings removed, as in a home written before they existed.

Writes the config back and a report: which paths it set ("kept": the upgrade must keep their
values exactly) and which it removed ("unset": the upgrade may fill them with defaults).
Usage: seed-config.py <home>/config.json <report.json>
"""
import json, sys

path, report = sys.argv[1:3]
cfg = json.load(open(path))
kept, unset, skipped = [], [], []


def get(dotted):
    cur = cfg
    for k in dotted.split('.'):
        if not isinstance(cur, dict) or k not in cur: return None, False
        cur = cur[k]
    return cur, True


def put(dotted, value):
    cur = cfg
    *parents, leaf = dotted.split('.')
    for k in parents:
        if not isinstance(cur.get(k), dict): cur[k] = {}
        cur = cur[k]
    cur[leaf] = value


# User choices: set only where the old build already has the key, with a value of the same type.
CHOICES = {
    'ui.theme': 'dark',
    'publishedPages.enabled': False,
    'scheduler.maxConcurrentRuns': 2,
    'logging.level': 'debug',
    'onboarding.completedSteps': ['qa-step'],
}
for k, v in CHOICES.items():
    cur, ok = get(k)
    if ok and type(cur) is type(v) and cur != v:
        put(k, v); kept.append(k)
    else:
        skipped.append(k)

# Legacy keys older releases wrote and later dropped (config-migrations v0-57..v0-147 delete or stop reading them).
LEGACY = {
    'scheduler.timezone': 'America/Chicago',
    'ui.autonomyAcknowledgedAt': '2026-01-01T00:00:00.000Z',
    'qaLegacySection': {'leftBy': 'an older release', 'n': 1},
}
for k, v in LEGACY.items():
    put(k, v); kept.append(k)

# Unset optional keys: a leaf that is a plain default (null or empty) goes, as if written before it existed.
removed = 0
for sec in sorted(cfg):
    if removed >= 3 or not isinstance(cfg[sec], dict) or sec in ('__internal__', 'server', 'tunnel', 'remoteAccess', 'auth'): continue
    for leaf in sorted(cfg[sec]):
        if cfg[sec][leaf] in (None, [], {}) and removed < 3:
            del cfg[sec][leaf]; unset.append(f'{sec}.{leaf}'); removed += 1
            break

json.dump(cfg, open(path, 'w'), indent=2)
json.dump({'kept': kept, 'unset': unset, 'skipped': skipped}, open(report, 'w'), indent=1)
print(f'config: kept {len(kept)} (user choices {len(kept) - len(LEGACY)}, legacy {len(LEGACY)}), unset {unset}, not present in this build {skipped}')
