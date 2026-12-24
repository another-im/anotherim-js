// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { canEnable, encryptionReason, encryptionTitle } from '../src/views/encryption-info.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import { fingerprintGroups } from '../src/views/fingerprint.js';
import { lastSeen } from '../src/views/format.js';
import '../src/views/encryption-info.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PEER = 'reed@example.net';
const FP = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';
const NOW = Math.floor(Date.now() / 1000);

const THEIRS = [
    { device: 11, active: true, trust: 'undecided', fingerprint: FP, label: 'Phone', last_active: NOW - 3 * 3600 },
    { device: 12, active: true, trust: 'trusted', fingerprint: FP, label: '', last_active: 0 },
];
const OURS = [
    { device: 4242, active: true, trust: 'trusted', fingerprint: FP, label: 'This laptop', last_active: 0 },
    { device: 77, active: true, trust: 'undecided', fingerprint: FP, label: 'Old phone', last_active: NOW - 5 * 86_400 },
];

type Shadowed = HTMLElement & { updateComplete: Promise<unknown>; shadowRoot: ShadowRoot };

function state(over: Record<string, JsonValue>): JsonValue {
    return { jid: PEER, enabled: true, explicit: false, peer_supports: 'yes', reason: 'default', ...over };
}

/** The window open on Reed, with every read answered; the overlays draw its confirms. */
async function opened(chatState: JsonValue = state({}), theirs: unknown[] = THEIRS, setup: (el: AimEncryptionInfo) => void = () => {}) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.appendChild(overlays);
    const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = PEER;
    setup(el);
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('omemo', 'chat_state', chatState);
    for (const [args, token] of transport.calls('omemo', 'trust_list')) {
        transport.deliver(['result', token!, (args.jid === ACC ? OURS : theirs) as unknown as JsonValue]);
    }
    for (const [, token] of transport.calls('omemo', 'blind_trust')) transport.deliver(['result', token!, true]);
    await flush();
    await el.updateComplete;
    const lists = async () => {
        const [theirs] = [...el.shadowRoot!.querySelectorAll<Shadowed>('aim-trust-list')];
        await theirs!.updateComplete;
        return { theirs: theirs!.shadowRoot };
    };
    const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
    const done = () => {
        el.remove();
        overlays.remove();
    };
    return { transport, store, el, overlays, lists, q, done };
}

/** The confirm the overlays drew, once they have. */
async function dialog(overlays: AimOverlays) {
    await overlays.updateComplete;
    return overlays.shadowRoot!.querySelector<HTMLElement>('.dialog');
}

describe('lastSeen', () => {
    it('says within the hour, hours, days, then a date, and "Not seen yet" for never', () => {
        const now = Date.UTC(2026, 9, 2, 12);
        const at = (secsAgo: number) => Math.floor(now / 1000) - secsAgo;
        expect(lastSeen(0, now)).toBe('Not seen yet');
        expect(lastSeen(at(600), now)).toBe('Last seen within the hour');
        expect(lastSeen(at(3600), now)).toBe('Last seen 1 hour ago');
        expect(lastSeen(at(5 * 3600), now)).toBe('Last seen 5 hours ago');
        expect(lastSeen(at(86_400), now)).toBe('Last seen 1 day ago');
        expect(lastSeen(at(12 * 86_400), now)).toBe('Last seen 12 days ago');
        expect(lastSeen(at(90 * 86_400), now)).toMatch(/^Last seen on .*2026/);
    });
});

describe('the state line', () => {
    const s = (over: Partial<{ enabled: boolean; explicit: boolean; peerSupports: string; reason: string }>) => ({
        known: true,
        enabled: false,
        explicit: false,
        peerSupports: 'yes',
        reason: 'default',
        profiles: [],
        legacyJids: [],
        ...over,
    });

    it('says why, in words, for each reason', () => {
        expect(encryptionTitle(s({ enabled: true }))).toBe('Encrypted with OMEMO');
        expect(encryptionTitle(s({ reason: 'off_by_user' }))).toBe('Not encrypted');
        expect(encryptionReason(s({ reason: 'off_by_user', explicit: true }), 'Reed')).toBe(
            'Turned off by you. Messages to Reed are sent without end-to-end encryption.',
        );
        expect(encryptionReason(s({ reason: 'peer_unsupported', peerSupports: 'no' }), 'Reed')).toBe(
            "Reed doesn't support OMEMO, so messages are sent without end-to-end encryption.",
        );
        expect(encryptionReason(s({ enabled: true, reason: 'explicit' }), 'Reed')).toBe(
            'Turned on by you. Messages to Reed are end-to-end encrypted.',
        );
    });

    it('offers no Enable for a contact without OMEMO devices', () => {
        expect(canEnable(s({ reason: 'peer_unsupported', peerSupports: 'no' }))).toBe(false);
        expect(canEnable(s({ reason: 'off_by_user', explicit: true }))).toBe(true);
        expect(canEnable(s({ enabled: true }))).toBe(false);
    });
});

