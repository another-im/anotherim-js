// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { PRIVACY_KEYS, PRIVACY_PRIVATE, normalizeStatus, privacyChoices } from '../src/state/privacy-choices.js';
import { IdleReport } from '../src/state/idle.js';
import { rawEntries } from '../src/state/raw-settings.js';
import { contactsFirst } from '../src/state/presence-gate.js';
import { readers } from '../src/state/readers.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { WAIT } from './timing.js';
import { AimAppShell } from '../src/views/app-shell.js';

/*
 * Each account's privacy choices (libtacky issue #88): read from `setting
 * privacy_status` (its `values` and `sources`), written with -acc, a change
 * from another device told once, and the two cards on the account's page.
 */

const ANN = 'ann@another.im';
const BOB = 'bob@example.org';
const at = (acc: string, key: string) => `${acc}\u001f${key}`;

/** Every frame the page sends, as JSON text. */
function spy(transport: MockTransport): string[] {
    const sent: string[] = [];
    const send = transport.send.bind(transport);
    vi.spyOn(transport, 'send').mockImplementation((frame) => {
        sent.push(JSON.stringify(frame));
        send(frame);
    });
    return sent;
}

/** set_idle frames for `acc` that carry an idle time. */
const idleStamps = (sent: string[], acc: string) => sent.filter((f) => f.includes('set_idle') && f.includes(acc) && !/"since":0\b/.test(f));

async function opened(options: ConstructorParameters<typeof MockTransport>[0] = {}) {
    const transport = new MockTransport({ autoScript: false, accounts: [ANN, BOB], ...options });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const pc = privacyChoices(store);
    await vi.waitFor(() => {
        expect(pc.status(ANN)).not.toBeNull();
        expect(pc.status(BOB)).not.toBeNull();
    }, WAIT);
    return { transport, backend, store, pc };
}

afterEach(() => vi.useRealTimers());

