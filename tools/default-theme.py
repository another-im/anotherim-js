#!/usr/bin/env python3
"""The commented default theme from ui/src/styles/theme.css.

    python3 tools/default-theme.py ui/src/styles/theme.css > ui/src/styles/default-theme.css
    cp ui/src/styles/default-theme.css docs/default.another-theme.css

Every line a comment, so applying it changes nothing; ui/test/custom-theme.test.ts
fails when theme.css has a token or value this file does not show.
"""
import re, sys
src = open(sys.argv[1]).read()
code = re.sub(r'/\*.*?\*/', '', src, flags=re.S)
out = []
P = out.append
P("/* another.im theme v1; name: Default; app: another.im */")
P("""/*
 * The default theme: every token and primitive of the interface with its
 * value as the app ships it. Every line is a comment, so applying this
 * file changes nothing. Take a line out of its comment and change the
 * value to make it yours; what you leave commented keeps the default.
 *
 * Plain CSS, kept on this device only. @import and remote url() are
 * removed when the file is applied; data: URLs are kept.
 * Name your file <name>.another-theme.css and keep this first line.
 */
""")
labels = {
 ":where(:root),\n:where([data-theme])": "The chat side's twins: each palette colour again for the conversation pane, so a chat can be themed apart from the rest.",
 "[data-theme='night']": "Night: the default, and the system's dark.",
 "[data-theme='day']": "Day: the system's light.",
 ":root": "Sizes, shapes and shades no palette changes.",
 ':root[data-depth=\'off\']': "Visual effects off (Settings > Appearance): no shadows, highlights or animations.",
}
i = 0
DAYS = []
blocks = re.finditer(r'([^{}]+)\{([^{}]*)\}|(@media[^{]+)\{\s*([^{}]+)\{([^{}]*)\}\s*\}', code)
for m in blocks:
    if m.group(3):
        sel, inner, body = m.group(3).strip(), m.group(4).strip(), m.group(5)
        head = f"{sel} {{ {inner} {{"
        tail = "} }"
        note = "The system asks for reduced motion: the effects off, as the switch does."
    else:
        sel, body = m.group(1).strip(), m.group(2)
        head, tail = f"{sel} {{", "}"
        note = labels.get(sel, "")
        if sel == "[data-theme='day']":
            DAYS.append(1)
            if len(DAYS) > 1: note = "Day, the chat side: white incoming bubbles, a pale blue tint for our own."
    decls = [d.strip() for d in body.split(';') if d.strip()]
    if not decls: continue
    if note: P(f"/* -- {note} */")
    for l in head.split('\n'):
        P(f"/* {l} */")
    for d in decls:
        d = re.sub(r'\s+', ' ', d)
        P(f"/*     {d}; */")
    P(f"/* {tail} */")
    P("")
P("""/* -- The accent: Settings > Appearance > Accent sets these on the page
   from one colour (presets blue #8ab4f8, teal #80cbc4, green #a5d6a7,
   amber #f6d58e, orange #f9b88a, pink #f5a9d0, purple #c5aef5, graphite
   #b7bfca), each checked at 4.5:1 for words. Set here, they need
   !important to win over the setting:
     --accent, --accent2, --accent-deep, --accent-fill, --accent-strong */

/* -- More that CSS can change. */

/* The side panel (contact info, room details, threads) beside the chat on
   a wide window, or over it as a dialog. Default: beside. */
/* :root { --side-panel: overlay; } */

/* Rooms' pictures as rounded squares; contacts' stay round. */
/* :root { --avatar-radius-room: 28%; } */
/* :root { --avatar-radius: 22%; } */

/* No network badges on pictures (the setting does the same). */
/* :host(aim-avatar) .net { display: none; } */

/* No sender faces on forwarded messages. */
/* :host(aim-message-row) .fwd-face { display: none; } */

/* -- Primitives (views/primitives.ts, docs/ui-primitives.md). Each is
   drawn from the tokens above, so changing a token changes them all:
     .sec     a grey section heading        --text-dim, --font-size-small
     .row     a settings or list row        --row-height, --row-pad-block, --gutter
     .list    a picker's rows, 56px         --pick, --hover2
     .switch  a toggle, 36x20               --accent-fill, --hairline2
     .check   a check box                   --accent-fill, --hairline2
     .tile    a profile's action tile       --hover2, --radius
     .btn     a button, 36px                --accent-fill, --text-on-accent, --fx
     .badge   an unread count               --accent-fill, --negative, --hairline2
     .foot    a dialog's bottom bar         --footer-height, --hairline
   A sheet (dialog) takes --shadow-sheet and --scrim. */
""")
sys.stdout.write("\n".join(out))
