// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { connectivity } from '../src/state/connectivity.js';
import { accountsState } from '../src/state/accounts.js';
import { AimConnectionMark, AimConnectionNotice } from '../src/views/connection-notice.js';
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

/** The notice's words, its buttons left out. */
function words(el: HTMLElement): string {
    return el.shadowRoot?.querySelector('.words')?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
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

    it('says nothing while an account waits to reconnect or connects again -- no reconnecting box (the user, 2026-11-22)', async () => {
        const { transport, conn } = await setup();
        transport.event('conn', 'ConnError', { acc: ACC, message: 'connection reset' });
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 5000, attempt: 2 });
        expect(conn.trouble).toBeNull();
        vi.advanceTimersByTime(10_000);
        expect(conn.trouble).toBeNull();
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        vi.advanceTimersByTime(10_000);
        transport.event('conn', 'State', { acc: ACC, state: 'authenticating' });
        expect(conn.trouble).toBeNull();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(conn.trouble).toBeNull();
    });

    it('keeps a refused sign-in on show while other accounts reconnect, and counts only what it shows', async () => {
        const { transport, conn } = await setup([ACC, OTHER, 'three@another.im']);
        transport.event('conn', 'AuthError', { acc: 'three@another.im', message: 'not-authorized' });
        transport.event('conn', 'State', { acc: 'three@another.im', state: 'disconnected' });
        transport.event('conn', 'State', { acc: OTHER, state: 'waiting', retry_in: 9000, attempt: 1 });
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', acc: 'three@another.im', error: 'not-authorized', count: 1 });
    });

    it('sets no timer: nothing counts down any more', async () => {
        const { transport, conn } = await setup();
        let ticks = 0;
        conn.subscribe(() => ticks++);
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 30_000, attempt: 1 });
        ticks = 0;
        vi.advanceTimersByTime(10_000);
        expect(ticks).toBe(0);
    });
});

