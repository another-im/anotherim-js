/*
 * The mock's own webxdc app (no third-party file): "Counter", a shared
 * tally. Each press of +1 is an update ({add: 1, name}), every client adds
 * them up in serial order, so everyone in the chat sees the same count and
 * who pressed. It uses what a real app uses: selfName, setUpdateListener
 * with its backlog, sendUpdate with info, document and summary, and
 * localStorage (the presses of this device). The files as libtacky's
 * `webxdc file` would answer them; `webxdc describe` names the app and its
 * icon.
 */

/** A 48x48 PNG: a white plus on teal. */
export const DEMO_ICON =
    'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAASklEQVR42u3YQQ0AIAwDwKlBJBYQPRTwGwsJ11TAvfpojDWfagABAQEBFYLyECAgICCgPlBeCBAQEJClBgICAvoH5P0AAgICaugGAdU+xLAW3X4AAAAASUVORK5CYII=';

const INDEX = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Counter</title>
<link rel="stylesheet" href="style.css">
<script src="webxdc.js"></script>
</head>
<body>
<main>
<p id="count">0</p>
<button id="add" type="button">+1</button>
<p id="mine"></p>
<ul id="who"></ul>
</main>
<script src="app.js"></script>
</body>
</html>
`;

const STYLE = `body { margin: 0; font: 16px/1.4 system-ui, sans-serif; background: #f4f7f6; color: #1d2a28; }
main { display: flex; flex-direction: column; align-items: center; padding: 32px 16px; gap: 12px; }
#count { font-size: 64px; font-weight: 700; margin: 0; color: #268b7a; }
#add { font-size: 20px; padding: 10px 28px; border-radius: 10px; border: 0; background: #268b7a; color: #fff; }
#mine { color: #61706d; margin: 0; }
ul { list-style: none; padding: 0; margin: 0; text-align: center; color: #3c4a47; }
`;

const APP = `(function () {
  var total = 0;
  var by = {};
  var count = document.getElementById('count');
  var who = document.getElementById('who');
  var mine = document.getElementById('mine');
  var pressed = Number(localStorage.getItem('pressed') || '0');
  function draw() {
    count.textContent = String(total);
    who.innerHTML = '';
    Object.keys(by).sort().forEach(function (name) {
      var li = document.createElement('li');
      li.textContent = name + ': ' + by[name];
      who.appendChild(li);
    });
    mine.textContent = pressed ? 'You pressed ' + pressed + ' here' : '';
  }
  webxdc.setUpdateListener(function (u) {
    var p = u.payload || {};
    var n = Number(p.add) || 0;
    total += n;
    var name = String(p.name || '?');
    by[name] = (by[name] || 0) + n;
    draw();
  }, 0).then(draw);
  document.getElementById('add').addEventListener('click', function () {
    pressed += 1;
    localStorage.setItem('pressed', String(pressed));
    var next = total + 1;
    webxdc.sendUpdate({
      payload: { add: 1, name: webxdc.selfName },
      info: webxdc.selfName + ' counted to ' + next,
      document: 'Counter',
      summary: 'Count: ' + next
    }, '');
  });
})();
`;

const MANIFEST = `name = "Counter"
source_code_url = "https://example.org/counter"
`;

/** The app's files by name. */
export const DEMO_FILES: Record<string, string> = {
    'index.html': INDEX,
    'style.css': STYLE,
    'app.js': APP,
    'manifest.toml': MANIFEST,
};

/** A file's bytes as base64 (the icon is binary already). */
export function demoFile(name: string): string | null {
    if (name === 'icon.png') return DEMO_ICON;
    const text = DEMO_FILES[name];
    if (text === undefined) return null;
    const bytes = new TextEncoder().encode(text);
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
}

/** The archive's directory, as `describe` lists it. */
export function demoEntries(): Array<{ name: string; size: number }> {
    const out = Object.entries(DEMO_FILES).map(([name, text]) => ({ name, size: new TextEncoder().encode(text).length }));
    out.push({ name: 'icon.png', size: atob(DEMO_ICON).length });
    return out;
}
