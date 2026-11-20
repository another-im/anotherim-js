// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { CONNECTING_GRACE_MS, connectivity } from '../src/state/connectivity.js';
import { AimConnectionNotice } from '../src/views/connection-notice.js';
import { AimRelinkSheet } from '../src/views/relink-sheet.js';
import { deviceLoginUri } from '../src/protocol/xmpp-uri.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'me@another.im';
const OTHER = 'two@another.im';

/** A store whose account list and enabled set have both answered. */
async function setup(enabled: string[] = [ACC]) {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-09-24T12:00:00Z'));
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const conn = connectivity(store);
    const lists = transport.calls('account', 'list');
    transport.deliver(['result', lists[0]![1]!, enabled]); // {enabled: 1}
    transport.deliver(['result', lists[1]![1]!, enabled]); // all
    await flush();
    return { transport, store, conn };
}

function text(el: HTMLElement): string {
    return el.shadowRoot?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

async function mount(store: Store): Promise<AimConnectionNotice> {
    const el = new AimConnectionNotice();
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

afterEach(() => {
    document.body.replaceChildren();
    vi.useRealTimers();
});

describe('Connectivity', () => {
    it('says nothing while the account is connected, and nothing for a disabled one', async () => {
        const { transport, conn } = await setup([ACC]);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(conn.trouble).toBeNull();
        transport.event('account', 'Disabled', { acc: ACC });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble).toBeNull();
    });

    it('counts down from the wait the backend announced and ticks once a second', async () => {
        const { transport, conn } = await setup();
        const seen: number[] = [];
        conn.subscribe(() => seen.push(conn.trouble?.seconds ?? -1));
        transport.event('conn', 'ConnError', { acc: ACC, message: 'connection reset' });
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 5000, attempt: 2 });
        expect(conn.trouble).toMatchObject({ kind: 'reconnecting', acc: ACC, seconds: 5, attempt: 2, error: 'connection reset', count: 1 });
        vi.advanceTimersByTime(2000);
        expect(conn.trouble?.seconds).toBe(3);
        vi.advanceTimersByTime(3500);
        expect(conn.trouble?.seconds).toBe(0);
        expect(seen.filter((s) => s >= 0).length).toBeGreaterThanOrEqual(5);
        // The dial that follows is a reconnect, so it shows at once.
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        expect(conn.trouble).toMatchObject({ kind: 'connecting', attempt: 2 });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(conn.trouble).toBeNull();
        expect(conn.trouble).toBeNull();
    });

    it('lets a first connect run for a moment before it is worth a bubble', async () => {
        const { transport, conn } = await setup();
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        expect(conn.trouble).toBeNull();
        vi.advanceTimersByTime(CONNECTING_GRACE_MS + 100);
        expect(conn.trouble).toMatchObject({ kind: 'connecting', attempt: 0 });
        transport.event('conn', 'State', { acc: ACC, state: 'authenticating' });
        // A step of the same handshake does not restart the grace.
        expect(conn.trouble).toMatchObject({ kind: 'connecting' });
    });

    it('prefers the soonest wait over a connect and a connect over a refused sign-in, and counts them', async () => {
        const { transport, conn } = await setup([ACC, OTHER, 'three@another.im']);
        transport.event('conn', 'AuthError', { acc: 'three@another.im', message: 'not-authorized' });
        transport.event('conn', 'State', { acc: 'three@another.im', state: 'disconnected' });
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', acc: 'three@another.im', error: 'not-authorized' });
        transport.event('conn', 'State', { acc: OTHER, state: 'waiting', retry_in: 9000, attempt: 1 });
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 3000, attempt: 1 });
        expect(conn.trouble).toMatchObject({ kind: 'reconnecting', acc: ACC, seconds: 3, count: 3 });
    });

    it('ticks only while a countdown can change, and not while the window is hidden (review J5)', async () => {
        const { transport, conn } = await setup();
        let ticks = 0;
        conn.subscribe(() => ticks++);
        const hidden = (v: boolean) => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => v });
            document.dispatchEvent(new Event('visibilitychange'));
        };
        try {
            transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 30_000, attempt: 1 });
            ticks = 0;
            vi.advanceTimersByTime(3000);
            expect(ticks).toBe(3);
            // Hidden: silence however long it waits.
            hidden(true);
            ticks = 0;
            vi.advanceTimersByTime(10_000);
            expect(ticks).toBe(0);
            // Shown again: the bubble reads the clock at once and counts on.
            ticks = 0;
            hidden(false);
            expect(ticks).toBe(1);
            expect(conn.trouble?.seconds).toBe(17);
            vi.advanceTimersByTime(2000);
            expect(ticks).toBe(3);
            // Past the deadline nothing is left to count: the tick stops.
            vi.advanceTimersByTime(20_000);
            expect(conn.trouble?.seconds).toBe(0);
            ticks = 0;
            vi.advanceTimersByTime(10_000);
            expect(ticks).toBe(0);
            // A first connect ticks through its grace only, then the bubble stands still.
            transport.event('conn', 'State', { acc: ACC, state: 'connected' });
            transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
            vi.advanceTimersByTime(CONNECTING_GRACE_MS);
            expect(conn.trouble).toMatchObject({ kind: 'connecting' });
            ticks = 0;
            vi.advanceTimersByTime(10_000);
            expect(ticks).toBe(0);
        } finally {
            hidden(false);
            delete (document as { hidden?: boolean }).hidden;
        }
    });

    it('retry now asks the session to treat it as a network change', async () => {
        const { transport, conn } = await setup();
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 30000, attempt: 3 });
        conn.retryNow(ACC);
        expect(transport.calls('conn', 'network_changed').map(([a]) => a)).toEqual([{ acc: ACC }]);
    });
});