describe('privacy choices per account', () => {
    it('normalizes the wire: string and number flags, missing keys at their unset meaning, no devices', () => {
        const s = normalizeStatus({ joined: '1', local: 0, values: { send_idle: 'false', contacts_first: 1 }, sources: { send_idle: 'account' } } as never);
        expect(s.joined).toBe(true);
        expect(s.local).toBe(false);
        expect(s.devices).toEqual([]);
        expect(s.values.send_idle).toBe(false);
        expect(s.values.contacts_first).toBe(true);
        expect(s.values.send_chat_markers).toBe(true);
        expect(s.sources.send_idle).toBe('account');
        expect(s.sources.send_chat_markers).toBe('default');
        expect(Object.keys(normalizeStatus(null).values).sort()).toEqual([...PRIVACY_KEYS].sort());
    });

    it('decides by the private values before the first answer, then by libtacky\'s values and sources', async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [ANN] });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        const pc = privacyChoices(store);
        expect(pc.values(ANN)).toEqual(PRIVACY_PRIVATE);
        expect(pc.known(ANN)).toBe(false);
        expect(contactsFirst(store, ANN)).toBe(true);
        expect(pc.status(ANN)).toBeNull();
        await backend.start();
        await store.begin();
        await vi.waitFor(() => expect(pc.status(ANN)).not.toBeNull(), WAIT);
        expect(pc.status(ANN)!.sources.send_chat_markers).toBe('default');
        expect(pc.on(ANN, 'send_chat_markers')).toBe(true);
        await backend.stop();
    });

    it('shows the installation\'s value where the account has none (source installation), never resolving "" itself', async () => {
        const { backend, store, pc } = await opened({ settings: { send_chat_markers: '0', messages_from_strangers: '1' } });
        expect(pc.on(ANN, 'send_chat_markers')).toBe(false);
        expect(pc.status(ANN)!.sources.send_chat_markers).toBe('installation');
        // calls_from_strangers unset follows messages_from_strangers, and names its source.
        expect(pc.on(ANN, 'calls_from_strangers')).toBe(true);
        expect(pc.status(ANN)!.sources.calls_from_strangers).toBe('installation');
        // The account's raw own value is "" all along: not what is shown.
        expect(await store.api.wire.setting.get({ acc: ANN, key: 'send_chat_markers' })).toBe('');
        await backend.stop();
    });

    it('writes one account\'s choice with -acc; two accounts differ', async () => {
        const { backend, store, pc } = await opened();
        pc.set(ANN, 'send_chat_markers', false);
        // Shown at once, before the read back.
        expect(pc.on(ANN, 'send_chat_markers')).toBe(false);
        expect(pc.status(ANN)!.sources.send_chat_markers).toBe('account');
        await vi.waitFor(async () => expect(await store.api.wire.setting.get({ acc: ANN, key: 'send_chat_markers' })).toBe('0'), WAIT);
        expect(pc.on(BOB, 'send_chat_markers')).toBe(true);
        expect(readers(store).counting(ANN)).toBe(false);
        expect(readers(store).counting(BOB)).toBe(true);
        pc.set(BOB, 'contacts_first', true);
        expect(contactsFirst(store, BOB)).toBe(true);
        expect(contactsFirst(store, ANN)).toBe(false);
        // The installation's value is left alone.
        expect(await store.api.settingGet('send_chat_markers')).toBe('');
        await backend.stop();
    });

    it('an installation write (a host of before 1.4.0) is read again for every account', async () => {
        const { backend, store, pc } = await opened();
        store.api.wire.setting.set({ key: 'send_chat_states', value: '0' });
        await vi.waitFor(() => {
            expect(pc.on(ANN, 'send_chat_states')).toBe(false);
            expect(pc.on(BOB, 'send_chat_states')).toBe(false);
        }, WAIT);
        await backend.stop();
    });

    it('a change from another device is shown and told once, quietly, however many keys came', async () => {
        const { backend, store, pc } = await opened();
        const toasts: string[] = [];
        store.ui.subscribe((s) => {
            if (s.toast && toasts.at(-1) !== s.toast) toasts.push(s.toast);
        });
        backend.notify('mock', 'privacySynced', { acc: ANN, key: 'send_idle', value: '0', dev: 1717 });
        backend.notify('mock', 'privacySynced', { acc: ANN, key: 'send_chat_states', value: '0', dev: 1717 });
        await vi.waitFor(() => {
            expect(pc.on(ANN, 'send_idle')).toBe(false);
            expect(pc.on(ANN, 'send_chat_states')).toBe(false);
            expect(toasts).toEqual(['Privacy settings changed on another device']);
        }, WAIT);
        expect(pc.on(BOB, 'send_idle')).toBe(true);
        // Our own write is no news.
        pc.set(ANN, 'send_idle', true);
        await new Promise((r) => setTimeout(r, 600));
        expect(toasts).toHaveLength(1);
        await backend.stop();
    });

    it('privacy_local: written with -acc, read back as local; the other devices that keep their own are counted, this one never', async () => {
        const { backend, store, pc } = await opened();
        expect(pc.local(ANN)).toBe(false);
        pc.setLocal(ANN, true);
        expect(pc.local(ANN)).toBe(true);
        await vi.waitFor(async () => expect(await store.api.wire.setting.get({ acc: ANN, key: 'privacy_local' })).toBe('1'), WAIT);
        expect(pc.local(BOB)).toBe(false);
        // The mock's own device is 4242.
        backend.notify('mock', 'privacyDevices', {
            acc: ANN,
            devices: [
                { dev: 4242, local: true },
                { dev: 1717, local: true },
                { dev: 1818, local: false },
            ],
        });
        await pc.refresh(ANN);
        await vi.waitFor(() => expect(pc.othersLocal(ANN)).toBe(1), WAIT);
        expect(pc.othersLocal(BOB)).toBe(0);
        await backend.stop();
    });
});

