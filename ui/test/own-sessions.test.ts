// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { accountsState } from '../src/state/accounts.js';
import type { AimOwnSessions } from '../src/views/own-sessions.js';
import '../src/views/own-sessions.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * My profile's sessions card (views/own-sessions.ts), read only: XEP-0494's
 * clients where `clients supported` says so, online now and signed in
 * apart, this device marked by the JID libtacky bound; on a server without
 * XEP-0494, our online resources and a line saying so.
 */

const ACC = 'ann@another.im';
const HOUR = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

async function mounted(connected = true) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, t] of transport.calls('setting', 'get')) transport.deliver(['result', t!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    transport.answer('chatlist', 'get', []);
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    accountsState(store);
    if (connected) transport.event('conn', 'State', { acc: ACC, state: 'connected' });
    await flush();
    transport.sent = [];
    const el = document.createElement('aim-own-sessions') as AimOwnSessions;
    el.store = store;
    el.acc = ACC;
    document.body.appendChild(el);
    await el.updateComplete;
    const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    const qa = (sel: string) => [...el.shadowRoot!.querySelectorAll<HTMLElement>(sel)];
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, q, qa, redraw };
}

const RESOURCES: Record<string, JsonValue> = {
    'another.im.BFX9S-6ohC': { show: '', status: '', priority: 0, idle_since: 0, client_form: 'pc', client: { name: 'another.im' } },
    'another.im.Rk2vX0aQ-p': { show: 'away', status: '', priority: 0, idle_since: 0, client_form: 'phone', client: { name: 'another.im' } },
};

function clients(now = Date.now()): JsonValue[] {
    return [
        { id: 'client/ua-phone', type: 'session', connected: true, first_seen: iso(now - 48 * HOUR), last_seen: iso(now), software: 'another.im', device: 'Pixel 8', auth: ['password', 'fast'], permission: 'unrestricted' },
        { id: 'client/ua-1234', type: 'session', connected: true, first_seen: iso(now - 400 * HOUR), last_seen: iso(now), software: 'another.im', device: '', auth: ['password'], permission: 'unrestricted' },
        { id: 'client/ua-gajim', type: 'session', connected: false, first_seen: '', last_seen: iso(now - 3 * HOUR), software: 'Gajim', device: 'Work laptop (Windows)', auth: ['password'], permission: 'unrestricted' },
        { id: 'grant/g1', type: 'access', connected: false, first_seen: '', last_seen: '', software: 'REST client', device: '', auth: ['grant'], permission: 'normal' },
    ];
}

/** Answer which one is this device, then the two lists. */
async function answer(transport: Awaited<ReturnType<typeof mounted>>['transport'], list: JsonValue[] | string | false, redraw: () => Promise<void>) {
    transport.answer('conn', 'bound_jid', `${ACC}/another.im.BFX9S-6ohC`);
    transport.answer('account', 'user_agent_id', 'ua-1234');
    await flush();
    await flush();
    transport.answer('clients', 'supported', list !== false);
    transport.answer('presence', 'resources', RESOURCES);
    await flush();
    if (typeof list === 'string') transport.fail('clients', 'list', list);
    else if (list !== false) transport.answer('clients', 'list', list);
    await redraw();
    await redraw();
}

