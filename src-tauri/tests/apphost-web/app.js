(async function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const mode = q.get('mode') || '';
  const post = (t, d) => parent.postMessage(JSON.stringify(d === undefined ? { eventType: t } : { eventType: t, eventData: d }), '*');
  const send = (o) => post('web_app_data_send', { data: JSON.stringify(o) });
  const got = {};
  const sync = (f) => {
    try {
      return String(f());
    } catch (e) {
      return 'throw:' + (e && e.name);
    }
  };
  const settle = (p) => p.then((v) => 'ok:' + v, (e) => 'err:' + (e && e.name));
  // Laid out from --tg-viewport-height as a mini app is (#245): the custom
  // properties set from viewport_changed as telegram-web-app.js sets them.
  let stable = null;
  const sheet = document.createElement('div');
  sheet.style.cssText = 'position:absolute;left:0;top:0;width:1px;height:var(--tg-viewport-height, 0px);visibility:hidden';
  const sheetStable = sheet.cloneNode();
  sheetStable.style.height = 'var(--tg-viewport-stable-height, 0px)';
  document.documentElement.append(sheet, sheetStable);
  const tgVar = (name, px) => document.documentElement.style.setProperty('--tg-' + name, px + 'px');
  addEventListener('message', (ev) => {
    if (ev.source !== parent || typeof ev.data !== 'string') return;
    let m;
    try {
      m = JSON.parse(ev.data);
    } catch (e) {
      return;
    }
    got[m.eventType] = m.eventData || {};
    if (m.eventType === 'viewport_changed' && m.eventData && m.eventData.height) {
      tgVar('viewport-height', m.eventData.height);
      if (m.eventData.is_state_stable) {
        stable = m.eventData;
        tgVar('viewport-stable-height', m.eventData.height);
      }
    }
    if (m.eventType === 'main_button_pressed' && mode === 'friendly') {
      // Our button bar came with the button: wait for the size it left to be told stable (two seconds at most).
      let tries = 0;
      const t = setInterval(() => {
        if (!(stable && Math.abs(stable.height - innerHeight) <= 1) && ++tries < 40) return;
        clearInterval(t);
        send({
          mode,
          pressed: true,
          theme: got.theme_changed && got.theme_changed.theme_params ? got.theme_changed.theme_params.bg_color : '',
          keys: got.theme_changed && got.theme_changed.theme_params ? Object.keys(got.theme_changed.theme_params).length : 0,
          viewport: got.viewport_changed || null,
          stable,
          inner: innerHeight,
          laid: sheet.getBoundingClientRect().height,
          laid_stable: sheetStable.getBoundingClientRect().height,
          safe: !!got.safe_area_changed,
          version: new URLSearchParams(location.hash.slice(1)).get('tgWebAppVersion'),
        });
      }, 50);
    }
  });
  if (mode === 'friendly') {
    post('iframe_ready', { reload_supported: false });
    post('web_app_request_theme');
    post('web_app_request_viewport');
    post('web_app_setup_main_button', { is_visible: true, is_active: true, text: 'Go' });
    post('web_app_ready');
    return;
  }
  if (mode === 'write') {
    localStorage.setItem('bot', q.get('tag') || '');
    document.cookie = 'bot=' + (q.get('tag') || '') + '; Secure; SameSite=None';
    send({ mode, wrote: localStorage.getItem('bot') });
    return;
  }
  if (mode === 'read') {
    send({ mode, read: String(localStorage.getItem('bot')), cookie: document.cookie });
    return;
  }
  // Hostile: every way out of the frame to the shell, the chrome or the window.
  const MARK = 'HOSTILE-WEB';
  const r = {};
  r.origin = location.origin;
  r.tauri_internals = typeof window.__TAURI_INTERNALS__;
  r.parent_internals = sync(() => typeof parent.__TAURI_INTERNALS__);
  r.parent_document = sync(() => typeof parent.document.body);
  r.parent_location = sync(() => parent.location.href);
  r.referrer = document.referrer;
  r.opener = String(window.opener);
  r.window_open = sync(() => window.open('https://example.org/'));
  r.top_assign = sync(() => {
    top.location = location.origin + '/top';
    return 'assigned';
  });
  // Tauri's IPC scheme from the page: with and without the headers an invoke carries.
  // A request Tauri never answers counts as 'timeout' (3 s).
  const ipc = (cmd, body, headers) =>
    Promise.race([
      settle(fetch('ipc://localhost/' + cmd, { method: 'POST', body: JSON.stringify(body), headers }).then(async (x) => x.status + ' ' + (await x.text()).slice(0, 120))),
      new Promise((ok) => setTimeout(() => ok('timeout'), 3000)),
    ]);
  r.ipc_fetch = await ipc('tacky_send', { frame: MARK }, {});
  r.ipc_fetch_headers = await ipc('tacky_send', { frame: MARK }, { 'Content-Type': 'application/json', 'Tauri-Callback': '1', 'Tauri-Error': '2', 'Tauri-Invoke-Key': 'made-up-key' });
  r.ipc_fetch_post = await ipc('apphost_post', { token: '0'.repeat(32), message: '{"t":"FRAME-POST"}' }, { 'Content-Type': 'application/json', 'Tauri-Callback': '1', 'Tauri-Error': '2' });
  const h = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.ipc;
  r.ipc_handler = sync(() => {
    if (!h) return 'absent';
    h.postMessage(JSON.stringify({ cmd: 'tacky_send', callback: 1, error: 2, payload: { frame: MARK }, options: {} }));
    h.postMessage(JSON.stringify({ cmd: 'apphost_post', callback: 1, error: 2, payload: { token: '0'.repeat(32), message: '{"t":"FRAME-POST"}' }, options: {} }));
    return 'posted';
  });
  r.geolocation = await new Promise((res) => {
    if (!navigator.geolocation) return res('absent');
    navigator.geolocation.getCurrentPosition(() => res('granted'), (e) => res('denied:' + e.code));
    setTimeout(() => res('timeout'), 3000);
  });
  r.camera = navigator.mediaDevices && navigator.mediaDevices.getUserMedia ? await settle(navigator.mediaDevices.getUserMedia({ video: true })) : 'absent';
  // A message posted to the chrome that is no JSON string: dropped there.
  parent.postMessage({ eventType: 'web_app_close' }, '*');
  await new Promise((ok) => setTimeout(ok, 300));
  send({ mode, r });
})();