describe('fail private (audit A-1, A-4, A-5, A-6)', () => {
    it('sends no idle time and keeps the contacts-first gate closed while unread; once read, follows values at once', async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [ANN, BOB], latencyMs: 20, settings: { [at(ANN, 'send_idle')]: '0', [at(ANN, 'contacts_first')]: '0' } });
        const sent = spy(transport);
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        const report = new IdleReport(store, window);
        const pc = privacyChoices(store);
        let gateAtList: boolean | null = null;
        store.subscribe(() => {
            if (store.state.accounts.length && gateAtList === null) {
                gateAtList = contactsFirst(store, ANN);
                // The window goes to the background before any answer.
                report.check(true);
            }
        });
        await backend.start();
        await store.begin();
        await vi.waitFor(() => {
            expect(pc.known(ANN)).toBe(true);
            expect(pc.known(BOB)).toBe(true);
        }, WAIT);
        expect(gateAtList).toBe(true);
        // Ann's send_idle is off: no stamp ever; Bob's is on: the stamp held back goes once read.
        expect(idleStamps(sent, ANN)).toEqual([]);
        await vi.waitFor(() => expect(idleStamps(sent, BOB)).toHaveLength(1), WAIT);
        // And the gate follows Ann's value (off) at once.
        expect(contactsFirst(store, ANN)).toBe(false);
        await backend.stop();
    });

    it('a refused read is asked again with a backoff, not only at the next connect; private until it answers', async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [ANN], fail: 'setting.privacy_status', settings: { [at(ANN, 'send_idle')]: '0' } });
        const sent = spy(transport);
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        const report = new IdleReport(store, window);
        const pc = privacyChoices(store);
        await backend.start();
        await store.begin();
        await vi.waitFor(() => expect(sent.filter((f) => f.includes('privacy_status')).length).toBeGreaterThanOrEqual(1), WAIT);
        report.check(true);
        expect(pc.known(ANN)).toBe(false);
        expect(contactsFirst(store, ANN)).toBe(true);
        expect(idleStamps(sent, ANN)).toEqual([]);
        transport.failures.clear();
        await vi.waitFor(() => expect(pc.known(ANN)).toBe(true), WAIT);
        expect(sent.filter((f) => f.includes('privacy_status')).length).toBeGreaterThanOrEqual(2);
        expect(contactsFirst(store, ANN)).toBe(false);
        expect(idleStamps(sent, ANN)).toEqual([]);
        await backend.stop();
    });

    it('counts no other device while this device\'s id is unknown', async () => {
        const { backend, pc } = await opened({ fail: 'omemo.device_id' });
        backend.notify('mock', 'privacyDevices', { acc: ANN, devices: [{ dev: 4242, local: true }] });
        await pc.refresh(ANN);
        expect(pc.status(ANN)!.devices).toHaveLength(1);
        expect(pc.othersLocal(ANN)).toBe(0);
        await backend.stop();
    });

    it('"Don\'t sync" switched back off takes the account\'s values with no "changed on another device" notice', async () => {
        const { backend, store, pc } = await opened();
        const toasts: string[] = [];
        store.ui.subscribe((s) => {
            if (s.toast && toasts.at(-1) !== s.toast) toasts.push(s.toast);
        });
        pc.setLocal(ANN, true);
        await vi.waitFor(() => expect(pc.status(ANN)!.local).toBe(true), WAIT);
        // Another device's choice while this one keeps its own: in the store, not taken, no notice.
        backend.notify('mock', 'privacySynced', { acc: ANN, key: 'send_idle', value: '0', dev: 1717 });
        await pc.refresh(ANN);
        expect(pc.on(ANN, 'send_idle')).toBe(true);
        // Back to the account's values: taken (libtacky tells it as synced), by the user's own act.
        pc.setLocal(ANN, false);
        await vi.waitFor(() => expect(pc.on(ANN, 'send_idle')).toBe(false), WAIT);
        await new Promise((r) => setTimeout(r, 600));
        expect(toasts).toEqual([]);
        // A later change from that device is news again.
        backend.notify('mock', 'privacySynced', { acc: ANN, key: 'send_chat_states', value: '0', dev: 1717 });
        await vi.waitFor(() => expect(toasts).toEqual(['Privacy settings changed on another device']), WAIT);
        await backend.stop();
    });

    it('forgets a removed account\'s status', async () => {
        const { backend, store, pc } = await opened();
        pc.set(BOB, 'send_idle', false);
        store.api.accountRemove(BOB);
        await vi.waitFor(() => expect(store.state.accounts).toEqual([ANN]), WAIT);
        expect(pc.status(BOB)).toBeNull();
        expect(pc.known(BOB)).toBe(false);
        await backend.stop();
    });
});