describe('<aim-connection-notice>', () => {
    it('is hidden while connected, while an account reconnects and while it has no network (the user, 2026-11-22)', async () => {
        const { transport, store, conn } = await setup([ACC, OTHER]);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        const el = await mount(store);
        expect(el.hidden).toBe(true);
        transport.event('conn', 'ConnError', { acc: OTHER, message: 'connection refused' });
        transport.event('conn', 'State', { acc: OTHER, state: 'waiting', retry_in: 15000, attempt: 1 });
        await el.updateComplete;
        expect(el.hidden).toBe(true);
        expect(el.shadowRoot!.querySelector('.bubble')).toBeNull();
        // The runner's own word: the account's dot says it, the corner nothing.
        transport.event('conn', 'State', { acc: OTHER, state: 'offline' });
        transport.event('conn', 'State', { acc: ACC, state: 'offline' });
        await el.updateComplete;
        expect(conn.trouble).toBeNull();
        expect(el.hidden).toBe(true);
        expect(el.shadowRoot!.querySelector('.bubble')).toBeNull();
        expect(accountsState(store).connState(OTHER)).toBe('offline');
        transport.event('conn', 'State', { acc: OTHER, state: 'connected' });
        await el.updateComplete;
        expect(el.hidden).toBe(true);
    });

    it('keeps a refused sign-in on show while others are offline or waiting, and counts only it', async () => {
        const { transport, store, conn } = await setup([ACC, OTHER, 'three@another.im']);
        transport.event('conn', 'AuthError', { acc: 'three@another.im', message: 'not-authorized' });
        transport.event('conn', 'State', { acc: 'three@another.im', state: 'disconnected' });
        transport.event('conn', 'State', { acc: OTHER, state: 'offline' });
        transport.event('conn', 'State', { acc: ACC, state: 'waiting', retry_in: 3000, attempt: 1 });
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', acc: 'three@another.im', count: 1 });
        const el = await mount(store);
        expect(words(el)).toBe('Sign-in failed three');
    });

    it('says sign-in failed without a retry, and nothing once it connects again', async () => {
        const { transport, store } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        const el = await mount(store);
        expect(words(el)).toBe('Sign-in failed');
        expect(el.shadowRoot!.querySelector('button.retry')).toBeNull();
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        vi.advanceTimersByTime(5000);
        await el.updateComplete;
        expect(el.hidden).toBe(true);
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
        expect(words(el)).toBe('Another session took over');
        expect(el.shadowRoot!.querySelector('button.settings')).toBeNull();
        expect(el.shadowRoot!.querySelector('.bubble')!.getAttribute('title')).toBe(why);
        // libtacky connects again only when asked: the button asks.
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.reconnect')!.click();
        await flush();
        expect(transport.calls('account', 'enable').map(([a]) => a)).toEqual([{ acc: ACC }]);
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        await el.updateComplete;
        expect(conn.trouble?.replaced ?? false).toBe(false);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized' });
        await el.updateComplete;
        expect(words(el)).toBe('Sign-in failed');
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
        expect(words(el)).toContain('This device needs to be linked again');
        const button = el.shadowRoot!.querySelector<HTMLButtonElement>('button.relink')!;
        expect(button.textContent!.trim()).toBe('Link this device again');
        button.click();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['relink-device', { acc: ACC }]]);
        // A refusal without the flag (a password account's) is the plain one;
        // a Tcl 0 is no flag either.
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized', relink: 0 });
        await el.updateComplete;
        expect(words(el)).toBe('Sign-in failed');
        expect(el.shadowRoot!.querySelector('button.relink')).toBeNull();
        expect(conn.trouble?.relink).toBe(false);
    });

    it('asks for the password, and offers no new code, where the server takes no sign-in by link (libtacky 1.5-rc3)', async () => {
        const { transport, store, conn } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'the token cannot be used here', code: 'TOKEN_UNUSABLE', relink: 0 });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', acc: ACC, relink: false, code: 'TOKEN_UNUSABLE' });
        const el = await mount(store);
        expect(words(el)).toBe('Password needed This server does not accept a sign-in by link here. Use your password.');
        expect(el.shadowRoot!.querySelector('button.relink')).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.settings')!.click();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['account', { acc: ACC, card: 'account' }]]);
    });

    it('offers the password while a linked device waits for a network that takes its token, through every try, and goes with the connection (libtacky 1.5)', async () => {
        const { transport, store, conn } = await setup();
        const waits = { acc: ACC, message: 'authentication failed: the FAST token needs SASL2; nothing was sent', code: 'TOKEN_UNUSABLE' };
        transport.event('conn', 'ConnError', waits);
        transport.event('conn', 'State', { acc: ACC, state: 'waiting' });
        const el = await mount(store);
        const said = 'Password needed This network does not let a linked device sign in. Still trying.';
        expect(words(el)).toBe(said);
        expect(conn.trouble).toMatchObject({ kind: 'token-waits', relink: false });
        expect(el.shadowRoot!.querySelector('.refused, button.relink, button.reconnect')).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.settings')!.click();
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['account', { acc: ACC, card: 'account' }]]);
        // It goes on trying: the notice stands still meanwhile, and its x holds over the next failure.
        for (const state of ['connecting', 'authenticating']) {
            transport.event('conn', 'State', { acc: ACC, state });
            await el.updateComplete;
            expect([el.hidden, words(el)]).toEqual([false, said]);
        }
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.dismiss')!.click();
        transport.event('conn', 'ConnError', waits);
        await el.updateComplete;
        expect(el.hidden).toBe(true);
        expect(conn.dismissedTrouble).toMatchObject({ kind: 'token-waits' });
        conn.show(ACC);
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await el.updateComplete;
        expect([el.hidden, conn.trouble, conn.dismissedTrouble]).toEqual([true, null, null]);
        // Another failure to connect says nothing, and ends this one.
        transport.event('conn', 'ConnError', waits);
        transport.event('conn', 'ConnError', { acc: ACC, message: 'connection refused' });
        expect(conn.trouble).toBeNull();
        // A refusal is a refusal.
        transport.event('conn', 'ConnError', waits);
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized' });
        expect(conn.trouble).toMatchObject({ kind: 'auth-error', code: '' });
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

    it('opens no camera for a refusal that comes after the sheet closed', async () => {
        const { transport, store } = await setup();
        (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
            detect = async () => [];
        };
        const getUserMedia = vi.fn(async () => Object.assign(new MediaStream(), { getTracks: () => [{ stop() {} }] }));
        Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
        try {
            const sheet = new AimRelinkSheet();
            sheet.store = store;
            sheet.acc = ACC;
            sheet.done = vi.fn();
            document.body.appendChild(sheet);
            await flush();
            expect(getUserMedia).toHaveBeenCalledTimes(1);
            const uri = deviceLoginUri({ jid: ACC, token: 'eA==', ua: 'u', mech: 'HT-SHA-256-NONE' });
            const using = sheet.use(uri, true);
            await flush();
            sheet.remove();
            transport.fail('account', 'add_from_uri', 'not-authorized');
            expect(await using).toBe(false);
            await flush();
            expect(getUserMedia).toHaveBeenCalledTimes(1);
        } finally {
            delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
        }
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
            expect(text(sheet)).toContain('Not authorized');
            sheet.remove();
        } finally {
            delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
        }
    });
});

