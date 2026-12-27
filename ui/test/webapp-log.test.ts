// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    LogBudget,
    WEBAPP_LOG_LINES,
    WEBAPP_LOG_MESSAGE,
    WEBAPP_LOG_URL,
    WebAppLogSession,
    backendLevel,
    bareUrl,
    redact,
    webappLine,
    webappLogSink,
    webappLogging,
    writeWebappLine,
} from '../src/state/webapp-log.js';
import { readFrameMessage, readToChrome, readToMain } from '../src/apphost/protocol.js';
import { androidLink, tauriLink } from '../src/state/apphost-link.js';
import { CONSOLE_POSTS, WEBXDC_API, webxdcScript } from '../src/protocol/webxdc.js';
import '../src/apphost/chrome.js';
import { READY_WAIT_MS, type AimApphostChrome } from '../src/apphost/chrome.js';

/*
 * A hosted app's log lines (state/webapp-log.ts): the same redaction,
 * format and budget as src-tauri/src/webapp_log.rs and WebAppLog.kt; only
 * while logging is on; what the chrome and webxdc.js tell, and the shells'
 * lines passed through.
 */

afterEach(() => webappLogSink(null));

function capture(on = true): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    webappLogSink((level, line) => out.push([level, line]), () => on);
    return out;
}

describe('redaction', () => {
    it('cuts an address’s query and fragment', () => {
        expect(bareUrl('https://bot.example/app?tgWebAppStartParam=x#tgWebAppData=query_id%3D1')).toBe('https://bot.example/app');
        expect(bareUrl('https://bot.example/a/b')).toBe('https://bot.example/a/b');
        expect(bareUrl('data:text/html;base64,PGh0bWw+')).toBe('data:text/html,…');
        expect(bareUrl(undefined)).toBe('');
        expect([...bareUrl(`https://a.example/${'x'.repeat(400)}`)].length).toBe(WEBAPP_LOG_URL);
    });

    it('makes every address in words bare and masks secrets', () => {
        expect(redact('GET https://api.example/v1?token=abc#x failed (see https://e.example/q?a=1)')).toBe('GET https://api.example/v1 failed (see https://e.example/q)');
        expect(redact('initData=query_id%3DAA&user=%7B%22id%22%3A1%7D&hash=ff')).toBe('initData=…&user=…&hash=…');
        expect(redact('tgWebAppData=abc token=zzz, ok')).toBe('tgWebAppData=… token=…, ok');
        expect(redact('monkey=1 key=2')).toBe('monkey=1 key=…');
        expect(redact('line one\nline two\t end')).toBe('line one line two end');
        expect([...redact('y'.repeat(900))].length).toBe(WEBAPP_LOG_MESSAGE);
    });

    it('makes one line with the parts there are', () => {
        expect(webappLine('Wallet', 'error', 'http', 'https://w.example/app?startapp=1', 403, 'X-Frame-Options: DENY')).toBe(
            '[webapp Wallet] error http https://w.example/app 403: X-Frame-Options: DENY',
        );
        expect(webappLine('', 'info', 'load', 'https://w.example/', 0, '')).toBe('[webapp app] info load https://w.example/');
        expect(webappLine('A]\nB', 'info', 'load', '', 0, '')).toBe('[webapp A B] info load');
        expect(backendLevel('error')).toBe('error');
        expect(backendLevel('log')).toBe('warning');
    });
});

describe('the budget', () => {
    it('writes so many lines a session, then says once how many it lost', () => {
        const b = new LogBudget();
        let written = 0;
        for (let i = 0; i < WEBAPP_LOG_LINES + 25; i++) if (b.take()) written++;
        expect(written).toBe(WEBAPP_LOG_LINES);
        expect(b.endLine('Bot')).toBe('[webapp Bot] warning log suppressed 25 more lines');
        expect(new LogBudget().endLine('Bot')).toBeNull();
    });

    it('a session writes through the sink, bounded, and ends once', () => {
        const out = capture();
        const s = new WebAppLogSession('Bot');
        for (let i = 0; i < WEBAPP_LOG_LINES + 3; i++) s.event('log', 'console', '', 0, `n=${i} at https://x.example/?token=1`);
        s.end();
        s.end();
        expect(out).toHaveLength(WEBAPP_LOG_LINES + 1);
        expect(out[0]).toEqual(['warning', '[webapp Bot] log console: n=0 at https://x.example/']);
        expect(out.at(-1)).toEqual(['warning', '[webapp Bot] warning log suppressed 3 more lines']);
        s.event('error', 'console', '', 0, 'after the end');
        expect(out).toHaveLength(WEBAPP_LOG_LINES + 1);
    });
});