describe('<aim-encryption-info>', () => {
    // The user, 2026-11-01: the per-chat versions go, the profile becomes the account's.
    // The owner, 2026-12-14: an encrypted chat's window says nothing but the one line under our own keys.
    it('is titled OMEMO keys, no state card while encrypted, one line under our keys, and offers no versions', async () => {
        const { transport, el, q, done } = await opened();
        expect(el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading')).toBe('OMEMO keys');
        expect(q('.status')).toBeNull();
        expect(q('[data-group=omemo-mode], .versions, .seg')).toBeNull();
        // The mode is read for the modern-only switch alone (2026-12-14), never set from here unasked.
        expect(transport.calls('omemo', 'mode').every(([a]) => a.jid === PEER)).toBe(true);
        expect(transport.calls('omemo', 'set_mode')).toEqual([]);
        // Their keys, then ours folded with the one line.
        expect(q('.card.keys h3')!.textContent).toBe('Their keys');
        expect(q('.my-keys .caption')!.textContent).toBe('Your messages to reed are encrypted for your own devices too.');
        expect(q('.my-keys .show-mine')!.getAttribute('aria-expanded')).toBe('false');
        done();
    });

    it('lists their devices with trust and last seen, and neither ours nor the switch', async () => {
        const { transport, el, lists, q, done } = await opened();
        expect(transport.calls('omemo', 'prepare_chat')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        expect(q('.status')).toBeNull();
        const { theirs } = await lists();
        const seen = (root: ShadowRoot) => [...root.querySelectorAll('.device .seen')].map((e) => e.textContent!.trim());
        expect(theirs.querySelectorAll('.device')).toHaveLength(2);
        expect(seen(theirs)).toEqual(['Last seen 3 hours ago', 'Not seen yet']);
        expect([...theirs.querySelectorAll('.device .trust')].map((e) => e.textContent!.trim())).toEqual(['Undecided', 'Accepted']);
        // Line 1: the label, "Unnamed device" when it has none, and the id.
        expect([...theirs.querySelectorAll('.device .name')].map((e) => e.textContent!.replace(/\s+/g, ' ').trim())).toEqual(['Phone #11', 'Unnamed device #12']);
        // The fingerprint in colour.
        expect(theirs.querySelector('.device aim-fingerprint')!.hasAttribute('colored')).toBe(true);
        // Theirs cannot be removed from here.
        expect(theirs.querySelector('.remove')).toBeNull();
        // Ours are "My OMEMO keys" in the account menu, and the mode is the
        // padlock's menu (the user, 2026-10-05).
        expect(el.shadowRoot!.querySelectorAll('aim-trust-list')).toHaveLength(1);
        expect(q('aim-trust-list.ours')).toBeNull();
        // The one switch is the chat's modern-only one (moved here from contact info, 2026-12-14).
        expect([...el.shadowRoot!.querySelectorAll('.switch')].every((x) => x.classList.contains('modern-only'))).toBe(true);
        expect(q('.disable, .enable, .cannot')).toBeNull();
        done();
    });

    it('trusts and untrusts a device of theirs with omemo trust, and copies a key with spaces', async () => {
        const { transport, store, lists, done } = await opened();
        const { theirs } = await lists();
        const pick = (label: string) => {
            theirs.querySelector<HTMLButtonElement>('.device[data-device="11"] button.trust')!.click();
            store.ui.state.menu!.items.find((i) => i.label === label)!.run();
        };
        pick('Verified');
        expect(transport.calls('omemo', 'trust').at(-1)![0]).toEqual({ acc: ACC, jid: PEER, device: 11, state: 'trusted' });
        pick('Not trusted');
        expect(transport.calls('omemo', 'trust').at(-1)![0]).toEqual({ acc: ACC, jid: PEER, device: 11, state: 'untrusted' });
        const copied: string[] = [];
        store.ui.copy = async (text: string) => void copied.push(text);
        const fp = theirs.querySelector<Shadowed>('.device aim-fingerprint')!;
        await fp.updateComplete;
        fp.shadowRoot.querySelector('button')!.click();
        expect(copied).toEqual([fingerprintGroups(FP).join(' ')]);
        done();
    });

    it('opens the QR check on the contact', async () => {
        const { store, q, done } = await opened();
        q('.verify')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'verify-keys', props: { acc: ACC, jid: PEER } });
        done();
    });

    it('says why a contact without OMEMO devices is not encrypted', async () => {
        const { transport, q, done } = await opened(state({ enabled: false, peer_supports: 'no', reason: 'peer_unsupported' }));
        expect(q('.title')!.textContent).toBe('Not encrypted');
        expect(q('.why')!.textContent).toBe("reed doesn't support OMEMO, so messages are sent without end-to-end encryption.");
        expect(transport.calls('omemo', 'set_enabled')).toEqual([]);
        done();
    });
});

