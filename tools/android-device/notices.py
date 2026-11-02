#!/usr/bin/env python3
"""The device lane's reading of `dumpsys notification --noredact` (stdin):
one line per notification the package (argv[1]) has posted,
`key<TAB>channel<TAB>title<TAB>text<TAB>style`, for the lane to grep.
Only the NotificationRecord blocks are read, so the history and the
listener sections do not count."""
import re
import sys

pkg = sys.argv[1]
record = None
out = []


def flush():
    if record and record["pkg"] == pkg:
        get = dict(record["extras"])
        style = get.get("android.template", "").rsplit("$", 1)[-1]
        out.append("\t".join([record["key"], record["channel"], get.get("android.title", ""), get.get("android.text", ""), style]))


for line in sys.stdin:
    m = re.search(r"NotificationRecord\(0x[0-9a-f]+: pkg=(\S+).*?key=(\S+?)(?::|\s)", line)
    if m:
        flush()
        c = re.search(r"Notification\(channel=(\S+)", line)
        record = {"pkg": m.group(1), "key": m.group(2), "channel": c.group(1) if c else "", "extras": []}
        continue
    if record is None:
        continue
    if line.startswith("  ") is False and line.strip() and not line.startswith(" "):
        flush()
        record = None
        continue
    e = re.match(r"\s+(android\.[\w.]+)=(?:String|SpannableString|SpannedString)\s*\((.*)\)\s*$", line)
    if e:
        record["extras"].append((e.group(1), e.group(2)))
flush()
print("\n".join(dict.fromkeys(out)))
