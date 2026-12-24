// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { ownVerify, sessionFrom, verifyEndText } from '../src/state/own-verify.js';
import { AimDeviceVerify } from '../src/views/device-verify.js';
import { AimVerifyReminder } from '../src/views/verify-reminder.js';
import { AimOwnReview } from '../src/views/own-review.js';
import { AimNewDevicePrompt } from '../src/views/new-device-prompt.js';
import { newDevicePrompts } from '../src/state/omemo-prompt.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';
import { expireLayerGuards } from '../src/views/modal-layer.js';

/*
 * The verification of the account's own devices (libtacky's `verify`,
 * state/own-verify.ts): the reminder under the chat list's header, Verify,
 * and the window through its states.
 */

const ACC = 'me@another.im';
const OTHER = 'two@another.im';
const FP = '05aa11bb22cc33dd44ee55ff66007711882299aa33bb44cc55dd66ee77ff8800';
const FP2 = '05bb'.repeat(16);
const OWN_FP = '05c0ffee'.repeat(8);
const EMOJI = ['🐶', '🦄', '🍕', '🚀', '🎸', '🔑', '🌵', '⚓'];
const NAMES = ['Dog', 'Unicorn', 'Pizza', 'Rocket', 'Guitar', 'Key', 'Cactus', 'Anchor'];

const row = (device: number, over: Record<string, JsonValue> = {}): Record<string, JsonValue> => ({
    device,
    active: true,
    trust: 'undecided',
    fingerprint: device === 771001 ? FP : FP2,
    label: device === 771001 ? 'Laptop' : 'Phone',
    online: true,
    ...over,
});

const session = (over: Record<string, JsonValue> = {}): Record<string, JsonValue> => ({
    acc: ACC,
    sid: 'a'.repeat(32),
    device: 771001,
    label: 'Laptop',
    resource: 'qt',
    role: 'initiator',
    state: 'waiting',
    emoji: [],
    names: [],
    fingerprint: FP,
    own_fingerprint: OWN_FP,
    own_device: 4242,
    uri: `xmpp:${ACC}?omemo-sid-4242=${OWN_FP};verify=${'a'.repeat(32)};vsec=c2VjcmV0`,
    confirmed: false,
    peer_confirmed: false,
    mutual: false,
    reason: '',
    by: '',
    ...over,
});

const tell = (transport: FakeTransport, over: Record<string, JsonValue>) => transport.event('verify', 'Session', session(over));

async function setup(accounts: string[] = [ACC]) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    // The account list as the store would have read it.
    const real = Object.getOwnPropertyDescriptor(Store.prototype, 'state')!.get!;
    Object.defineProperty(store, 'state', { get: () => ({ ...real.call(store), accounts }) });
    const verify = ownVerify(store);
    await flush();
    return { transport, store, verify };
}

/** Say devices came online undecided, and answer `verify undecided` with `rows`. */
async function announce(transport: FakeTransport, devices: number[], rows: Record<string, JsonValue>[], acc = ACC) {
    // The event's rows are `verify undecided`'s (OmemoTrust with `online`).
    transport.event('verify', 'Undecided', { acc, devices: devices.map((d) => rows.find((r) => r.device === d) ?? row(d)) });
    transport.answer('verify', 'undecided', rows as unknown as JsonValue);
    await flush();
}

