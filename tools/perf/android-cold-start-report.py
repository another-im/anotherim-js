#!/usr/bin/env python3
"""One round of tools/perf/android-cold-start.sh as a timeline: every stage in
milliseconds from the process's start (the system's "Start proc" line).

    android-cold-start-report.py OUT ROUND T0 T_PAGE T_OPEN T_DONE
"""
import json
import re
import sys

out, r = sys.argv[1], sys.argv[2]
t0, t_page, t_open, t_done = (int(x) for x in sys.argv[3:7])
log = open(f'{out}/logcat-{r}.txt', errors='replace').read().splitlines()
page = json.loads(json.loads(open(f'{out}/page-{r}.json').read()))


def stamp(line: str) -> float:
    return float(line.split()[0]) * 1000


rows = []
proc = None
for line in log:
    if proc is None and re.search(r'Start proc \d+:im\.another\.messenger', line):
        proc = stamp(line)
    if proc is None:
        continue
    m = re.search(r'Displayed im\.another\.messenger/\.MainActivity', line)
    if m:
        rows.append((stamp(line) - proc, 'system: activity displayed'))
    m = re.search(r'anotherim-start: anotherim: start (\S+)', line)
    if m:
        rows.append((stamp(line) - proc, f'shell: {m.group(1)}'))
    m = re.search(r'(anotherim-[a-z]+): (.*)', line)
    if m and m.group(1) != 'anotherim-start':
        rows.append((stamp(line) - proc, f'{m.group(1)}: {m.group(2)[:100]}'))
if proc is None:
    print(f'round {r}: no "Start proc" line in the log')
    proc = t0
origin = page['origin']
for name, at in page['marks']:
    rows.append((origin + at - proc, f'page: {name}'))
rows.append((t0 - proc, 'harness: am start sent'))
rows.append((t_page - proc, 'harness: DevTools answered'))
rows.append((t_open - proc, 'harness: storage unlocked seen'))
rows.append((t_done - proc, 'harness: synced seen'))
rows.sort()
with open(f'{out}/timeline-{r}.txt', 'w') as f:
    for at, what in rows:
        line = f'{at:8.0f} ms  {what}'
        print(f'round {r}: {line}')
        f.write(line + '\n')
    f.write(page.get('requests', '') + '\n')
print(f'round {r}: {page.get("requests", "")[:4000]}')
