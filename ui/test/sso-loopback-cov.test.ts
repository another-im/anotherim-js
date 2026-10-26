// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { loopbackHost } from '../src/state/sso.js';
import { flush } from './fake-transport.js';

/*
 * The desktop shell's loopback host on Tauri's own bridge (its default
 * `invoke`, loaded on first use): listen, expect, open the system browser
 * and wait; cancel with nothing listening is no error; and the Android
 * shell's link opener in place of the system browser.
 */

const BROKER = 'https://sso.example.ee';
const invoked: Array<[string, unknown]> = [];

beforeEach(() => {
    mockIPC((cmd, args) => {
        invoked.push([cmd, args]);
        if (cmd === 'sso_listen') return 'http://127.0.0.1:5000/callback';
        if (cmd === 'sso_wait') return 'http://127.0.0.1:5000/callback?code=c&state=s';
        if (cmd === 'sso_cancel') throw new Error('nothing listening');
        return null;
    });
});

afterEach(() => {
    clearMocks();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    invoked.length = 0;
});

describe("the shell's loopback host, on Tauri's own bridge", () => {
    const http = { httpRequest: async () => ({ status: 200, body: '', url: '' }) } as never;

    it('listens, opens the system browser and waits, through the Tauri API loaded once', async () => {
        const h = loopbackHost(http, undefined, undefined);
        expect(await h.prepare('st', BROKER)).toBe('http://127.0.0.1:5000/callback');
        await h.expect!('st');
        expect(await h.open('https://sso.example.ee/v1/authorize?x')).toBe('http://127.0.0.1:5000/callback?code=c&state=s');
        expect(invoked).toEqual([
            ['sso_listen', { state: 'st' }],
            ['sso_expect', { state: 'st' }],
            ['sso_open', { url: 'https://sso.example.ee/v1/authorize?x' }],
            ['sso_wait', {}],
        ]);
    });

    it('stops listening on cancel, a shell with nothing to stop being no error', async () => {
        const h = loopbackHost(http, undefined, undefined);
        h.cancel();
        await flush();
        expect(invoked.map(([c]) => c)).toEqual(['sso_cancel']);
    });

    it("opens the page through the Android shell's link opener instead, and says what it refused", async () => {
        const opened: string[] = [];
        let reply = '';
        const h = loopbackHost(http, undefined, (url) => (opened.push(url), reply));
        await h.show!('https://a/1');
        expect(opened).toEqual(['https://a/1']);
        expect(invoked).toEqual([]);
        reply = 'error:no activity';
        await expect(h.show!('https://a/2')).rejects.toThrow('no activity');
        reply = 'error:';
        await expect(h.show!('https://a/3')).rejects.toThrow('no browser');
    });
});