async function mountWindow(store: Store) {
    const el = new AimDeviceVerify();
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

async function mountReminder(store: Store) {
    const el = new AimVerifyReminder();
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

async function redraw(el: { updateComplete: Promise<unknown> }) {
    await flush();
    await el.updateComplete;
}

const q = (el: HTMLElement, sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
const text = (el: HTMLElement, sel: string) => q(el, sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;

afterEach(() => {
    document.body.replaceChildren();
});

describe('OwnVerify, the reminder', () => {
    it('reminds of the devices an <Undecided> named, with their names from verify undecided', async () => {
        const { transport, verify } = await setup();
        expect(verify.accounts).toEqual([]);
        // Named at once from the event's own rows, before the read answers.
        transport.event('verify', 'Undecided', { acc: ACC, devices: [row(771001)] });
        expect(verify.devices(ACC).map((d) => [d.device, d.label])).toEqual([[771001, 'Laptop']]);
        await announce(transport, [771001], [row(771001), row(771002, { online: false })]);
        expect(verify.accounts).toEqual([ACC]);
        expect(verify.devices(ACC).map((d) => [d.device, d.label])).toEqual([[771001, 'Laptop']]);
    });

    it('puts a device away with ✕ until an <Undecided> names it again', async () => {
        const { transport, verify } = await setup();
        await announce(transport, [771001], [row(771001)]);
        verify.dismiss(ACC);
        expect(verify.accounts).toEqual([]);
        // Still undecided and online: read again, it stays away.
        transport.event('omemo', 'TrustList', { acc: ACC, jid: ACC, trustList: [] });
        transport.answer('verify', 'undecided', [row(771001)] as unknown as JsonValue);
        await flush();
        expect(verify.accounts).toEqual([]);
        // It came online again.
        await announce(transport, [771001], [row(771001)]);
        expect(verify.devices(ACC).map((d) => d.device)).toEqual([771001]);
    });

    it('lets a device go once it is decided or offline, read again on the own JID’s trust events only', async () => {
        const { transport, verify } = await setup();
        await announce(transport, [771001, 771002], [row(771001), row(771002)]);
        expect(verify.devices(ACC)).toHaveLength(2);
        const reads = () => transport.calls('verify', 'undecided').length;
        const before = reads();
        transport.event('omemo', 'TrustChanged', { acc: ACC, jid: 'pavel@another.im', device: 7, state: 'trusted' });
        expect(reads()).toBe(before);
        transport.event('omemo', 'TrustChanged', { acc: ACC, jid: ACC, device: 771001, state: 'trusted' });
        expect(reads()).toBe(before + 1);
        transport.answer('verify', 'undecided', [row(771002)] as unknown as JsonValue);
        await flush();
        expect(verify.devices(ACC).map((d) => d.device)).toEqual([771002]);
        // The phone left.
        transport.event('presence', 'Changed', { acc: ACC, jid: `${ACC}/phone`, action: 'unavailable' });
        transport.answer('verify', 'undecided', [row(771002, { online: false })] as unknown as JsonValue);
        await flush();
        expect(verify.accounts).toEqual([]);
    });

    it('draws the bar with the amber shield, the line, Verify and ✕, and nothing with no device', async () => {
        const { transport, store } = await setup();
        const el = await mountReminder(store);
        expect(el.hidden).toBe(true);
        expect(q(el, '.bubble')).toBeNull();
        await announce(transport, [771001], [row(771001)]);
        await redraw(el);
        expect(el.hidden).toBe(false);
        expect(text(el, '.line')).toBe('Unverified device on your account');
        expect(q(el, '.glyph svg.shield--unchecked')).not.toBeNull();
        expect(q(el, '.account')).toBeNull();
        await announce(transport, [771002], [row(771001), row(771002)]);
        await redraw(el);
        expect(text(el, '.line')).toBe('2 unverified devices on your account');
        q(el, 'button.dismiss')!.click();
        await redraw(el);
        expect(el.hidden).toBe(true);
    });

    it('names the account after the line where there is more than one', async () => {
        const { transport, store } = await setup([ACC, OTHER]);
        const el = await mountReminder(store);
        await announce(transport, [771001], [row(771001)], OTHER);
        await redraw(el);
        // Short, as the connection notice names it.
        expect(text(el, '.account')).toBe('two');
    });
});

describe('OwnVerify, Verify', () => {
    it('starts a session at once with one device, and its window opens', async () => {
        const { transport, store, verify } = await setup();
        await announce(transport, [771001], [row(771001)]);
        const el = await mountReminder(store);
        await redraw(el);
        q(el, 'button.verify')!.click();
        expect(transport.calls('verify', 'start')[0]![0]).toEqual({ acc: ACC, device: 771001 });
        transport.answer('verify', 'start', session());
        await flush();
        expect(verify.window).toEqual({ acc: ACC, sid: 'a'.repeat(32) });
    });

    it('lists several devices first; a tap starts one', async () => {
        const { transport, store, verify } = await setup();
        await announce(transport, [771001, 771002], [row(771001), row(771002)]);
        verify.verify(ACC);
        expect(transport.calls('verify', 'start')).toHaveLength(0);
        const el = await mountWindow(store);
        expect(q(el, 'aim-sheet')!.getAttribute('heading')).toBe('Verify your device');
        const rows = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('ul.devices button')];
        expect(rows.map((b) => [b.querySelector('.name')!.textContent, b.querySelector('.short')!.textContent])).toEqual([
            ['Laptop', FP.slice(0, 8)],
            ['Phone', FP2.slice(0, 8)],
        ]);
        rows[1]!.click();
        expect(transport.calls('verify', 'start')[0]![0]).toEqual({ acc: ACC, device: 771002 });
    });

    it('says so when the start is refused', async () => {
        const { transport, store, verify } = await setup();
        const started = verify.start(ACC, 771001);
        transport.fail('verify', 'start', '{VERIFY BUSY} four sessions');
        expect(await started).toBeNull();
        expect(store.ui.state.toast).toBe('Verification failed');
        expect(verify.window).toBeNull();
    });

    it("opens the window from own-review's Verify instead of the QR sheet", async () => {
        const { transport, store } = await setup();
        const el = new AimOwnReview();
        el.store = store;
        el.acc = ACC;
        Object.defineProperty(el, 'devices', { get: () => [{ device: 771001, trust: 'undecided', fingerprint: FP, active: true, label: 'Laptop', profiles: [], lastActive: 0, verified: false, newFingerprint: '' }] });
        document.body.appendChild(el);
        await el.updateComplete;
        q(el, 'button.verify')!.click();
        expect(transport.calls('verify', 'start')[0]![0]).toEqual({ acc: ACC, device: 771001 });
        expect(store.ui.state.sheets.some((s) => s.kind === 'verify-keys')).toBe(false);
    });
});

describe('the window', () => {
    async function started(over: Record<string, JsonValue> = {}) {
        const w = await setup();
        const going = w.verify.start(ACC, 771001);
        w.transport.answer('verify', 'start', session(over));
        await going;
        const el = await mountWindow(w.store);
        return { ...w, el };
    }


    it('walks waiting, the emoji, They match, waiting for the other and done', async () => {
        const { transport, el } = await started();
        expect(q(el, 'aim-sheet')!.getAttribute('heading')).toBe('Verify your device');
        expect(text(el, '.who .name')).toBe('Laptop');
        expect(text(el, '.who .short')).toBe(FP.slice(0, 8));
        expect([...el.shadowRoot!.querySelectorAll('.tabs button')].map((b) => b.textContent!.trim())).toEqual(['Emoji', 'QR code', 'Fingerprint']);
        expect(text(el, '.waiting')).toBe('Open the app on the other device');
        expect(q(el, '.match')).toBeNull();

        tell(transport, { state: 'ready', emoji: EMOJI, names: NAMES });
        await redraw(el);
        expect(text(el, '.lead-line')).toBe('Compare the emoji on both devices');
        const items = [...el.shadowRoot!.querySelectorAll('.emoji li')];
        expect(items).toHaveLength(8);
        expect(items[1]!.querySelector('.glyph')!.textContent).toBe('🦄');
        expect(items[1]!.querySelector('.name')!.textContent).toBe('Unicorn');
        q(el, '.match')!.click();
        expect(transport.calls('verify', 'confirm')[0]![0]).toEqual({ acc: ACC, sid: 'a'.repeat(32) });

        tell(transport, { state: 'ready', emoji: EMOJI, names: NAMES, confirmed: true });
        await redraw(el);
        expect(text(el, '.waiting')).toBe('Waiting for the other device');
        expect(q(el, '.match')).toBeNull();

        tell(transport, { state: 'done', confirmed: true, peer_confirmed: true, mutual: true });
        await redraw(el);
        expect(text(el, '.lead.done')).toBe('Devices verified');
        q(el, '.finish')!.click();
        await redraw(el);
        // Done ends nothing more: nothing is cancelled.
        expect(transport.calls('verify', 'cancel')).toHaveLength(0);
        expect(q(el, 'aim-sheet')).toBeNull();
    });

    it("cancels on They don't match and says they didn't match (emoji, QR or fingerprint alike; issue #251, K153)", async () => {
        const { transport, el } = await started({ state: 'ready', emoji: EMOJI, names: NAMES });
        q(el, '.mismatch')!.click();
        expect(transport.calls('verify', 'cancel')[0]![0]).toEqual({ acc: ACC, sid: 'a'.repeat(32), reason: 'mismatch' });
        tell(transport, { state: 'cancelled', reason: 'mismatch', by: 'self' });
        await redraw(el);
        expect(text(el, '.lead.cancelled')).toBe("They didn't match");
        expect(text(el, '.finish')).toBe('Close');
    });

    it('says it was cancelled on the other device', async () => {
        const { transport, el } = await started({ state: 'ready', emoji: EMOJI, names: NAMES });
        tell(transport, { state: 'cancelled', reason: 'peer', by: 'peer' });
        await redraw(el);
        expect(text(el, '.lead.cancelled')).toBe('Cancelled on the other device');
    });

    it('words every way a session ends', () => {
        const end = (reason: string, by = 'self') => verifyEndText(sessionFrom(ACC, { reason, by }));
        expect(end('timeout')).toBe("The other device didn't answer");
        expect(end('user', 'peer')).toBe('Cancelled on the other device');
        expect(end('error')).toBe('Verification failed');
        expect(end('conflict')).toBe('Verification failed');
    });

    it('hides Emoji where the other device cannot speak it, and its match verifies one way', async () => {
        const { transport, el } = await started({ state: 'manual', uri: '' });
        expect([...el.shadowRoot!.querySelectorAll('.tabs button')].map((b) => b.textContent!.trim())).toEqual(['QR code', 'Fingerprint']);
        expect(q(el, '.tabs button.tab-qr')!.classList.contains('on')).toBe(true);
        q(el, '.tabs button.tab-fingerprint')!.click();
        await redraw(el);
        expect(text(el, '.lead-line')).toBe('Compare the fingerprints on both devices');
        expect([...el.shadowRoot!.querySelectorAll('.keys h3')].map((h) => h.textContent)).toEqual(['This device', 'Other device']);
        q(el, '.match')!.click();
        expect(transport.calls('verify', 'confirm')).toHaveLength(1);
        tell(transport, { state: 'done', confirmed: true, mutual: false });
        await redraw(el);
        expect(text(el, '.lead.done')).toBe('Device verified');
    });

    it('cancels a running session when closed, and lets an ended one go', async () => {
        const { transport, el, verify } = await started({ state: 'ready', emoji: EMOJI, names: NAMES });
        q(el, 'aim-sheet')!.dispatchEvent(new CustomEvent('close'));
        expect(transport.calls('verify', 'cancel')[0]![0]).toEqual({ acc: ACC, sid: 'a'.repeat(32), reason: 'user' });
        expect(verify.window).toBeNull();
        await redraw(el);
        expect(q(el, 'aim-sheet')).toBeNull();
    });

    it("shows its own code, and takes the other's: done, or why not", async () => {
        const { transport, el } = await started({ state: 'ready', emoji: EMOJI, names: NAMES });
        q(el, '.tabs button.tab-qr')!.click();
        await redraw(el);
        expect(q(el, 'aim-qr-code')).not.toBeNull();
        expect(text(el, '.code .caption')).toBe('Scan this code on the other device');
        // No camera here: the code is pasted.
        const paste = async (code: string) => {
            const form = q(el, 'form.paste') as HTMLFormElement;
            (form.elements.namedItem('code') as HTMLInputElement).value = code;
            form.dispatchEvent(new Event('submit', { cancelable: true }));
            await flush();
        };
        await paste(`xmpp:${ACC}?omemo-sid-771001=${FP};verify=${'b'.repeat(32)};vsec=x`);
        transport.fail('verify', 'scan', '{VERIFY BAD_URI} another verification');
        await redraw(el);
        expect(text(el, '.error')).toBe('This code is from another verification');
        await paste(`xmpp:${ACC}?omemo-sid-771001=${FP2}`);
        transport.fail('verify', 'scan', '{VERIFY KEY_MISMATCH} not the pinned key');
        await redraw(el);
        expect(text(el, '.error')).toBe("The code's key is not this device's");
        // By the code (libtacky 1.5.0), whatever the words.
        await paste(`xmpp:${ACC}?omemo-sid-771001=${FP};verify=${'b'.repeat(32)};vsec=x`);
        transport.fail('verify', 'scan', 'код от другой проверки', { code: 'VERIFY BAD_URI' });
        await redraw(el);
        expect(text(el, '.error')).toBe('This code is from another verification');
        await paste(`xmpp:${ACC}?omemo-sid-771001=${FP2}`);
        transport.fail('verify', 'scan', 'ключ не тот', { code: 'VERIFY KEY_MISMATCH' });
        await redraw(el);
        expect(text(el, '.error')).toBe("The code's key is not this device's");
        const code = `xmpp:${ACC}?omemo-sid-771001=${FP};verify=${'a'.repeat(32)};vsec=x`;
        await paste(code);
        expect(transport.calls('verify', 'scan').at(-1)![0]).toEqual({ acc: ACC, sid: 'a'.repeat(32), uri: code });
        transport.answer('verify', 'scan', session({ state: 'done', mutual: true }));
        await redraw(el);
        expect(q(el, '.error')).toBeNull();
        expect(text(el, '.lead.done')).toBe('Devices verified');
    });

    it("opens by itself for a responder's session, one at a time", async () => {
        const { transport, store, verify } = await setup();
        const el = await mountWindow(store);
        expect(q(el, 'aim-sheet')).toBeNull();
        tell(transport, { role: 'responder', state: 'ready', emoji: EMOJI, names: NAMES });
        await redraw(el);
        expect(q(el, 'aim-sheet')!.getAttribute('heading')).toBe('Verify your device');
        expect(el.shadowRoot!.querySelectorAll('.emoji li')).toHaveLength(8);
        // A second one waits for the first window.
        tell(transport, { sid: 'c'.repeat(32), device: 771002, label: 'Phone', role: 'responder', state: 'waiting' });
        expect(verify.window!.sid).toBe('a'.repeat(32));
        // The first one's later word does not open it again once closed.
        verify.close();
        expect(verify.window!.sid).toBe('c'.repeat(32));
        tell(transport, { role: 'responder', state: 'ready', emoji: EMOJI, names: NAMES });
        expect(verify.window!.sid).toBe('c'.repeat(32));
    });

    it("gives way to the other device's request when both pressed Verify", async () => {
        const { transport, store, verify } = await setup();
        await mountWindow(store);
        const started = verify.start(ACC, 771001);
        transport.answer('verify', 'start', session());
        await started;
        expect(verify.window!.sid).toBe('a'.repeat(32));
        tell(transport, { role: 'initiator', state: 'cancelled', reason: 'conflict', by: 'self' });
        tell(transport, { sid: 'd'.repeat(32), role: 'responder', state: 'waiting' });
        expect(verify.window!.sid).toBe('d'.repeat(32));
    });

    it('lets the reminder go when the session is done', async () => {
        const { transport, verify } = await setup();
        await announce(transport, [771001], [row(771001)]);
        tell(transport, { state: 'done', mutual: true });
        expect(verify.accounts).toEqual([]);
    });
});

describe('one prompt for a device of ours', () => {
    const LONG = 'ann.with.a.rather.long.name@chat.another-example-server.im';

    async function both(store: Store) {
        const prompt = new AimNewDevicePrompt();
        prompt.store = store;
        document.body.appendChild(prompt);
        const win = await mountWindow(store);
        await prompt.updateComplete;
        return { prompt, win };
    }

    /** Every dialog drawn now, by its sheet. */
    const sheets = (...els: HTMLElement[]) => els.flatMap((el) => [...el.shadowRoot!.querySelectorAll('aim-sheet')]);

    it('asks once at start: the new-device question is the verify window, and a session of that device takes its place', async () => {
        const { transport, store, verify } = await setup();
        newDevicePrompts(store);
        const { prompt, win } = await both(store);
        // At start: the pull re-tells the device, the reminder names it online.
        transport.event('omemo', 'NewDevice', { acc: ACC, jid: ACC, device: 771001, fingerprint: FP, profiles: ['v2'], own: true });
        await announce(transport, [771001], [row(771001)]);
        await redraw(win);
        await prompt.updateComplete;
        expect(sheets(prompt, win)).toHaveLength(1);
        expect(q(win, 'aim-sheet')!.dataset.state).toBe('offer');
        // The other device pressed Verify: its request opens here in the same window.
        tell(transport, { role: 'responder', state: 'ready', emoji: EMOJI, names: NAMES });
        await redraw(win);
        expect(sheets(prompt, win)).toHaveLength(1);
        expect(q(win, 'aim-sheet')!.dataset.state).toBe('ready');
        expect(win.shadowRoot!.querySelectorAll('.emoji li')).toHaveLength(8);
        // Nothing waits behind it: closed, no second window comes.
        verify.close();
        await redraw(win);
        expect(sheets(prompt, win)).toHaveLength(0);
        expect(verify.window).toBeNull();
    });

    it("turns a manual window into the other device's emoji when its request replaces it", async () => {
        const { transport, store, verify } = await setup();
        const win = await mountWindow(store);
        const going = verify.start(ACC, 771001);
        transport.answer('verify', 'start', session({ state: 'manual' }));
        await going;
        await redraw(win);
        expect(q(win, 'aim-sheet')!.dataset.state).toBe('manual');
        // libtacky ends the manual session as the other device's request comes in.
        tell(transport, { state: 'cancelled', reason: 'conflict', by: 'self' });
        tell(transport, { sid: 'd'.repeat(32), role: 'responder', state: 'ready', emoji: EMOJI, names: NAMES });
        await redraw(win);
        expect(verify.window).toEqual({ acc: ACC, sid: 'd'.repeat(32) });
        expect(win.shadowRoot!.querySelectorAll('aim-sheet')).toHaveLength(1);
        expect(win.shadowRoot!.querySelectorAll('.emoji li')).toHaveLength(8);
        verify.close();
        expect(verify.window).toBeNull();
    });

    it('lets the offer go once the device is decided elsewhere', async () => {
        const { transport, verify } = await setup();
        verify.offer(ACC, 771001, FP);
        expect(verify.window?.offer?.device).toBe(771001);
        transport.event('omemo', 'TrustChanged', { acc: ACC, jid: ACC, device: 771001, state: 'trusted' });
        expect(verify.window).toBeNull();
    });

    it('says the device is one of ours on the account, by its whole JID, in the offer and the emoji', async () => {
        const { transport, store, verify } = await setup([LONG]);
        const win = await mountWindow(store);
        verify.offer(LONG, 771001, FP);
        await redraw(win);
        expect(q(win, 'aim-sheet')!.getAttribute('heading')).toBe('Verify your device');
        expect(text(win, '.account')).toBe(`A new device signed in to ${LONG}.`);
        expect(text(win, '.account .jid')).toBe(LONG);
        // No label known yet: the name says the id.
        expect(text(win, '.who .name')).toBe('Device 771001');
        // Past the moment an unasked question's buttons wait (modal-layer.ts GUARD_MS).
        expireLayerGuards();
        q(win, 'button.verify')!.click();
        transport.answer('verify', 'start', session({ acc: LONG, state: 'ready', emoji: EMOJI, names: NAMES }));
        await redraw(win);
        expect(q(win, 'aim-sheet')!.dataset.state).toBe('ready');
        expect(text(win, '.account')).toBe(`Your other device on ${LONG}.`);
        expect(text(win, '.account .jid')).toBe(LONG);
        expect(text(win, '.who .name')).toBe('Laptop');
        expect(text(win, '.who .id')).toBe('#771001');
        expect(win.shadowRoot!.querySelectorAll('.emoji li')).toHaveLength(8);
    });
});