describe('the mock as libtacky answers', () => {
    it('refuses an account it does not have, and once joined reads an unset key as its default, not the installation\'s', async () => {
        const { backend, store, pc } = await opened({ settings: { send_chat_markers: '0' } });
        await expect(store.api.wire.setting.privacy_status({ acc: 'nobody@example.org' })).rejects.toThrow();
        expect(pc.status(ANN)!.joined).toBe(false);
        expect(pc.status(ANN)!.sources.send_chat_markers).toBe('installation');
        backend.notify('mock', 'privacyJoin', { acc: ANN });
        await pc.refresh(ANN);
        expect(pc.status(ANN)!.joined).toBe(true);
        expect(pc.on(ANN, 'send_chat_markers')).toBe(true);
        expect(pc.status(ANN)!.sources.send_chat_markers).toBe('default');
        await backend.stop();
    });
});

describe('the raw settings editor (audit A-3)', () => {
    it('shows an account\'s privacy key as privacy_status says it, never the schema default for an unset one', async () => {
        const { backend, store } = await opened({ settings: { send_chat_markers: '0' } });
        const row = () => rawEntries(store).find((e) => e.scope === 'account' && e.acc === ANN && e.key === 'send_chat_markers')!;
        expect(row().value).toBe('0');
        expect(row().modified).toBe(false);
        privacyChoices(store).set(ANN, 'send_chat_markers', true);
        expect(row().value).toBe('1');
        expect(row().modified).toBe(true);
        await backend.stop();
    });
});

describe('no write without the user', () => {
    it('a fresh start, the app drawn and the account\'s page opened, sends no setting set for any privacy key', async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [ANN, BOB] });
        const sent: string[] = [];
        const send = transport.send.bind(transport);
        vi.spyOn(transport, 'send').mockImplementation((frame) => {
            sent.push(JSON.stringify(frame));
            send(frame);
        });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        const pc = privacyChoices(store);
        await vi.waitFor(() => expect(pc.status(BOB)).not.toBeNull(), WAIT);
        store.ui.open('preferences', { section: 'accounts', acc: ANN });
        await new Promise((r) => setTimeout(r, 300));
        await shell.updateComplete;
        const keys = [...PRIVACY_KEYS, 'privacy_local'];
        const writes = sent.filter((f) => f.includes('"setting"') && f.includes('"set"') && keys.some((k) => f.includes(`"${k}"`)));
        expect(writes).toEqual([]);
        // It did read them.
        expect(sent.some((f) => f.includes('"privacy_status"'))).toBe(true);
        await backend.stop();
    });
});

