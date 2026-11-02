#!/usr/bin/env python3
"""The device lane's hand in the notification shade, through UI Automator's
dump of the screen (`uiautomator dump`) and `input`: what a person does.

  shade.py reply <title> <words> <outdir>   Reply on <title>'s notice, type, Send
  shade.py find <words> <outdir>            the open shade shows <words>

Each dump is kept as <outdir>/shade-<n>.xml. Exit 0 on success."""
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET

n = 0


def adb(*args):
    return subprocess.run(["adb", "shell", *args], capture_output=True, text=True).stdout


def dump(outdir):
    global n
    n += 1
    adb("uiautomator", "dump", "/sdcard/lane-ui.xml")
    xml = subprocess.run(["adb", "exec-out", "cat", "/sdcard/lane-ui.xml"], capture_output=True, text=True).stdout
    with open(f"{outdir}/shade-{n}.xml", "w") as f:
        f.write(xml)
    try:
        return ET.fromstring(xml)
    except ET.ParseError:
        return None


def nodes(root):
    return [] if root is None else list(root.iter("node"))


def center(node):
    a, b, c, d = map(int, re.findall(r"\d+", node.get("bounds", "[0,0][0,0]")))
    return (a + c) // 2, (b + d) // 2


def tap(node):
    x, y = center(node)
    adb("input", "tap", str(x), str(y))


def find(outdir, pred, tries=10):
    for _ in range(tries):
        for nd in nodes(dump(outdir)):
            if pred(nd):
                return nd
        time.sleep(1)
    return None


def label(nd):
    return (nd.get("text") or "") + "\n" + (nd.get("content-desc") or "")


def main():
    what = sys.argv[1]
    if what == "find":
        words, outdir = sys.argv[2], sys.argv[3]
        return 0 if find(outdir, lambda nd: words in label(nd)) is not None else 1
    title, words, outdir = sys.argv[2], sys.argv[3], sys.argv[4]
    # The notice, expanded when collapsed, so its actions show.
    if find(outdir, lambda nd: nd.get("text") == title) is None:
        return 1
    reply = find(outdir, lambda nd: nd.get("text", "").lower() == "reply" or nd.get("content-desc", "").lower() == "reply", tries=2)
    if reply is None:
        exp = find(outdir, lambda nd: "expand" in (nd.get("content-desc") or "").lower() or nd.get("resource-id", "").endswith("expand_button"), tries=2)
        if exp is not None:
            tap(exp)
            time.sleep(1)
        reply = find(outdir, lambda nd: nd.get("text", "").lower() == "reply" or nd.get("content-desc", "").lower() == "reply")
    if reply is None:
        return 1
    tap(reply)
    time.sleep(1.5)
    adb("input", "text", words.replace(" ", "%s"))
    time.sleep(1)
    send = find(outdir, lambda nd: (nd.get("content-desc") or "").lower() == "send" or nd.get("resource-id", "").endswith("remote_input_send"))
    if send is None:
        adb("input", "keyevent", "KEYCODE_ENTER")
    else:
        tap(send)
    return 0


sys.exit(main())
