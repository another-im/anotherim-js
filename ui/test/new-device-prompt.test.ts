// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { appLock } from '../src/state/app-lock.js';
import { newDevicePrompts } from '../src/state/omemo-prompt.js';
import { omemoDevices, profileNames } from '../src/state/omemo.js';
import { AimNewDevicePrompt } from '../src/views/new-device-prompt.js';
import '../src/views/trust-list.js';
import type { AimTrustList } from '../src/views/trust-list.js';
import { Backend } from '../src/protocol/backend.js';
import type { Args, InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'me@another.im';
const PEER = 'pavel@another.im';
const FP = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';
// PBKDF2 of 482915 at 2000 rounds, as app-lock.test.ts has it.
const PIN_RECORD = 'pbkdf2-sha256$2000$MDEyMzQ1Njc4OWFiY2RlZg==$eKWy8DzFzQL9he2FU13IcUJThHKgkryLvMOf6Ah4rDA=';

function told(extra: Record<string, JsonValue> = {}): Record<string, JsonValue> {
    return { acc: ACC, jid: PEER, device: 77, fingerprint: FP, profiles: ['v2', 'legacy'], own: false, ...extra };
}

/** A store over the fake transport, the app lock read (with a PIN stored when `pin`). */
async function setup(pin = '') {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    const prompts = newDevicePrompts(store);
    const lock = appLock(store);
    const ready = lock.refresh();
    for (const [args, token] of transport.calls('setting', 'get')) {
        transport.deliver(['result', token!, String(args.key) === 'app_lock_pin' ? pin : '']);
    }
    await ready;
    return { transport, store, prompts, lock };
}

async function mount(store: Store): Promise<AimNewDevicePrompt> {
    const el = new AimNewDevicePrompt();
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

/** The prompt's sheet, rendered, or null. */
async function sheetOf(el: AimNewDevicePrompt) {
    await el.updateComplete;
    const sheet = el.shadowRoot!.querySelector('aim-sheet') as (HTMLElement & { heading: string; updateComplete: Promise<unknown> }) | null;
    if (sheet) await sheet.updateComplete;
    return sheet;
}

function button(el: AimNewDevicePrompt, cls: string): HTMLButtonElement {
    return el.shadowRoot!.querySelector<HTMLButtonElement>(`button.${cls}`)!;
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('profileNames', () => {
    it('words the versions newest first, and knows nothing else', () => {
        expect(profileNames(['legacy', 'v2'])).toEqual(['OMEMO 2', 'OMEMO 0.3']);
        expect(profileNames(['legacy'])).toEqual(['OMEMO 0.3']);
        expect(profileNames(['x'])).toEqual([]);
    });
});

describe('NewDevicePrompts', () => {
    it('queues each <NewDevice> once, one question at a time, a repeat keeping its newer facts', async () => {
        const { transport, prompts } = await setup();
        expect(prompts.pending).toBeNull();
        transport.event('omemo', 'NewDevice', told());
        transport.event('omemo', 'NewDevice', told({ device: 78 }));
        transport.event('omemo', 'NewDevice', told({ fingerprint: 'ab'.repeat(32) }));
        expect(prompts.waiting).toBe(2);
        expect(prompts.pending).toEqual({ acc: ACC, jid: PEER, device: 77, fingerprint: 'ab'.repeat(32), profiles: ['v2', 'legacy'], own: false });
        // An event without a device is nothing to ask about.
        transport.event('omemo', 'NewDevice', told({ device: 0 }));
        expect(prompts.waiting).toBe(2);
    });

    it('sends trust, blind trust and decline for the device shown, and moves on to the next', async () => {
        const { transport, prompts } = await setup();
        for (const device of [1, 2, 3, 4]) transport.event('omemo', 'NewDevice', told({ device }));
        prompts.trust();
        prompts.blindTrust();
        prompts.decline();
        expect(transport.calls('omemo', 'trust').map(([a]) => a)).toEqual([
            { acc: ACC, jid: PEER, device: 1, state: 'trusted' },
            { acc: ACC, jid: PEER, device: 2, state: 'trusted', blind: 1 },
            { acc: ACC, jid: PEER, device: 3, state: 'untrusted' },
        ]);
        expect(prompts.pending?.device).toBe(4);
        // Later sends nothing and puts the question away.
        prompts.later();
        expect(prompts.pending).toBeNull();
        expect(transport.calls('omemo', 'trust')).toHaveLength(3);
    });

    it('drops a question the trust list shows decided elsewhere, and a removed account’s', async () => {
        const { transport, prompts } = await setup();
        transport.event('omemo', 'NewDevice', told({ device: 1 }));
        transport.event('omemo', 'NewDevice', told({ device: 2 }));
        transport.event('omemo', 'NewDevice', told({ device: 3, jid: ACC, own: true }));
        transport.event('omemo', 'TrustList', {
            acc: ACC,
            jid: PEER,
            trustList: [
                { device: 1, active: true, trust: 'trusted' },
                { device: 2, active: true, trust: 'undecided' },
            ],
        });
        expect(prompts.waiting).toBe(2);
        expect(prompts.pending?.device).toBe(2);
        transport.event('account', 'Removed', { acc: ACC });
        expect(prompts.waiting).toBe(0);
    });

    it('asks for the devices still waiting at each account’s first connect in the page, once', async () => {
        const { transport } = await setup();
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('conn', 'State', { acc: ACC, state: 'disconnected' });
        transport.event('conn', 'State', { acc: ACC, state: 'connected' });
        transport.event('conn', 'State', { acc: 'other@another.im', state: 'connected' });
        expect(transport.calls('omemo', 'pull').map(([a]) => a)).toEqual([
            { acc: ACC, event: 'NewDevice' },
            { acc: 'other@another.im', event: 'NewDevice' },
        ]);
    });

    it('asks nothing while the app is locked, or before the lock is known, and asks after the unlock', async () => {
        const { transport, store, prompts, lock } = await setup(PIN_RECORD);
        expect(lock.locked).toBe(true);
        transport.event('omemo', 'NewDevice', told());
        expect(prompts.waiting).toBe(1);
        expect(prompts.pending).toBeNull();
        const el = await mount(store);
        expect(await sheetOf(el)).toBeNull();
        // Answers while locked go nowhere.
        prompts.trust();
        expect(transport.calls('omemo', 'trust')).toHaveLength(0);
        await expect(lock.verify('482915')).resolves.toBe(true);
        expect(prompts.pending?.device).toBe(77);
        expect(await sheetOf(el)).not.toBeNull();
        lock.lock();
        expect(await sheetOf(el)).toBeNull();

        const fresh = await fakeBackend();
        const unknown = newDevicePrompts(new Store(fresh.backend));
        fresh.transport.event('omemo', 'NewDevice', told());
        expect(unknown.pending).toBeNull();
    });
});

describe('the new-device prompt', () => {
    it('names the contact, shows the key grouped and the versions, with three answers', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        expect(await sheetOf(el)).toBeNull();
        transport.event('omemo', 'NewDevice', told());
        const sheet = (await sheetOf(el))!;
        expect(sheet.heading).toBe('New device for pavel');
        expect(el.shadowRoot!.querySelector('.lead')!.textContent).toContain(PEER);
        const fp = el.shadowRoot!.querySelector('aim-fingerprint') as HTMLElement & { value: string; updateComplete: Promise<unknown> };
        expect(fp.value).toBe(FP);
        await fp.updateComplete;
        expect([...fp.shadowRoot!.querySelectorAll('.groups span')].map((s) => s.textContent)).toEqual(
            FP.match(/.{8}/g),
        );
        expect([...el.shadowRoot!.querySelectorAll('.version')].map((s) => s.textContent)).toEqual(['OMEMO 2', 'OMEMO 0.3']);
        expect(button(el, 'trust').textContent!.trim()).toBe('Trust');
        expect(button(el, 'blind').textContent!.trim()).toBe('Blind trust');
        expect(button(el, 'decline').textContent!.trim()).toBe('Decline');
    });

    it('says a device of our own signed in to the account', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        transport.event('omemo', 'NewDevice', told({ jid: ACC, own: true, profiles: ['legacy'] }));
        const sheet = (await sheetOf(el))!;
        expect(sheet.heading).toBe('A new device signed in to your account');
        expect(el.shadowRoot!.querySelector('.lead')!.textContent).toContain('If this was not you');
        expect([...el.shadowRoot!.querySelectorAll('.version')].map((s) => s.textContent)).toEqual(['OMEMO 0.3']);
    });

    it('sends what each button says, and shows the next question after it, with how many wait', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        for (const device of [1, 2, 3]) transport.event('omemo', 'NewDevice', told({ device }));
        await sheetOf(el);
        expect(el.shadowRoot!.querySelector('.more')!.textContent).toBe('2 more devices waiting');
        button(el, 'blind').click();
        await sheetOf(el);
        expect(el.shadowRoot!.querySelector('.id')!.textContent).toBe('#2');
        expect(el.shadowRoot!.querySelector('.more')!.textContent).toBe('1 more device waiting');
        button(el, 'decline').click();
        await sheetOf(el);
        expect(el.shadowRoot!.querySelector('.more')).toBeNull();
        button(el, 'trust').click();
        expect(await sheetOf(el)).toBeNull();
        expect(transport.calls('omemo', 'trust').map(([a]) => [a.device, a.state, a.blind])).toEqual([
            [1, 'trusted', 1],
            [2, 'untrusted', undefined],
            [3, 'trusted', undefined],
        ]);
    });

    it('closing the sheet puts the question away and sends nothing', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        transport.event('omemo', 'NewDevice', told());
        const sheet = (await sheetOf(el))!;
        sheet.dispatchEvent(new CustomEvent('close'));
        expect(await sheetOf(el)).toBeNull();
        expect(transport.calls('omemo', 'trust')).toHaveLength(0);
    });
});

