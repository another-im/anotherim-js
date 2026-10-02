// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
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
async function opened(chatState: JsonValue = state({})) {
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
    document.body.appendChild(el);
    await el.updateComplete;
    transport.answer('omemo', 'chat_state', chatState);
    for (const [args, token] of transport.calls('omemo', 'trust_list')) {
        transport.deliver(['result', token!, (args.jid === ACC ? OURS : THEIRS) as unknown as JsonValue]);
    }
    transport.answer('omemo', 'own_fingerprint', FP);
    transport.answer('omemo', 'device_id', 4242);
    for (const [, token] of transport.calls('omemo', 'blind_trust')) transport.deliver(['result', token!, true]);
    await flush();
    await el.updateComplete;
    const lists = async () => {
        const [theirs, ours] = [...el.shadowRoot!.querySelectorAll<Shadowed>('aim-trust-list')];
        await theirs!.updateComplete;
        await ours!.updateComplete;
        return { theirs: theirs!.shadowRoot, ours: ours!.shadowRoot };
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
    it('lists their devices with trust and last seen, and ours with this device marked', async () => {
        const { transport, lists, q, done } = await opened();
        expect(transport.calls('omemo', 'prepare_chat')[0]![0]).toEqual({ acc: ACC, jid: PEER });
        expect(q('.title')!.textContent).toBe('Encrypted with OMEMO');
        const { theirs, ours } = await lists();
        const seen = (root: ShadowRoot) => [...root.querySelectorAll('.device .seen')].map((e) => e.textContent);
        expect(theirs.querySelectorAll('.device')).toHaveLength(2);
        expect(seen(theirs)).toEqual(['Last seen 3 hours ago', 'Not seen yet']);
        expect([...theirs.querySelectorAll('.device .state')].map((e) => e.textContent!.trim())).toEqual(['Undecided', 'Trusted']);
        // Ours: this device on its own, marked, with no rename or blind-trust switch here.
        expect(ours.querySelector('.this-device-name .mark')!.textContent).toBe('This device');
        expect((ours.querySelector('.own aim-fingerprint') as HTMLElement & { note: string }).note).toBe('this device');
        expect(ours.querySelector('.blind-trust')).toBeNull();
        expect(ours.querySelector('.own-label')).toBeNull();
        expect(ours.querySelectorAll('.device')).toHaveLength(1);
        expect(seen(ours)).toEqual(['Last seen 5 days ago']);
        // Theirs cannot be removed from here; ours can.
        expect(theirs.querySelector('.remove')).toBeNull();
        expect(ours.querySelector('.remove')).not.toBeNull();
        // The bin sits beside the trust picker at the row's end, a glyph
        // with its name for the reader, not a labelled button on a line of
        // its own.
        const bin = ours.querySelector<HTMLButtonElement>('.device .controls > .remove')!;
        expect(bin).not.toBeNull();
        expect(bin.parentElement!.querySelector('aim-trust-picker')).not.toBeNull();
        expect(bin.textContent!.trim()).toBe('');
        expect(bin.getAttribute('aria-label')).toBe('Remove device');
        expect(bin.title).toBe('Remove device');
        expect(bin.classList.contains('tool')).toBe(true);
        done();
    });

    it('trusts and untrusts a device of theirs with omemo trust, and copies a key with spaces', async () => {
        const { transport, store, lists, done } = await opened();
        const { theirs } = await lists();
        const picker = theirs.querySelector<Shadowed>('.device aim-trust-picker')!;
        await picker.updateComplete;
        picker.shadowRoot.querySelector<HTMLButtonElement>('button[data-value="trusted"]')!.click();
        expect(transport.calls('omemo', 'trust').at(-1)![0]).toEqual({ acc: ACC, jid: PEER, device: 11, state: 'trusted' });
        picker.shadowRoot.querySelector<HTMLButtonElement>('button[data-value="untrusted"]')!.click();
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

    it('disables encryption only after a destructive confirm with Cancel focused; Cancel changes nothing', async () => {
        const { transport, el, overlays, q, done } = await opened();
        q('.disable')!.click();
        await flush();
        let dlg = (await dialog(overlays))!;
        expect(dlg.querySelector('h2')!.textContent).toBe('Disable encryption?');
        expect(dlg.querySelector('button[type=submit]')!.classList.contains('btn--danger')).toBe(true);
        await overlays.updateComplete;
        expect(overlays.shadowRoot!.activeElement?.classList.contains('cancel')).toBe(true);
        dlg.querySelector<HTMLButtonElement>('.cancel')!.click();
        await flush();
        expect(transport.calls('omemo', 'set_enabled')).toEqual([]);
        q('.disable')!.click();
        await flush();
        dlg = (await dialog(overlays))!;
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await flush();
        expect(transport.calls('omemo', 'set_enabled')).toEqual([[{ acc: ACC, jid: PEER, value: 0 }, undefined]]);
        await el.updateComplete;
        expect(q('.title')!.textContent).toBe('Not encrypted');
        expect(q('.why')!.textContent).toContain('Turned off by you.');
        done();
    });

    it('re-enables encryption at once, with no confirm', async () => {
        const { transport, el, overlays, q, done } = await opened(state({ enabled: false, explicit: true, reason: 'off_by_user' }));
        expect(q('.disable')).toBeNull();
        q('.enable')!.click();
        await flush();
        expect(await dialog(overlays)).toBeNull();
        expect(transport.calls('omemo', 'set_enabled')).toEqual([[{ acc: ACC, jid: PEER, value: 1 }, undefined]]);
        await el.updateComplete;
        expect(q('.title')!.textContent).toBe('Encrypted with OMEMO');
        done();
    });

    it('is off by default for a contact without OMEMO devices, and says it cannot be turned on yet', async () => {
        const { transport, q, done } = await opened(state({ enabled: false, peer_supports: 'no', reason: 'peer_unsupported' }));
        expect(q('.title')!.textContent).toBe('Not encrypted');
        expect(q('.why')!.textContent).toBe("reed doesn't support OMEMO, so messages are sent without end-to-end encryption.");
        expect(q('.enable')).toBeNull();
        expect(q('.disable')).toBeNull();
        expect(q('.cannot')!.textContent).toContain("Encryption can't be turned on yet");
        expect(transport.calls('omemo', 'set_enabled')).toEqual([]);
        done();
    });

    it('puts the switch (Disable, Enable or the cannot-yet note) last, after both key lists; the state line stays on top', async () => {
        const after = (el: Element, control: Element) => {
            const cards = [...el.shadowRoot!.querySelectorAll('aim-sheet > section.card')];
            const at = (sel: string) => cards.findIndex((c) => c.matches(sel) || !!c.querySelector(sel));
            const sw = cards.findIndex((c) => c.contains(control));
            expect(at('.status')).toBe(0);
            expect(cards[0]!.querySelector('.switch, .cannot')).toBeNull();
            expect(sw).toBe(cards.length - 1);
            expect(sw).toBeGreaterThan(at('aim-trust-list.theirs'));
            expect(sw).toBeGreaterThan(at('aim-trust-list.ours'));
            expect(at('aim-trust-list.theirs')).toBeLessThan(at('aim-trust-list.ours'));
        };
        for (const [st, sel] of [
            [state({}), '.disable'],
            [state({ enabled: false, explicit: true, reason: 'off_by_user' }), '.enable'],
            [state({ enabled: false, peer_supports: 'no', reason: 'peer_unsupported' }), '.cannot'],
        ] as const) {
            const { el, q, done } = await opened(st);
            after(el, q(sel)!);
            done();
        }
    });

    it('removes one of our other devices after a confirm, with omemo wipe_own_device', async () => {
        const { transport, overlays, lists, done } = await opened();
        const { ours } = await lists();
        ours.querySelector<HTMLButtonElement>('.remove')!.click();
        await flush();
        const dlg = (await dialog(overlays))!;
        expect(dlg.querySelector('h2')!.textContent).toBe('Remove this device?');
        expect(dlg.textContent).toContain('Old phone');
        dlg.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
        await flush();
        expect(transport.calls('omemo', 'wipe_own_device').at(-1)![0]).toEqual({ acc: ACC, device: 77 });
        done();
    });
});
