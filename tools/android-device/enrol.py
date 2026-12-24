#!/usr/bin/env python3
"""Enrols fingerprint <id> on the emulator through Settings, as a person
does: the screen lock's PIN confirmed, the pages tapped through by their
buttons (UI Automator's dump), the sensor touched with `adb emu finger
touch <id>` until the system counts one more print.

  enrol.py <finger id> <screen lock PIN> <outdir>      exit 0 once enrolled
"""
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

fid, lockpin, outdir = sys.argv[1], sys.argv[2], sys.argv[3]


def sh(*a):
    return subprocess.run(["adb", "shell", *a], capture_output=True, text=True).stdout


def prints():
    return len(re.findall(r'"id"\s*:', sh("dumpsys", "fingerprint").split('"prints"', 1)[-1].split("]", 1)[0]))


def dump(n):
    sh("uiautomator", "dump", "/sdcard/enrol-ui.xml")
    xml = subprocess.run(["adb", "exec-out", "cat", "/sdcard/enrol-ui.xml"], capture_output=True, text=True).stdout
    open(f"{outdir}/enrol-{fid}-{n}.xml", "w").write(xml)
    try:
        return list(ET.fromstring(xml).iter("node"))
    except ET.ParseError:
        return []


def tap(node):
    a, b, c, d = map(int, re.findall(r"\d+", node.get("bounds")))
    sh("input", "tap", str((a + c) // 2), str((b + d) // 2))


before = prints()
sh("am", "start", "-a", "android.settings.FINGERPRINT_ENROLL")
time.sleep(3)
BUTTONS = re.compile(r"^(more|i agree|agree|next|start|continue|done|got it|add another|no thanks|skip)$", re.I)
for n in range(60):
    nodes = dump(n)
    texts = " | ".join((nd.get("text") or "") for nd in nodes if nd.get("text"))
    print(n, texts[:200])
    # Settings' own word that it is in: "Fingerprint added", with Done under it.
    if re.search(r"fingerprint added", texts, re.I) or prints() > before:
        for nd in nodes:
            if re.match(r"^done$", nd.get("text") or "", re.I):
                tap(nd)
        time.sleep(1)
        sh("input", "keyevent", "KEYCODE_HOME")
        print("enrolled")
        sys.exit(0)
    if any(nd.get("password") == "true" or "EditText" in (nd.get("class") or "") for nd in nodes):
        sh("input", "text", lockpin)
        sh("input", "keyevent", "KEYCODE_ENTER")
        time.sleep(2)
        continue
    pressed = False
    for nd in nodes:
        t = (nd.get("text") or "").strip()
        if BUTTONS.match(t) and nd.get("enabled") == "true" and not re.match(r"^(done|add another|skip|no thanks)$", t, re.I):
            tap(nd)
            pressed = True
            break
    if not pressed:
        subprocess.run(["adb", "emu", "finger", "touch", fid], capture_output=True)
        time.sleep(0.4)
    time.sleep(1)
print("not enrolled")
sys.exit(1)
