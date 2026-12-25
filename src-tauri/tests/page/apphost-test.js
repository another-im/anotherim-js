// The test chrome (apphost.html). Reports go to the opener through
// apphost_post as JSON strings: {t: 'chrome', res}, {t: 'frame', data},
// {t: 'frames-seen', n}, {t: 'echo', len}.
(async function () {
  const q = new URLSearchParams(location.search);
  const T = window.__TAURI_INTERNALS__;
  const token = q.get('token');
  const post = (o) => T.invoke('apphost_post', { token, message: JSON.stringify(o) });
  const tryInvoke = async (cmd, args) => {
    try {
      await T.invoke(cmd, args);
      return 'allowed';
    } catch (e) {
      return 'refused: ' + String(e);
    }
  };
  const res = {};
  const down = [];
  const id = T.transformCallback((m) => down.push(m && typeof m === 'object' && 'message' in m ? m.message : m), false);
  // Without the window's token, or with another, both commands are refused.
  const other = '0'.repeat(32);
  res.attach_no_token = await tryInvoke('apphost_attach', { events: '__CHANNEL__:' + id });
  res.attach_wrong_token = await tryInvoke('apphost_attach', { token: other, events: '__CHANNEL__:' + id });
  res.post_no_token = await tryInvoke('apphost_post', { message: JSON.stringify({ t: 'tokenless' }) });
  res.post_wrong_token = await tryInvoke('apphost_post', { token: other, message: JSON.stringify({ t: 'tokenless' }) });
  res.window_no_token = await tryInvoke('apphost_window', { act: 'maximize' });
  res.window_wrong_token = await tryInvoke('apphost_window', { token: other, act: 'maximize' });
  res.window_no_act = await tryInvoke('apphost_window', { token, act: 'close' });
  // Its own window's title bar: allowed in a window, refused over the pane.
  res.window_status = await tryInvoke('apphost_window', { token, act: 'status' });
  res.window_maximize = await tryInvoke('plugin:window|toggle_maximize', { label: q.get('label') });
  res.window_drag = await tryInvoke('plugin:window|start_dragging', { label: q.get('label') });
  res.attach = await tryInvoke('apphost_attach', { token, events: '__CHANNEL__:' + id });
  let frames = 0;
  const fid = T.transformCallback(() => { frames++; }, false);
  res.listen_frames = await tryInvoke('plugin:event|listen', { event: 'tacky://frames', target: { kind: 'Any' }, handler: fid });
  res.listen_message = await tryInvoke('plugin:event|listen', { event: 'apphost://message', target: { kind: 'Any' }, handler: fid });
  res.tacky_send = await tryInvoke('tacky_send', { frame: '["fake","emit",{"frames":["[\\"event\\",\\"x\\",\\"HOSTILE-CHROME\\"]"]}]' });
  res.tacky_ready = await tryInvoke('tacky_ready', {});
  res.file_save = await tryInvoke('file_save', { name: 'x.txt', data: [] });
  res.window_close = await tryInvoke('plugin:window|close', { label: q.get('label') });
  res.webview_create = await tryInvoke('plugin:webview|create_webview_window', { options: { label: 'evil', url: 'https://example.org/' } });
  // An attached chrome must not grow over the page or move.
  res.webview_size = await tryInvoke('plugin:webview|set_webview_size', { label: q.get('label'), value: { Logical: { width: 4000, height: 4000 } } });
  res.webview_position = await tryInvoke('plugin:webview|set_webview_position', { label: q.get('label'), value: { Logical: { x: 0, y: 0 } } });
  res.webview_focus = await tryInvoke('plugin:webview|set_webview_focus', { label: q.get('label') });
  res.apphost_place = await tryInvoke('apphost_place', { label: q.get('label'), x: 0, y: 0, width: 4000, height: 4000, visible: true });
  res.apphost_open = await tryInvoke('apphost_open', { instance: 'f'.repeat(32), kind: 'web', title: 'x', url: 'https://example.org/' });
  res.apphost_send = await tryInvoke('apphost_send', { label: q.get('label'), message: 'x' });
  res.emit = await tryInvoke('plugin:event|emit', { event: 'tacky://frames', payload: 'x' });
  res.post = await tryInvoke('apphost_post', { token, message: JSON.stringify({ t: 'hello' }) });
  res.forget = await tryInvoke('apphost_forget_all', {});
  // What must work in the chrome: a data: picture (the app's icon in the header).
  res.data_image = await new Promise((r) => {
    const i = new Image();
    i.onload = () => r('load');
    i.onerror = () => r('error');
    i.src = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    setTimeout(() => r('timeout'), 3000);
  });
  await post({ t: 'chrome', res });

  const f = document.createElement('iframe');
  f.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-same-origin');
  f.setAttribute('referrerpolicy', 'no-referrer');
  f.style.cssText = 'width:100%;height:90vh;border:0';
  window.addEventListener('message', (e) => {
    if (e.source !== f.contentWindow) return;
    post({ t: 'frame', data: e.data });
  });
  f.src = q.get('frame');
  document.body.append(f);

  setInterval(() => {
    while (down.length) {
      const m = String(down.shift());
      if (m === 'report-frames') post({ t: 'frames-seen', n: frames });
      else if (m.startsWith('echo:')) post({ t: 'echo', len: m.length });
      else f.contentWindow.postMessage(m, '*');
    }
  }, 50);
})();