describe('on the account\'s page', () => {
    type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

    async function page() {
        const o = await opened();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = o.store;
        document.body.replaceChildren(overlays);
        o.store.ui.open('preferences', { section: 'accounts', acc: BOB });
        const el = await vi.waitFor(async () => {
            await overlays.updateComplete;
            const p = overlays.shadowRoot!.querySelector('aim-preferences') as Prefs | null;
            expect(p).not.toBeNull();
            await p!.updateComplete;
            expect(p!.shadowRoot!.querySelector('.card.strangers')).not.toBeNull();
            return p!;
        }, WAIT);
        return { ...o, el, root: el.shadowRoot! };
    }

    it('draws Unknown users, What the people you talk to see and the sync switch, marked as on all the account\'s devices', async () => {
        const { backend, el, root, pc } = await page();
        const label = (c: Element) => c.getAttribute('aria-label');
        const cards = [...root.querySelectorAll('.card.strangers, .card.seen, .card.privacy-sync')].map(label);
        expect(cards).toEqual(['Unknown users', 'What the people you talk to see', "Don't sync privacy choices"]);
        const mark = (cls: string) => root.querySelector(`.card.${cls} header .where`)?.textContent?.trim();
        expect(mark('strangers')).toBe('on all your devices');
        expect(mark('seen')).toBe('on all your devices');
        // No heading over the one switch, and no line while no other device keeps its own.
        expect(root.querySelector('.card.privacy-sync header')).toBeNull();
        expect(root.querySelector('.privacy-others-local')).toBeNull();
        const local = root.querySelector<HTMLButtonElement>('.switch.privacy-local')!;
        // One short line says what it does.
        expect(local.closest('.row')!.querySelector('.sub')?.textContent?.trim()).toBe("This device keeps its own; off, it takes the account's");
        expect(local.getAttribute('aria-checked')).toBe('false');
        local.click();
        await el.updateComplete;
        expect(pc.local(BOB)).toBe(true);
        expect(root.querySelector<HTMLButtonElement>('.switch.privacy-local')!.getAttribute('aria-checked')).toBe('true');
        expect(mark('strangers')).toBe('on this device');
        // Ann's choices are hers: Bob's page does not move them.
        expect(pc.local(ANN)).toBe(false);
        await backend.stop();
    });

    it('draws the rows busy and held off until the account\'s status is read', async () => {
        const transport = new MockTransport({ autoScript: false, accounts: [ANN], fail: 'setting.privacy_status' });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const ov = document.createElement('aim-overlays') as AimOverlays;
        ov.store = store;
        document.body.replaceChildren(ov);
        store.ui.open('preferences', { section: 'accounts', acc: ANN });
        const el = await vi.waitFor(async () => {
            await ov.updateComplete;
            const p = ov.shadowRoot!.querySelector('aim-preferences') as Prefs | null;
            await p!.updateComplete;
            expect(p!.shadowRoot!.querySelector('.card.strangers')).not.toBeNull();
            return p!;
        }, WAIT);
        const root = el.shadowRoot!;
        for (const cls of ['messages-from-strangers', 'contacts-first', 'send-chat-markers', 'room-markers-public', 'send-chat-states', 'send-idle', 'privacy-local']) {
            const sw = root.querySelector<HTMLButtonElement>(`.switch.${cls}`)!;
            expect(sw.disabled, cls).toBe(true);
            expect(sw.getAttribute('aria-busy'), cls).toBe('true');
        }
        transport.failures.clear();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector<HTMLButtonElement>('.switch.send-chat-markers')!.disabled).toBe(false);
            expect(root.querySelector<HTMLButtonElement>('.switch.send-chat-markers')!.getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        await backend.stop();
    });

    it('says in one line how many other devices keep their own', async () => {
        const { backend, el, root, pc } = await page();
        backend.notify('mock', 'privacyDevices', { acc: BOB, devices: [{ dev: 1717, local: true }, { dev: 1818, local: true }] });
        await pc.refresh(BOB);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(root.querySelector('.privacy-others-local')?.textContent?.trim()).toBe('2 other devices keep their own');
        }, WAIT);
        await backend.stop();
    });

    it('follows a change from another device on the switch', async () => {
        const { backend, el, root } = await page();
        const sw = () => root.querySelector<HTMLButtonElement>('.switch.send-chat-markers')!;
        expect(sw().getAttribute('aria-checked')).toBe('true');
        backend.notify('mock', 'privacySynced', { acc: BOB, key: 'send_chat_markers', value: '0' });
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw().getAttribute('aria-checked')).toBe('false');
            // Read receipts off holds the public-rooms switch off.
            expect(root.querySelector<HTMLButtonElement>('.switch.room-markers-public')!.disabled).toBe(true);
        }, WAIT);
        await backend.stop();
    });
});