describe('only while logging is on', () => {
    it('writes nothing, and asks no shell to watch, when it is off', () => {
        const out = capture(false);
        expect(webappLogging()).toBe(false);
        new WebAppLogSession('Bot').event('error', 'console', '', 0, 'x');
        writeWebappLine('error', '[webapp Bot] error http https://w.example/ 500');
        expect(out).toEqual([]);
        webappLogSink(null);
        expect(webappLogging()).toBe(false);
    });

    it('passes a shell’s line on at its level, nothing that is not one', () => {
        const out = capture();
        writeWebappLine('error', '[webapp Bot] error http https://w.example/ 500');
        writeWebappLine('info', '[webapp Bot] info nav https://w.example/: started');
        writeWebappLine('error', 'not a webapp line');
        expect(out).toEqual([
            ['error', '[webapp Bot] error http https://w.example/ 500'],
            ['warning', '[webapp Bot] info nav https://w.example/: started'],
        ]);
    });

    it('the shells’ links ask for the watch and hand their lines over', async () => {
        const out = capture();
        const handlers = new Map<string, (e: { payload: unknown }) => void>();
        const invoke = vi.fn(async (cmd: string) => (cmd === 'apphost_open' ? 'app-1' : undefined));
        const link = tauriLink(async () => ({
            invoke,
            listen: async (event, cb) => {
                handlers.set(event, cb);
                return () => undefined;
            },
        }));
        await link.open({ instance: 'a'.repeat(32), kind: 'web', title: 'Bot', url: 'https://w.example/', log: true });
        expect(invoke).toHaveBeenCalledWith('apphost_open', expect.objectContaining({ log: true }));
        handlers.get('apphost://log')!({ payload: { label: 'app-1', level: 'error', line: '[webapp Bot] error frame-nav https://w.example/: failed: cannot connect' } });
        expect(out).toEqual([['error', '[webapp Bot] error frame-nav https://w.example/: failed: cannot connect']]);

        const callbacks: Record<string, unknown> = {};
        const opened: string[] = [];
        const a = androidLink(
            { appHostFiles: () => '', appHostOpen: (json) => (opened.push(json), '{"label":"app-2"}'), appHostSend: () => undefined, appHostClose: () => undefined },
            callbacks,
        );
        await a.open({ instance: 'b'.repeat(32), kind: 'web', title: 'Bot', url: 'https://w.example/', log: true });
        expect(JSON.parse(opened.at(-1)!)).toMatchObject({ log: true });
        (callbacks.__anotherAppHostLog as (l: string, level: string, line: string) => void)('app-2', 'warning', '[webapp Bot] warning log suppressed 4 more lines');
        expect(out.at(-1)).toEqual(['warning', '[webapp Bot] warning log suppressed 4 more lines']);
    });
});

describe('the messages', () => {
    it('reads the frame’s console, the chrome’s log events and the init’s switch, checked', () => {
        expect(readFrameMessage({ webxdc: 'console', level: 'warning', text: 'a\u0000b' })).toEqual({ kind: 'console', level: 'warning', text: 'ab' });
        expect(readFrameMessage({ webxdc: 'console', level: 'shout', text: 'x' })).toEqual({ kind: 'console', level: 'log', text: 'x' });
        expect(readFrameMessage({ webxdc: 'console', level: 'log' })).toBeNull();
        expect(readToMain(JSON.stringify({ t: 'log', level: 'error', event: 'frame-error', url: 'https://w.example/', status: 7, message: 'x' }))).toEqual({
            t: 'log',
            level: 'error',
            event: 'frame-error',
            url: 'https://w.example/',
            status: 7,
            message: 'x',
        });
        expect(readToMain(JSON.stringify({ t: 'log', status: 100000 }))).toMatchObject({ level: 'log', event: 'event', status: 0, message: '' });
        const init = (log: unknown) => readToChrome(JSON.stringify({ t: 'init', name: 'x', labels: {}, log }));
        expect(init(true)).toMatchObject({ log: true });
        expect(init('yes')).not.toHaveProperty('log');
    });
});