describe('the refused sign-in notice: its x, its mark, its way to the fix (0.9.6, desu)', () => {
    async function mark(store: Store): Promise<AimConnectionMark> {
        const el = new AimConnectionMark();
        el.store = store;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('says the server has no SASL2 and nothing was sent, and opens the account settings at the password, not the switch', async () => {
        const { transport, store, conn } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'authentication failed: no SASL2', code: 'SASL2_REQUIRED' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble).toMatchObject({ acc: ACC, code: 'SASL2_REQUIRED' });
        const el = await mount(store);
        expect(words(el)).toBe('The server has no modern sign-in Nothing was sent.');
        const open = vi.spyOn(store.ui, 'open');
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.settings')!.click();
        expect(open).toHaveBeenCalledWith('account', { acc: ACC, card: 'account' });
    });

    it('says a sign-in was stopped and may be an attack, in sight, offering another try and nothing about the password or to turn off', async () => {
        const { transport, store, conn } = await setup();
        // A linked device's too: no word of linking it again, whatever the refusal says of its token.
        transport.event('conn', 'AuthError', { acc: ACC, message: 'authentication failed: the server saw another TLS version', code: 'DOWNGRADE_REFUSED', relink: 1 });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble).toMatchObject({ acc: ACC, code: 'DOWNGRADE_REFUSED', relink: false });
        const el = await mount(store);
        // Both lines are text in the bar, not a tooltip.
        expect(words(el)).toBe('Sign-in stopped This may be an attack on the connection. Your password was not sent.');
        expect(text(el)).not.toMatch(/turn off|wrong|forget/i);
        expect([...el.shadowRoot!.querySelectorAll('button')].map((b) => b.className)).toEqual(['retry reconnect', 'dismiss']);
        // Nothing tries again by itself; the button does, once.
        const tries = () => transport.calls('account', 'enable').length;
        const before = tries();
        await new Promise((r) => setTimeout(r, 30));
        expect(tries()).toBe(before);
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.reconnect')!.click();
        await vi.waitFor(() => expect(tries()).toBe(before + 1));
    });

    it('says the server needs SASL2 for SASL2_ONLY, and opens the password for any other refusal', async () => {
        const { transport, store } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'x', code: 'SASL2_ONLY' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        const el = await mount(store);
        expect(words(el)).toBe('The server needs modern sign-in Turn on "Modern sign-in protocol".');
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        await el.updateComplete;
        expect(words(el)).toBe('Sign-in failed');
        const open = vi.spyOn(store.ui, 'open');
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.settings')!.click();
        expect(open).toHaveBeenCalledWith('account', { acc: ACC, card: 'account' });
    });

    it('says a pinned certificate refused the weaker sign-in, and opens the account settings at the switch', async () => {
        const { transport, store, conn } = await setup();
        transport.event('conn', 'AuthError', { acc: ACC, message: 'authentication failed: the certificate is only pinned', code: 'CERT_PINNED_ONLY' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        expect(conn.trouble).toMatchObject({ acc: ACC, code: 'CERT_PINNED_ONLY' });
        const el = await mount(store);
        expect(words(el)).toBe('Weaker sign-in refused Only you trust this server’s certificate. Ask its admin, or turn off "Modern sign-in protocol".');
        const open = vi.spyOn(store.ui, 'open');
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.settings')!.click();
        expect(open).toHaveBeenCalledWith('account', { acc: ACC, card: 'sasl2' });
    });

    it('puts the notice away with its x, keeps it away over the same refusal again, and the mark brings it back', async () => {
        const { transport, store, conn } = await setup();
        const refuse = (message = 'no SASL2') => {
            transport.event('conn', 'AuthError', { acc: ACC, message, code: 'SASL2_REQUIRED' });
            transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        };
        refuse();
        const el = await mount(store);
        const m = await mark(store);
        expect(m.shadowRoot!.querySelector('button.mark')).toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.dismiss')!.click();
        await el.updateComplete;
        await m.updateComplete;
        expect(el.hidden).toBe(true);
        expect(conn.trouble).toBeNull();
        expect(conn.dismissedTrouble).toMatchObject({ acc: ACC });
        expect(m.shadowRoot!.querySelector('button.mark')!.getAttribute('title')).toBe('The server has no modern sign-in');

        // A reconnect refused the same way: still away.
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        refuse();
        await el.updateComplete;
        expect(el.hidden).toBe(true);

        // The mark: the notice is back, the mark gone.
        m.shadowRoot!.querySelector<HTMLButtonElement>('button.mark')!.click();
        await el.updateComplete;
        await m.updateComplete;
        expect(el.hidden).toBe(false);
        expect(m.shadowRoot!.querySelector('button.mark')).toBeNull();

        // Away again, then another refusal's words: it shows.
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.dismiss')!.click();
        transport.event('conn', 'State', { acc: ACC, state: 'connecting' });
        transport.event('conn', 'AuthError', { acc: ACC, message: 'not-authorized' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        await el.updateComplete;
        expect(words(el)).toBe('Sign-in failed');

        // Connected: nothing put away is remembered.
        el.shadowRoot!.querySelector<HTMLButtonElement>('button.dismiss')!.click();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        expect(conn.dismissedTrouble).toBeNull();
        refuse();
        await el.updateComplete;
        expect(el.hidden).toBe(false);
    });
});