describe('a device with a new key', () => {
    const NEW = 'ff'.repeat(32);
    const CHANGED = [
        { device: 11, active: true, trust: 'compromised', fingerprint: FP, new_fingerprint: NEW, label: 'Phone', last_active: NOW },
        { device: 12, active: true, trust: 'trusted', fingerprint: FP, label: '', last_active: 0 },
    ];

    it('shows the new fingerprint and accepts exactly that key after a confirm', async () => {
        const { transport, overlays, lists, done } = await opened(state({}), CHANGED);
        const { theirs } = await lists();
        const row = theirs.querySelector<HTMLElement>('.device[data-device="11"]')!;
        expect(row.querySelector('button.trust')).toBeNull();
        expect(row.querySelector('.trust.compromised')!.textContent!.trim()).toBe('Key changed');
        const shown = row.querySelector<Shadowed & { value: string }>('.new-key aim-fingerprint')!;
        expect(shown.value).toBe(NEW);
        expect(theirs.querySelector('.device[data-device="12"] .accept-key')).toBeNull();
        row.querySelector<HTMLButtonElement>('.accept-key')!.click();
        const dlg = (await dialog(overlays))!;
        expect(dlg.textContent).toContain('Accept the new key?');
        expect(transport.calls('omemo', 'accept_identity')).toEqual([]);
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await flush();
        expect(transport.calls('omemo', 'accept_identity').at(-1)![0]).toEqual({ acc: ACC, jid: PEER, device: 11, fingerprint: NEW });
        done();
    });

    it('sends nothing when the confirm is cancelled', async () => {
        const { transport, overlays, lists, done } = await opened(state({}), CHANGED);
        const { theirs } = await lists();
        theirs.querySelector<HTMLButtonElement>('.device[data-device="11"] .accept-key')!.click();
        const dlg = (await dialog(overlays))!;
        const cancel = [...dlg.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.type !== 'submit')!;
        cancel.click();
        await flush();
        expect(transport.calls('omemo', 'accept_identity')).toEqual([]);
        done();
    });

    it.each([
        [`${PEER}/11 now claims another key than the one shown`, undefined],
        ['ключ уже другой', { code: 'OMEMO FINGERPRINT_MISMATCH' }],
    ] as const)('says so when the device has claimed yet another key since (%s)', async (words, detail) => {
        const { transport, store, overlays, lists, done } = await opened(state({}), CHANGED);
        const toasts: string[] = [];
        store.ui.toast = (text: string) => void toasts.push(text);
        const { theirs } = await lists();
        theirs.querySelector<HTMLButtonElement>('.device[data-device="11"] .accept-key')!.click();
        (await dialog(overlays))!.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await flush();
        transport.fail('omemo', 'accept_identity', words, detail && { ...detail });
        await flush();
        expect(toasts).toEqual(['The device changed its key again. Check the new one.']);
        done();
    });
});

describe('OMEMO keys on our own account (where My OMEMO keys was)', () => {
    it('lists this device apart and our other devices, and removes one after a confirm', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        void store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.appendChild(overlays);
        const el = document.createElement('aim-encryption-info') as HTMLElement & { store: Store; acc: string; jid: string } & Shadowed;
        el.store = store;
        el.acc = ACC;
        el.jid = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        for (const [, token] of transport.calls('omemo', 'trust_list')) transport.deliver(['result', token!, OURS as unknown as JsonValue]);
        transport.answer('omemo', 'own_fingerprint', FP);
        transport.answer('omemo', 'device_id', 4242);
        await flush();
        // Ours alone: no state line, no list of theirs.
        expect(el.shadowRoot.querySelector('.card.status, aim-trust-list.theirs')).toBeNull();
        expect(transport.calls('omemo', 'prepare_chat')).toEqual([]);
        const list = el.shadowRoot.querySelector<Shadowed>('aim-trust-list.ours')!;
        await list.updateComplete;
        // This device apart, with its name and the blind-trust switch; the other one listed.
        expect(list.shadowRoot.querySelector('.own-label')).not.toBeNull();
        expect(list.shadowRoot.querySelectorAll('.device')).toHaveLength(1);
        list.shadowRoot.querySelector<HTMLButtonElement>('.remove')!.click();
        await flush();
        const dlg = (await dialog(overlays))!;
        expect(dlg.querySelector('h2')!.textContent).toBe('Remove this device?');
        expect(dlg.textContent).toContain('Old phone');
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await flush();
        expect(transport.calls('omemo', 'wipe_own_device').at(-1)![0]).toEqual({ acc: ACC, device: 77 });
        el.remove();
        overlays.remove();
    });
});