describe('<aim-connection-notice>', () => {
    it('is hidden while connected, shows the countdown and the retry, names the account past one', async () => {
        const { transport, store } = await setup([ACC, OTHER]);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        const el = await mount(store);
        expect(el.hidden).toBe(true);
        transport.event('conn', 'ConnError', { acc: OTHER, message: 'connection refused' });
        transport.event('conn', 'State', { acc: OTHER, state: 'waiting', retry_in: 15000, attempt: 1 });
        await el.updateComplete;
        expect(el.hidden).toBe(false);
        expect(text(el)).toContain('Reconnecting in 15 seconds…');
        expect(text(el)).toContain('two');
        expect(el.shadowRoot!.querySelector('.bubble')!.getAttribute('title')).toBe('connection refused');
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.retry')!.click();
        expect(transport.calls('conn', 'network_changed').map(([a]) => a)).toEqual([{ acc: OTHER }]);
        vi.advanceTimersByTime(14_000);
        await el.updateComplete;
        expect(text(el)).toContain('Reconnecting in 1 second…');
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        await el.updateComplete;
        expect(el.hidden).toBe(true);
    });

    it('says no network, grey and without a retry, while the host says there is none (LIVENESS §9)', async () => {
        const { transport, store, conn } = await setup([ACC]);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        const el = await mount(store);
        expect(el.hidden).toBe(true);
        // The runner's own word, no ConnError before it: nothing to count.
        transport.event('conn', 'State', { acc: ACC, state: 'offline' });
        await el.updateComplete;
        expect(conn.trouble).toMatchObject({ kind: 'offline', acc: ACC, seconds: 0, attempt: 0, count: 1 });
        expect(el.hidden).toBe(false);
        expect(text(el)).toBe('No network');
        expect(el.shadowRoot!.querySelector('.bubble')!.classList.contains('offline')).toBe(true);
        expect(el.shadowRoot!.querySelector('button.retry')).toBeNull();
        // Nothing ticks: the network's return ends it, and the word then
        // becomes the connecting one.
        vi.advanceTimersByTime(5000);
        await el.updateComplete;
        expect(text(el)).toBe('No network');
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await el.updateComplete;
        expect(el.hidden).toBe(true);
    });

    it('a waiting account outranks an offline one, and an offline one a refused sign-in', async () => {
        const { transport, conn } = await setup([ACC, OTHER, 'three@another.im']);
        transport.event('conn', 'AuthError', { acc: 'three@another.im', message: 'not-authorized' });
        transport.event('conn', 'State', { acc: 'three@another.im', state: 'disconnected' });
        transport.event('conn', 'State', { acc: OTHER, state: 'offline' });
        expect(conn.trouble).toMatchObject({ kind: 'offline', acc: OTHER, count: 2 });
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 3000, attempt: 1 });
        expect(conn.trouble).toMatchObject({ kind: 'reconnecting', acc: ACC, count: 3 });
    });

    it('says sign-in failed without a retry, and connecting without one', async () => {
        const { transport, store } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        const el = await mount(store);
        expect(text(el)).toBe('Sign-in failed');
        expect(el.shadowRoot!.querySelector('button.retry')).toBeNull();
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        vi.advanceTimersByTime(CONNECTING_GRACE_MS + 1000);
        await el.updateComplete;
        expect(text(el)).toBe('Connecting…');
    });

    it('says another session took over, not that sign-in failed, when libtacky stopped over sessions replacing this one (RV18 M1)', async () => {
        const { transport, store, conn } = await setup();
        // libtacky 1.2.26: the third <conflict/> within five minutes ends in an
        // <AuthError> that is no refusal of the password; its words follow the
        // stream error's own (session.tcl), so they are not at the start.
        const why =
            'stream error: conflict: Replaced by new connection; replaced by another session 3 times within 5 minutes: not reconnecting';
        transport.event('conn', 'AuthError', { acc: ACC, message: why });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', acc: ACC, replaced: true, relink: false, error: why });
        const el = await mount(store);
        expect(text(el)).toBe('Another session took over Reconnect');
        expect(el.shadowRoot!.querySelector('.bubble')!.getAttribute('title')).toBe(why);
        // libtacky connects again only when asked: the button asks.
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.reconnect')!.click();
        expect(transport.calls('account', 'enable').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        await el.updateComplete;
        expect(conn.trouble?.replaced ?? false).toBe(false);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized' });
        await el.updateComplete;
        expect(text(el)).toBe('Sign-in failed');
        expect(el.shadowRoot!.querySelector('button.reconnect')).toBeNull();
        expect(conn.trouble?.replaced).toBe(false);
    });

    it('reads the replaced flag of a libtacky that sends it, over the words (RV18 M1)', async () => {
        const { transport, conn } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'stream error: conflict', replaced: 1 });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble?.replaced).toBe(true);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'replaced by another session (words only)', replaced: 0 });
        expect(conn.trouble?.replaced).toBe(false);
    });

    it('says a device linked by a code must be linked again, and offers it, when the backend says relink', async () => {
        const { transport, store, conn } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized', relink: true });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', acc: ACC, relink: true });
        expect(conn.needsRelink(ACC)).toBe(true);
        const el = await mount(store);
        expect(text(el)).toContain('This device needs to be linked again');
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button.relink')!;
        expect(button.textContent!.trim()).toBe('Link this device again');
        button.click();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['relink-device', { acc: ACC }]]);
        // A refusal without the flag (a password account's) is the plain one;
        // a Tcl 0 is no flag either.
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized', relink: 0 });
        await el.updateComplete;
        expect(text(el)).toBe('Sign-in failed');
        expect(el.shadowRoot!.querySelector('button.relink')).toBeNull();
        expect(conn.trouble?.relink).toBe(false);
    });

    it('links the device again with a new code: the token replaced, the account enabled, the notice gone', async () => {
        const { transport, store, conn } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, relink: 1 });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble?.relink).toBe(true);
        const sheet = new AimRelinkSheet();
        sheet.store = store;
        sheet.acc = ACC;
        const done = vi.fn();
        sheet.done = done;
        document.body.appendChild(sheet);
        await sheet.updateComplete;

        // Not a code at all, or a code for another account: said, nothing sent.
        expect(await sheet.use('https://example.com')).toBe(false);
        expect(text(sheet)).toContain('That is not a sign-in code.');
        const other = deviceLoginUri({ jid: OTHER, token: 'dG9rZW4=', ua: 'ua1', mech: 'HT-SHA-256-NONE' });
        expect(await sheet.use(other)).toBe(false);
        await sheet.updateComplete;
        expect(text(sheet)).toContain(`That code is for ${OTHER}, not ${ACC}.`);
        expect(transport.calls('account', 'add_from_uri')).toHaveLength(0);

        const uri = deviceLoginUri({ jid: ACC, token: 'bmV3IHRva2Vu', ua: 'ua2', mech: 'HT-SHA-256-NONE' });
        const using = sheet.use(uri);
        expect(transport.calls('account', 'add_from_uri').map(([a]) => a)).toEqual([{ uri }]);
        transport.answer('account', 'add_from_uri', ACC);
        expect(await using).toBe(true);
        expect(transport.calls('account', 'enable').map(([a]) => a)).toEqual([{ acc: ACC }]);
        expect(done).toHaveBeenCalledOnce();
        expect(conn.needsRelink(ACC)).toBe(false);
        expect(conn.trouble).toBeNull();
    });

    it('asks before linking again through a server that is not the account\u2019s, naming it (the audit of 2026-10-27, U2)', async () => {
        const { transport, store } = await setup();
        const sheet = new AimRelinkSheet();
        sheet.store = store;
        sheet.acc = ACC;
        sheet.done = vi.fn();
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        const foreign = deviceLoginUri({ jid: ACC, token: 'eA==', ua: 'u', mech: 'HT-SHA-256-NONE', ws: 'wss://xmpp.evil.example/ws' });
        const using = sheet.use(foreign);
        await flush();
        const d = store.ui.state.dialog;
        expect(d?.type === 'confirm' && d.title).toBe('Link this device again through xmpp.evil.example?');
        expect(d?.type === 'confirm' && d.text).toContain("through xmpp.evil.example, not another.im's own server");
        expect(d?.type === 'confirm' && d.safeFocus).toBe(true);
        if (d?.type === 'confirm') d.resolve(false);
        expect(await using).toBe(false);
        expect(transport.calls('account', 'add_from_uri')).toHaveLength(0);

        // Its own server's endpoint: no question.
        const own = deviceLoginUri({ jid: ACC, token: 'eA==', ua: 'u', mech: 'HT-SHA-256-NONE', ws: 'wss://another.im/ws' });
        void sheet.use(own);
        await flush();
        expect(store.ui.state.dialog).toBeNull();
        expect(transport.calls('account', 'add_from_uri').map(([a]) => a)).toEqual([{ uri: own }]);
    });

    it("keeps the sheet open with the backend's words when the code is refused", async () => {
        const { transport, store } = await setup();
        const sheet = new AimRelinkSheet();
        sheet.store = store;
        sheet.acc = ACC;
        sheet.done = vi.fn();
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        const using = sheet.use(deviceLoginUri({ jid: ACC, token: 'eA==', ua: 'u', mech: 'HT-SHA-256-NONE' }));
        transport.fail('account', 'add_from_uri', 'the link is missing its token');
        expect(await using).toBe(false);
        await sheet.updateComplete;
        expect(text(sheet)).toContain('the link is missing its token');
        expect(sheet.done).not.toHaveBeenCalled();
        expect(transport.calls('account', 'enable')).toHaveLength(0);
    });

    it('does not send a refused code again while the camera is still on it', async () => {
        const { transport, store } = await setup();
        const uri = deviceLoginUri({ jid: ACC, token: 'eA==', ua: 'u', mech: 'HT-SHA-256-NONE' });
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
            detect = async () => [{ rawValue: uri }];
        };
        const getUserMedia = vi.fn(async () => Object.assign(new MediaStream(), { getTracks: () => [{ stop() {} }] }));
        Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
        try {
            const sheet = new AimRelinkSheet();
            sheet.store = store;
            sheet.acc = ACC;
            sheet.done = vi.fn();
            document.body.appendChild(sheet);
            const ready = async () => {
                await flush();
                await sheet.updateComplete;
                const video = sheet.shadowRoot!.querySelector('video');
                if (video) Object.defineProperty(video, 'readyState', { value: 4, configurable: true });
            };
            await ready();
            // setInterval is the fake clock's here (setup).
            vi.advanceTimersByTime(300);
            await flush();
            expect(transport.calls('account', 'add_from_uri')).toHaveLength(1);
            transport.fail('account', 'add_from_uri', 'not-authorized');
            await ready();
            for (let i = 0; i < 3; i++) {
                vi.advanceTimersByTime(300);
                await flush();
            }
            expect(transport.calls('account', 'add_from_uri')).toHaveLength(1);
            expect(text(sheet)).toContain('not-authorized');
            sheet.remove();
        } finally {
            delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
        }
    });
});