describe('the trust list’s versions', () => {
    it('reads each device’s profiles and shows them beside its name and label', async () => {
        const { transport, store } = await setup();
        const d = omemoDevices(store, ACC, PEER);
        transport.answer('omemo', 'trust_list', [
            { device: 11, active: true, trust: 'undecided', fingerprint: FP, label: 'Kaidan', profiles: ['v2'] },
            { device: 12, active: true, trust: 'trusted', fingerprint: FP, profiles: ['v2', 'legacy'] },
            { device: 13, active: true, trust: 'trusted', fingerprint: FP },
        ]);
        await flush();
        expect(d.rows.map((r) => r.profiles)).toEqual([['v2'], ['v2', 'legacy'], []]);
        const list = document.createElement('aim-trust-list') as AimTrustList;
        list.store = store;
        list.acc = ACC;
        list.jid = PEER;
        document.body.appendChild(list);
        await list.updateComplete;
        const rows = [...list.shadowRoot!.querySelectorAll<HTMLElement>('.device')];
        expect(rows.map((r) => r.querySelector('.versions')?.textContent ?? '')).toEqual(['OMEMO 2', 'OMEMO 2 · OMEMO 0.3', '']);
        expect(rows[0]!.querySelector('.label')!.textContent).toBe('Kaidan');
    });
});

