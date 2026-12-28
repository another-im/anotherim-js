// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { shortDeviceName } from '../src/state/sessions.js';
import { accountsState } from '../src/state/accounts.js';
import type { AimOwnSessions } from '../src/views/own-sessions.js';
import type { MenuItem } from '../src/state/ui.js';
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
    transport.answerSettings();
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
    // The privacy choices' read of this device: not left out, or the sheet's own would wait for it (Backend.SHARED).
    if (transport.calls('omemo', 'device_id').length) transport.answer('omemo', 'device_id', 0);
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
        expect(online[0]!.querySelector('.here-chip')!.textContent!.trim()).toBe('This device');
        expect(online[1]!.querySelector('.res-name')!.textContent).toContain('Pixel 8');
        expect(online[1]!.querySelector('.res-name .res-tag')!.textContent).toBe('Pixel 8');
        // In use now: nothing said, as "Devices" says nothing; when it signed in is the line's tooltip.
        expect(online[1]!.querySelector('.res-time')).toBeNull();
        expect(online[1]!.title).toContain('Signed in');
        const signed = qa('.signed-in li.session');
        expect(signed.map((r) => r.dataset.id)).toEqual(['client/ua-gajim', 'grant/g1']);
        expect(signed[0]!.querySelector('.res-time')!.textContent!.trim()).toBe('Last seen 3 hours ago');
        expect(signed[0]!.querySelector('.details')!.textContent!.trim()).toBe('Windows');
        expect(signed[1]!.querySelector('.res-time')!.textContent!.trim()).toBe('Not connected');
        // Read only (the user, 2026-10-27): no button on any line, nothing revoked.
        expect(qa('button')).toEqual([]);
        expect(q('.unmanaged')).toBeNull();
        expect(transport.calls('clients', 'revoke')).toEqual([]);
        el.remove();
    });

    it('draws each session as "Devices" draws a device: the form a glyph with its word as the tooltip, never as text', async () => {
        const { transport, qa, el, redraw } = await mounted();
        await answer(transport, false, redraw);
        const rows = qa('.online li.session');
        expect(rows).toHaveLength(2);
        for (const [r, word, glyph] of [
            [rows[0]!, 'Computer', 'desktop'],
            [rows[1]!, 'Phone', 'smartphone'],
        ] as const) {
            // One `.res` line, the contact page's cells: glyph, name (and the time where there is one).
            const line = r.querySelector('.res')!;
            expect([...line.children].map((c) => c.classList[0])).toEqual(expect.arrayContaining(['res-glyph', 'res-name']));
            const g = line.querySelector('.res-glyph')!;
            expect([g.getAttribute('title'), g.getAttribute('aria-label'), g.querySelector('svg')!.dataset.icon]).toEqual([word, word, glyph]);
            // The word nowhere as text (the user, 2026-11-23: "'Computer' with text while we have icon").
            expect(r.textContent).not.toContain(word);
        }
        expect(rows[0]!.querySelector('.res-time .here-chip')!.textContent!.trim()).toBe('This device');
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
        // Away but no idle time: nothing said, as "Devices"; its form is its glyph's alone.
        expect(rows[1]!.querySelector('.res-time')).toBeNull();
        expect(rows[1]!.querySelector('.details')).toBeNull();
        expect(rows[1]!.querySelector('.res-glyph')!.getAttribute('aria-label')).toBe('Phone');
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
        // Every presence wiped (a fresh session, libtacky 1.2.26): read again, our other devices with it.
        transport.event('presence', 'Changed', { acc: ACC, action: 'clear' });
        await flush();
        expect(transport.calls('clients', 'supported')).toHaveLength(2);
        transport.event('conn', 'Bound', { acc: ACC, jid: `${ACC}/another.im.NEW` });
        await flush();
        expect(transport.calls('conn', 'bound_jid')).toHaveLength(1);
        transport.event('conn', 'Bound', { acc: ACC, jid: '' });
        await flush();
        expect(transport.calls('conn', 'bound_jid')).toHaveLength(1);
        el.remove();
    });

    it('shows a session its OMEMO device key and trust with Verify and Decline, this device its own key alone, a session no device answers to nothing', async () => {
        const { transport, store, q, qa, el, redraw } = await mounted();
        const OWN = '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd';
        const PHONE = '05b7e41c9d20a6f3385c71e0d94a2b6f1e8c03d75a9f4b2c6e1d8a0f37b5c9e2';
        transport.answer('omemo', 'device_id', 4242);
        transport.answer('omemo', 'own_fingerprint', OWN);
        transport.answer('omemo', 'trust_list', [
            { device: 4242, active: true, trust: 'trusted', fingerprint: OWN, label: '' },
            // The phone's label is its session's device name.
            { device: 771003, active: true, trust: 'trusted', verified: false, fingerprint: PHONE, label: 'Pixel 8' },
            // Labelled as no session is named: stays in the Encryption window.
            { device: 771001, active: true, trust: 'undecided', fingerprint: '05aa11bb22cc33dd44ee55ff66007711882299aa33bb44cc55dd66ee77ff8800', label: 'another.im (Qt)' },
        ] as never);
        await answer(transport, clients(), redraw);
        const [here, phone] = qa('.online li.session');
        // This device: the first two groups of its key, folded, and no trust to set.
        expect([...here!.querySelectorAll('.key-peek .groups span')].map((g) => g.textContent)).toEqual(['05c0ffee', '00deadbe']);
        expect(here!.querySelector('.trust')).toBeNull();
        // The phone: its device's key and its trust, the Encryption window's button.
        expect(phone!.querySelector('.key-peek .groups')!.textContent).toContain('05b7e41c');
        const trust = phone!.querySelector<HTMLButtonElement>('button.trust')!;
        expect(trust.textContent!.trim()).toBe('Accepted');
        expect(trust.classList.contains('accepted')).toBe(true);
        // Which key of the Encryption window it marks: its name, dim after the software's, its name and id in
        // the line's tooltip and the button's name (RV18 L1); no third line saying it again.
        expect(phone!.querySelector('.res-name .res-tag')!.textContent).toBe('Pixel 8');
        expect(phone!.title).toContain('Pixel 8 #771003');
        expect(phone!.querySelector('.key-of')).toBeNull();
        expect(trust.getAttribute('aria-label')).toBe('Trust for device Pixel 8 #771003: Accepted');
        // This device, its label the client's own: its #id, a button that renames it.
        expect(here!.querySelector('.res-tag .rename-device')!.textContent!.trim()).toBe('#4242');
        // Gajim (no device so labelled) and the grant: nothing more.
        expect(qa('.signed-in li.session').map((r) => r.querySelector('.omemo'))).toEqual([null, null]);
        // A tap unfolds the whole key, another folds it.
        const peek = phone!.querySelector<HTMLButtonElement>('.key-peek')!;
        expect(peek.getAttribute('aria-expanded')).toBe('false');
        expect(peek.getAttribute('aria-label')).toMatch(/^Show the fingerprint: \S/);
        expect(phone!.querySelector('aim-fingerprint')).toBeNull();
        peek.click();
        await redraw();
        expect(peek.getAttribute('aria-expanded')).toBe('true');
        expect(phone!.querySelector('aim-fingerprint')!.value).toBe(PHONE);
        expect(peek.querySelector('.groups')).toBeNull();
        peek.click();
        await redraw();
        expect(phone!.querySelector('aim-fingerprint')).toBeNull();
        // The trust menu is the Encryption window's own-device one: Verify (the verify window) and Decline,
        // never a trust (our own devices are trusted through the verify window alone).
        const specs: Array<{ items: MenuItem[]; title?: string | undefined }> = [];
        store.ui.menu = (spec) => void specs.push({ items: spec.items.filter((i): i is MenuItem => !!i), title: spec.title });
        trust.click();
        expect(specs.at(-1)!.title).toBe('Pixel 8 #771003');
        expect(specs.at(-1)!.items.map((i) => [i.label, !!i.checked])).toEqual([
            ['Verify', false],
            ['Decline', false],
        ]);
        transport.sent = [];
        specs.at(-1)!.items[0]!.run!();
        expect(transport.calls('verify', 'start').map(([a]) => a)).toEqual([{ acc: ACC, device: 771003 }]);
        expect(transport.calls('omemo', 'trust')).toEqual([]);
        specs.at(-1)!.items[1]!.run!();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([{ acc: ACC, jid: ACC, device: 771003, state: 'untrusted' }]);
        // The verification ends: the new list lands, the row follows.
        transport.event('omemo', 'TrustList', {
            acc: ACC,
            jid: ACC,
            trustList: [
                { device: 4242, active: true, trust: 'trusted', fingerprint: OWN, label: '' },
                { device: 771003, active: true, trust: 'trusted', verified: true, fingerprint: PHONE, label: 'Pixel 8' },
            ],
        });
        await redraw();
        expect(q('.online li.session:nth-child(2) .trust')!.textContent!.trim()).toBe('Verified');
        el.remove();
    });
    it('draws a session in two lines at most: glyph, software, which install and when; then the key, its trust and the details', async () => {
        const { transport, qa, el, redraw } = await mounted();
        const PHONE = '05b7e41c9d20a6f3385c71e0d94a2b6f1e8c03d75a9f4b2c6e1d8a0f37b5c9e2';
        transport.answer('omemo', 'device_id', 4242);
        transport.answer('omemo', 'own_fingerprint', '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd');
        transport.answer('omemo', 'trust_list', [
            // Labelled as every another.im install is until renamed: its #id is what tells it apart.
            { device: 771003, active: true, trust: 'trusted', verified: true, fingerprint: PHONE, label: 'another.im (Js)', resource: 'another.im.Rk2vX0aQ-p' },
        ] as never);
        const now = Date.now();
        const list = clients(now).map((c) =>
            (c as { id: string }).id === 'client/ua-phone' ? { ...(c as Record<string, JsonValue>), device: '', sessions: [{ resource: 'another.im.Rk2vX0aQ-p', state: 'online', ip: '203.0.113.7' }] } : c,
        );
        await answer(transport, list, redraw);
        const [here, phone] = qa('.online li.session');
        for (const r of [here!, phone!]) {
            // The device line and one line under it, nothing more.
            expect([...r.children].map((c) => c.classList[0])).toEqual(['res', 'meta']);
        }
        expect(phone!.querySelector('.res-name')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('another.im #771003');
        expect(phone!.querySelector('.res-tag')!.textContent).toBe('#771003');
        expect(phone!.querySelector('.res-time')).toBeNull();
        const meta = phone!.querySelector('.meta')!;
        expect([...meta.children].map((c) => c.classList[0])).toEqual(['key-peek', 'trust', 'details']);
        expect(meta.querySelector('.trust')!.textContent!.trim()).toBe('Verified');
        expect(meta.querySelector('.details')!.textContent).toBe('203.0.113.7');
        // Signed in, no key: the device line, the details under it.
        const gajim = qa('.signed-in li.session')[0]!;
        expect(gajim.querySelector('.res-tag')!.textContent).toBe('Work laptop (Windows)');
        expect([...gajim.querySelector('.meta')!.children].map((c) => c.classList[0])).toEqual(['details']);
        el.remove();
    });

    it('renames this device in place from its name: Enter sends it, emptied it is its #id again, Escape leaves it', async () => {
        const { transport, q, el, redraw } = await mounted();
        transport.answer('omemo', 'device_id', 4242);
        transport.answer('omemo', 'own_fingerprint', '05c0ffee00deadbeef0123456789abcdef0123456789abcdef0123456789abcd');
        transport.answer('omemo', 'trust_list', [] as never);
        await answer(transport, clients(), redraw);
        q('.here .rename-device')!.click();
        await redraw();
        const field = q('.here .device-label-input') as HTMLInputElement;
        expect(field.value).toBe('');
        expect(field.placeholder).toBe('#4242');
        field.value = '  Desk ';
        field.dispatchEvent(new Event('input'));
        transport.sent = [];
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await redraw();
        expect(transport.calls('omemo', 'set_device_label').map(([a]) => a)).toEqual([{ acc: ACC, label: 'Desk' }]);
        expect(q('.here .rename-device')!.textContent!.trim()).toBe('Desk');
        q('.here .rename-device')!.click();
        await redraw();
        const esc = q('.here .device-label-input') as HTMLInputElement;
        expect(esc.value).toBe('Desk');
        esc.value = 'Not this';
        esc.dispatchEvent(new Event('input'));
        transport.sent = [];
        esc.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        await redraw();
        expect(transport.calls('omemo', 'set_device_label')).toEqual([]);
        q('.here .rename-device')!.click();
        await redraw();
        const empty = q('.here .device-label-input') as HTMLInputElement;
        empty.value = '';
        empty.dispatchEvent(new Event('input'));
        empty.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        await redraw();
        expect(transport.calls('omemo', 'set_device_label').map(([a]) => a)).toEqual([{ acc: ACC, label: '' }]);
        expect(q('.here .rename-device')!.textContent!.trim()).toBe('#4242');
        el.remove();
    });
});

describe('shortDeviceName', () => {
    it("takes off the software's name a device's name repeats, and this client's default label", () => {
        expect(shortDeviceName('anotherim-js: btw, arch', 'anotherim-js')).toBe('btw, arch');
        expect(shortDeviceName('anotherim-js', 'anotherim-js')).toBe('');
        expect(shortDeviceName('another.im (Js)', 'another.im')).toBe('');
        expect(shortDeviceName('another.im (Js) - laptop', '')).toBe('laptop');
        expect(shortDeviceName('  Pixel   8 ', 'another.im')).toBe('Pixel 8');
        // A name that only begins with the same letters is its own.
        expect(shortDeviceName('Gajimbox', 'Gajim')).toBe('Gajimbox');
        expect(shortDeviceName('', 'Gajim')).toBe('');
    });
});
