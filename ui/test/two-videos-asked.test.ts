// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { takesTwoVideos } from '../src/state/call-video.js';

/* The call screen shows a peer's screen beside its camera, so the browser client asks libtacky to say so (`-media-sfu-caps twoVideos`). */
const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36';
/** The browser of the calls' own tests (tools/e2e-*). */
const HEADLESS = CHROME.replace('Chrome/', 'HeadlessChrome/');
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:157.0) Gecko/20100101 Firefox/157.0';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Safari/605.1.15';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/156.0.0.0 Mobile/15E148 Safari/604.1';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

it('is asked of the browsers a crossing was seen to work in', () => {
    expect([CHROME, HEADLESS, FIREFOX].map((ua) => takesTwoVideos(ua, false))).toEqual([true, true, true]);
    // By name: an engine nobody tried is not asked, whatever it calls itself.
    expect([SAFARI, IPHONE_CHROME, 'Mozilla/5.0 (X11; Linux x86_64) Servo/1.0', ''].map((ua) => takesTwoVideos(ua, false))).toEqual([false, false, false, false]);
});

it("not in an app: WebView2 and Android's WebView are Chromium too, but its calls are the backend's", async () => {
    vi.stubGlobal('navigator', { userAgent: CHROME });
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    expect((await import('../src/state/call-video.js')).TWO_VIDEOS).toBe(false);
});

it.each([
    ['Firefox', FIREFOX, '1'],
    ['Safari', SAFARI, null],
])("%s: the worker's URL says what the call engine expects", async (_name, userAgent, tv) => {
    vi.stubGlobal('navigator', { userAgent });
    const { TWO_VIDEOS } = await import('../src/state/call-video.js');
    const { workerUrl } = await import('../src/protocol/backend-choice.js');
    expect(TWO_VIDEOS).toBe(tv === '1');
    expect(workerUrl().searchParams.get('tv')).toBe(tv);
    // An ICE restart every browser can.
    expect(workerUrl().searchParams.get('ir')).toBe('1');
});

it('the worker hands it to the backend', () => {
    const src = readFileSync('../worker/web/tacky-worker.js', 'utf8');
    const lines = /const asked = [\s\S]*?(?=\n    const args)/.exec(src)![0];
    const said = (search: string) => new Function('self', `${lines}; return caps;`)({ location: { search } });
    expect(['?fe=1&tv=1&ir=1', '?tv=1', '?ir=1', '?fe=1', ''].map(said)).toEqual([
        ' -media-sfu-caps {twoVideos iceRestart}', ' -media-sfu-caps {twoVideos}', ' -media-sfu-caps {iceRestart}', '', '',
    ]);
    expect(src).toContain('-media remote${frameE2ee}${caps} ');
});

it('the shell asks for the desktop apps, and for a phone that is not a small one', () => {
    const app = readFileSync('../src-tauri/src/app.rs', 'utf8');
    expect(app).toMatch(/two_videos\(shows_two_videos\(\)\)/);
    expect(app).toMatch(/if both \{ &\["-media-sfu-caps", "twoVideos"\] \} else \{ &\[\] \}/);
    expect(app).toMatch(/cfg!\(not\(target_os = "android"\)\) \{\s+return true;/);
    expect(app).toMatch(/phone_shows_two\(&read\("\/sys\/devices\/system\/cpu\/possible"\), &read\("\/proc\/meminfo"\)\)/);
});