describe('the mock backend', () => {
    async function mock() {
        const transport = new MockTransport({ autoScript: false });
        const events: Array<Record<string, JsonValue>> = [];
        const start = transport.start.bind(transport);
        transport.start = (fn: (f: InboundFrame) => void) =>
            start((f) => {
                if (f[0] === 'event' && f[1] === 'omemo' && f[2] === 'NewDevice') events.push(f[3] as Record<string, JsonValue>);
                fn(f);
            });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const call = (method: string, args: Args) => backend.request<JsonValue>('omemo', method, args);
        return { backend, events, call };
    }

    it('tells nothing on a pull while blind trust takes the undecided devices, and tells them once it is off', async () => {
        const { backend, events, call } = await mock();
        const acc = 'me@example.org';
        await call('pull', { acc, event: 'NewDevice' });
        expect(events).toEqual([]);
        await call('set_blind_trust', { acc, value: 0 });
        await call('pull', { acc, event: 'NewDevice' });
        expect(events.map((e) => [e.jid, e.device, e.own, e.profiles])).toEqual([[acc, 771001, true, ['v2', 'legacy']]]);
        await backend.stop();
    });

    it('trusts blind without verifying, and refuses blind with another state', async () => {
        const { backend, call } = await mock();
        const acc = 'me@example.org';
        const peer = 'pavel@another.im';
        await call('trust_list', { acc, jid: peer });
        await call('trust', { acc, jid: peer, device: 993311, state: 'trusted', blind: 1 });
        const rows = (await call('trust_list', { acc, jid: peer })) as Array<Record<string, JsonValue>>;
        expect(rows.find((r) => r.device === 993311)).toMatchObject({ trust: 'trusted', verified: false });
        await expect(call('trust', { acc, jid: peer, device: 993311, state: 'untrusted', blind: 1 })).rejects.toBeTruthy();
        await backend.stop();
    });
});
