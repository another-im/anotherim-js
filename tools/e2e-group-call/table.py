#!/usr/bin/env python3
"""table.py DIR [EXPECT.json]: the cells SENDER -> RECEIVER of one measuring, sound and picture. A sound cell is right when the sender's tone is there:
at least -35 dBFS, 5 % of all that was played, in 40 % of the windows (it sounds 70 % of the time);
bob's in 20 %: his is on every other second, see droid.sh).
name has the sender's colour in every picture and its count moved. EXPECT: cells that must NOT be there, {"vera>mona": ["sound"]}. Exit 0 when all is as expected."""
import json, sys
W = {"bob": ("300", "green", "Android"), "vera": ("660", "blue", "our web client"), "mona": ("880", "red", "Element Web")}
d = sys.argv[1]; no = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {}; bad = 0; rows = []
for r in W:
    try: h = json.load(open(f"{d}/hear-{r}.txt"))
    except Exception: h = {}
    T = []
    for l in open(f"{d}/see-{r}.txt"):
        try: T.append(json.loads(l))
        except Exception: pass
    for s, (hz, col, _) in W.items():
        if s == r: continue
        x = h.get(hz, {"db": -120, "share": 0, "windows": 0}); snd = x["db"] > -35 and x["share"] >= .05 and x["windows"] >= (.2 if s == "bob" else .4)
        t = next((t for t in T if s in t["who"].lower()), None); cnt = [c for c in (t or {}).get("count", []) if c is not None]
        pic = bool(t) and all(c == col for c in t["colour"]) and len(set(cnt)) >= 2
        seen = "no tile" if not t else f'{"/".join(sorted({str(c) for c in t["colour"]}))} {",".join(str(c) for c in t["count"])}'
        for what, ok, how in (("sound", snd, f'{x["db"]} dBFS, {round(x["share"] * 100)} % of the sound, {round(x["windows"] * 100)} % of the time'), ("picture", pic, seen)):
            want = what not in no.get(f"{s}>{r}", []); right = ok == want; bad += not right
            rows.append((f"{s} -> {r}", what, "YES" if ok else "no", "" if want else "must not", "ok" if right else "WRONG", how))
for x in rows: print("%-13s %-8s %-4s %-9s %-6s %s" % x)
sys.exit(1 if bad else 0)