describe('webxdc.js', () => {
    function run(log: boolean) {
        const posted: unknown[] = [];
        const listeners = new Map<string, (ev: unknown) => void>();
        const said: unknown[][] = [];
        const win = {
            parent: { postMessage: (m: unknown) => posted.push(m) },
            document: { addEventListener: () => undefined, createElement: () => ({}), body: { appendChild: () => undefined } },
            console: { log: (...a: unknown[]) => said.push(a), warn: (...a: unknown[]) => said.push(a), error: (...a: unknown[]) => said.push(a) },
            addEventListener: (type: string, fn: (ev: unknown) => void) => listeners.set(type, fn),
        };
        const config = JSON.parse(webxdcScript({ selfAddr: 'a', selfName: 'n', isAppSender: false, log }).replace(/^[\s\S]*\)\(window, /, '').replace(/\);\s*$/, '')) as unknown;
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        (new Function(`return (${WEBXDC_API});`)() as (w: unknown, c: unknown) => void)(win, config);
        return { win, posted, listeners, said };
    }

    it('tells the chrome the app’s console while the log is watched, and still says it', () => {
        const { win, posted, listeners, said } = run(true);
        win.console.warn('low', { n: 1 });
        win.console.error(new Error('boom'));
        listeners.get('error')!({ message: 'x is not defined', filename: 'webxdc://i/app.js', lineno: 3 });
        listeners.get('unhandledrejection')!({ reason: 'nope' });
        expect(posted).toEqual([
            { webxdc: 'console', level: 'warning', text: 'low {"n":1}' },
            { webxdc: 'console', level: 'error', text: 'Error: boom' },
            { webxdc: 'console', level: 'error', text: 'uncaught: x is not defined at webxdc://i/app.js:3' },
            { webxdc: 'console', level: 'error', text: 'unhandled rejection: nope' },
        ]);
        expect(said).toHaveLength(2);
        for (let i = 0; i < CONSOLE_POSTS + 10; i++) win.console.log(i);
        expect(posted).toHaveLength(CONSOLE_POSTS);
    });

    it('leaves the console alone when it is not', () => {
        const { win, posted, listeners } = run(false);
        win.console.log('x');
        expect(posted).toEqual([]);
        expect(listeners.has('unhandledrejection')).toBe(false);
    });
});

describe('the chrome', () => {
    async function chrome(kind: 'xdc' | 'web', frame: string) {
        const el = document.createElement('aim-apphost-chrome') as AimApphostChrome;
        const up: Array<Record<string, unknown>> = [];
        el.link = { post: (m) => up.push(JSON.parse(m) as Record<string, unknown>) };
        el.kind = kind;
        el.frame = frame;
        document.body.append(el);
        await el.updateComplete;
        return { el, up, logs: () => up.filter((m) => m.t === 'log') };
    }
    const init = (log: boolean) => JSON.stringify({ t: 'init', name: 'App', icon: '', sender: '', source: '', labels: {}, ...(log ? { log: true } : {}) });

    it('draws no frame before the init, then tells what the frame did only when the log is watched', async () => {
        const xdc = `webxdc://${'d'.repeat(32)}.localhost/index.html`;
        const on = await chrome('xdc', xdc);
        expect(on.el.shadowRoot!.querySelector('iframe')).toBeNull();
        on.el.receive(init(true));
        await on.el.updateComplete;
        const win = on.el.shadowRoot!.querySelector('iframe')!;
        win.dispatchEvent(new Event('load'));
        window.dispatchEvent(new MessageEvent('message', { data: { webxdc: 'console', level: 'error', text: 'bad' }, source: win.contentWindow as unknown as Window }));
        expect(on.logs().map((m) => [m.level, m.event, m.url, m.message])).toEqual([
            ['info', 'frame-load', xdc, 'loaded (a refused page loads too: the parent cannot tell)'],
            ['error', 'console', '', 'bad'],
        ]);

        const off = await chrome('xdc', xdc);
        off.el.receive(init(false));
        await off.el.updateComplete;
        off.el.shadowRoot!.querySelector('iframe')!.dispatchEvent(new Event('load'));
        window.dispatchEvent(new MessageEvent('message', { data: { webxdc: 'console', level: 'error', text: 'bad' }, source: off.el.shadowRoot!.querySelector('iframe')!.contentWindow as unknown as Window }));
        expect(off.logs()).toEqual([]);
    });

    it('notes a web app that never says it is ready, its address bare', async () => {
        vi.useFakeTimers();
        try {
            const web = await chrome('web', 'https://w.example/app?x=1#tgWebAppData=secret');
            web.el.receive(init(true));
            vi.advanceTimersByTime(READY_WAIT_MS + 1);
            expect(web.logs().at(-1)).toMatchObject({ level: 'warning', event: 'timeout', url: 'https://w.example/app' });
        } finally {
            vi.useRealTimers();
        }
    });
});