// The owner, 2026-12-14: the chat's "Only devices with modern encryption" is in the contact's OMEMO keys
// window, the same toggle row as "Blind trust new devices automatically".
describe('<aim-encryption-info> modern-only switch', () => {
    it('is the toggle row over their keys while the chat is encrypted, and sets modern then auto', async () => {
        const { transport, store, el, q, done } = await opened();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        await flush();
        await el.updateComplete;
        // Connected, the chat's state is read again.
        transport.answer('omemo', 'chat_state', state({}));
        transport.answer('omemo', 'mode', 'auto');
        await flush();
        await el.updateComplete;
        const sw = () => q('.modern-only-card .row.toggle .switch.modern-only') as HTMLButtonElement | null;
        await vi.waitFor(async () => {
            transport.answer('omemo', 'mode', 'auto');
            await flush();
            await el.updateComplete;
            expect(sw()?.disabled).toBe(false);
        });
        expect(q('.modern-only-card .title')!.textContent).toBe('Only devices with modern encryption');
        expect(q('.modern-only-card .sub')!.textContent).toBe("Older apps of theirs won't be able to read your messages.");
        expect(sw()!.getAttribute('aria-checked')).toBe('false');
        sw()!.click();
        await flush();
        await el.updateComplete;
        expect(transport.calls('omemo', 'set_mode').at(-1)![0]).toEqual({ acc: ACC, jid: PEER, mode: 'modern' });
        expect(sw()!.getAttribute('aria-checked')).toBe('true');
        void store;
        done();
    });

    it('is not there while the chat is not encrypted', async () => {
        const { q, done } = await opened(state({ enabled: false, explicit: true, reason: 'off_by_user' }));
        expect(q('.modern-only-card')).toBeNull();
        done();
    });
});

describe('the OMEMO keys window, its words and counts (issue #251, #253, #254)', () => {
    const INACTIVE = { device: 13, active: false, trust: 'trusted', fingerprint: FP, label: 'Gone', last_active: 0 };

    it('says what Remove unused keys deletes for a contact in a readable sentence (K8)', async () => {
        const { overlays, lists, done } = await opened(state({}), [...THEIRS, INACTIVE]);
        const { theirs } = await lists();
        theirs.querySelector<HTMLButtonElement>('.clear-inactive')!.click();
        const dlg = (await dialog(overlays))!;
        expect(dlg.textContent).toContain('Remove unused keys?');
        expect(dlg.textContent).toContain('The keys of 1 device no longer listed are deleted. One still in use adds itself back.');
        [...dlg.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.type !== 'submit')!.click();
        await flush();
        done();
    });

    it('draws My keys once with the section open, its number the keys it lists (K147, K162)', async () => {
        const { transport, el, q, done } = await opened();
        q('.my-keys .show-mine')!.click();
        await el.updateComplete;
        const mine = q('aim-trust-list.mine') as Shadowed;
        for (const [args, token] of transport.calls('omemo', 'trust_list')) {
            if (args.jid === ACC) transport.deliver(['result', token!, OURS as unknown as JsonValue]);
        }
        for (const [, token] of transport.calls('omemo', 'blind_trust')) transport.deliver(['result', token!, true]);
        await flush();
        await mine.updateComplete;
        const heads = [...el.shadowRoot!.querySelectorAll('h3'), ...mine.shadowRoot.querySelectorAll('h3')].filter((h) =>
            h.textContent!.trim().startsWith('My keys'),
        );
        expect(heads).toHaveLength(1);
        // Every active key of ours is a row (one undecided among them), and this device when its key is known.
        const rows = mine.shadowRoot.querySelectorAll('.devices:not(.inactive-devices) .device').length;
        expect(rows).toBe(2);
        const self = mine.shadowRoot.querySelector('aim-fingerprint.this-device') ? 1 : 0;
        expect(q('.my-keys .n')!.textContent).toBe(String(rows + self));
        done();
    });

    it('brings the first undecided device into view without pushing the heading out (K83)', async () => {
        const blocks: unknown[] = [];
        const spy = vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement, o?: boolean | ScrollIntoViewOptions) {
            blocks.push(typeof o === 'object' ? o.block : o);
        });
        const { lists, done } = await opened(state({}), THEIRS, (el) => (el.review = true));
        await lists();
        await vi.waitFor(() => expect(blocks.length).toBeGreaterThan(0));
        expect(blocks).toEqual(['nearest']);
        spy.mockRestore();
        done();
    });
});