describe('<aim-own-sessions>', () => {
    it('lists the online sessions and the signed-in ones apart, this device first and marked, with nothing to end them', async () => {
        const { transport, q, qa, el, redraw } = await mounted();
        expect(q('.loading')!.textContent).toContain('Loading sessions…');
        expect(transport.calls('conn', 'bound_jid').map(([a]) => a)).toEqual([{ acc: ACC }]);
        await answer(transport, clients(), redraw);
        expect(transport.calls('clients', 'list').map(([a]) => a)).toEqual([{ acc: ACC }]);
        expect(q('.card.sessions h3')!.textContent!.trim()).toBe('Sessions');
        expect(qa('.group').map((g) => g.textContent!.trim())).toEqual(['Online now', 'Signed in, not connected']);
        const online = qa('.online li.session');
        expect(online.map((r) => r.dataset.id)).toEqual(['client/ua-1234', 'client/ua-phone']);
        expect(online[0]!.classList.contains('here')).toBe(true);
        expect(online[0]!.querySelector('.here-chip')!.textContent!.trim()).toBe('this device');
        expect(online[1]!.querySelector('.name')!.textContent).toContain('Pixel 8');
        expect(online[1]!.querySelector('.status')!.textContent!.trim()).toBe('Online');
        expect(online[1]!.querySelector('.details')!.textContent).toContain('Signed in');
        const signed = qa('.signed-in li.session');
        expect(signed.map((r) => r.dataset.id)).toEqual(['client/ua-gajim', 'grant/g1']);
        expect(signed[0]!.querySelector('.status')!.textContent!.trim()).toBe('Last seen 3 hours ago');
        expect(signed[0]!.querySelector('.details')!.textContent!.trim()).toBe('Windows');
        expect(signed[1]!.querySelector('.status')!.textContent!.trim()).toBe('Not connected');
        // Read only (the user, 2026-10-27): no button on any line, nothing revoked.
        expect(qa('button')).toEqual([]);
        expect(q('.unmanaged')).toBeNull();
        expect(transport.calls('clients', 'revoke')).toEqual([]);
        el.remove();
    });

    it('falls back to our online resources where the server lists no clients, and says so; and where the list fails', async () => {
        const { transport, q, qa, el, redraw } = await mounted();
        await answer(transport, false, redraw);
        expect(transport.calls('clients', 'list')).toEqual([]);
        expect(qa('.group').map((g) => g.textContent!.trim())).toEqual(['Online now']);
        const rows = qa('.online li.session');
        expect(rows.map((r) => [r.title, r.classList.contains('here')])).toEqual([
            ['another.im.BFX9S-6ohC', true],
            ['another.im.Rk2vX0aQ-p', false],
        ]);
        expect(rows[1]!.querySelector('.status')!.textContent!.trim()).toBe('Away');
        expect(rows[1]!.querySelector('.details')!.textContent!.trim()).toBe('Phone');
        expect(q('.unmanaged')!.textContent).toContain("Your server doesn't list sessions");
        // Supported, but the list fails this time: the same.
        transport.event('presence', 'Changed', { acc: ACC, jid: ACC, show: '', status: '' });
        await flush();
        transport.answer('clients', 'supported', true);
        transport.answer('presence', 'resources', RESOURCES);
        await flush();
        transport.fail('clients', 'list', 'Listing the clients failed');
        await redraw();
        expect(qa('.online li.session')).toHaveLength(2);
        expect(q('.unmanaged')).not.toBeNull();
        el.remove();
    });

    it('reads again when our presence moves and when this device binds anew, and asks to connect while offline', async () => {
        const { transport, q, el, redraw } = await mounted(false);
        expect(q('.offline')!.textContent).toContain('Connect to see your sessions.');
        await answer(transport, clients(), redraw);
        transport.sent = [];
        transport.event('presence', 'Changed', { acc: ACC, jid: ACC, show: 'away', status: '' });
        await flush();
        expect(transport.calls('clients', 'supported')).toHaveLength(1);
        expect(transport.calls('conn', 'bound_jid')).toHaveLength(0);
        transport.event('presence', 'Changed', { acc: ACC, jid: 'reed@example.net', show: 'away', status: '' });
        await flush();
        expect(transport.calls('clients', 'supported')).toHaveLength(1);
        transport.event('conn', 'Bound', { acc: ACC, jid: `${ACC}/another.im.NEW` });
        await flush();
        expect(transport.calls('conn', 'bound_jid')).toHaveLength(1);
        transport.event('conn', 'Bound', { acc: ACC, jid: '' });
        await flush();
        expect(transport.calls('conn', 'bound_jid')).toHaveLength(1);
        el.remove();
    });
});
