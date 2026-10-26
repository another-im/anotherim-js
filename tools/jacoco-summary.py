#!/usr/bin/env python3
"""Line coverage per Kotlin source file from JaCoCo reports.

    tools/jacoco-summary.py REPORT.xml:SRC_SET[:SRC_SET...] ...

Each argument is one report and the source sets (app/src/main,
app/src/free, ...) whose files count from it: a file counts when it is
in one of them and git tracks it, so Tauri's generated activity classes
(app/src/main/java/.../generated, git-ignored), BuildConfig and R are left
out, and a file two reports share (the gms flavor's report covers main too)
is counted from the report whose argument names its source set. Prints a
line per file, worst first, then the total.
"""
import os
import subprocess
import sys
import xml.etree.ElementTree as ET


def tracked(path):
    r = subprocess.run(["git", "ls-files", "--error-unmatch", path],
                       capture_output=True, text=True)
    # Outside a git checkout (a tarball): whatever is there counts.
    return r.returncode == 0 or "not a git repository" in r.stderr


def main():
    rows = {}
    for arg in sys.argv[1:]:
        report, *sets = arg.split(":")
        for pkg in ET.parse(report).getroot().iter("package"):
            for sf in pkg.iter("sourcefile"):
                path = next((os.path.join(s, "java", pkg.get("name"), sf.get("name")) for s in sets
                             if os.path.isfile(os.path.join(s, "java", pkg.get("name"), sf.get("name")))), None)
                if path is None or not tracked(path):
                    continue
                for c in sf.findall("counter"):
                    if c.get("type") == "LINE":
                        rows[path] = (int(c.get("missed")), int(c.get("covered")))
    tm = tc = 0
    for path, (m, c) in sorted(rows.items(), key=lambda kv: (kv[1][1] / max(1, sum(kv[1])), kv[0])):
        tm += m
        tc += c
        name = path.split("/src/", 1)[-1]
        print(f"{name:72} {c:5}/{m + c:<5} {100.0 * c / max(1, m + c):6.1f}%")
    print(f"{'TOTAL':72} {tc:5}/{tm + tc:<5} {100.0 * tc / max(1, tm + tc):6.1f}%")


if __name__ == "__main__":
    main()
