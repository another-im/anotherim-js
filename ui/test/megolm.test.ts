// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { OutboundFrame } from '../src/protocol/frames.js';
import type { MatrixDevice } from '../src/protocol/generated/api.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MEGOLM_PEER, MEGOLM_PEER_DEVICE, MEGOLM_PEER_GONE, MEGOLM_PEER_MXID, MEGOLM_PEER_OMEMO } from '../src/protocol/mock/matrix.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { MEGOLM_NS, boundOmemo, crossSigningWord, liveDevices, megolmMode, megolmReason, memberJid, ownCrossSigning, rowAtGateway, rowIsMegolm } from '../src/protocol/megolm.js';
import { isGatewayFileUrl, isMatrixUrl, isMegolmUrl, loggable } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import { SWITCH_WAIT, matrixChats, megolmRefusalText } from '../src/state/matrix.js';
import { matrixWithheldText } from '../src/views/unreadable-row.js';
import { megolmChannels, megolmRotationText } from '../src/state/megolm-channels.js';
import { missingFeatures, needsAppText } from '../src/state/requires.js';
import { mux } from '../src/state/mux.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/encryption-info.js';
import '../src/views/trust-list.js';
import '../src/views/mux.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import type { AimMuxChannelNew } from '../src/views/mux.js';
import { waitUntil } from './timing.js';

/*
 * megolm/0 in the app (libtacky's docs/protocol/megolm-0.md): Megolm as a
 * property of any chat whose `matrix state` says encrypted, not of gateway
 * chats only; the padlock's Megolm choice beside OMEMO; one trust flow (one
 * verify entry, a Megolm device and the OMEMO device it is bound to on one
 * row); a MUX channel's mode chosen at creation. Against the mock's Pavel
 * (mock/matrix.ts `mock.megolmChat`): no Matrix gateway anywhere.
 */

const ACC = 'ann@another.im';

afterEach(() => {
    document.body.replaceChildren();
    localStorage.clear();
});

function tap(transport: MockTransport): (module: string, method: string) => Record<string, unknown>[] {
    const sent: OutboundFrame[] = [];
    const send = transport.send.bind(transport);
    transport.send = (frame) => {
        sent.push(frame);
        send(frame);
    };
    return (module, method) => sent.filter((f) => f[0] === module && f[1] === method).map((f) => (f[2] ?? {}) as Record<string, unknown>);
}

async function world(megolm = true) {
    const transport = new MockTransport({ autoScript: false });
    const calls = tap(transport);
    const backend = new Backend(transport, { timeoutMs: 4000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    if (megolm) backend.notify('mock', 'megolmChat', {});
    return { transport, backend, store, calls };
}

async function chatPage(jid: string, megolm = true) {
    const w = await world(megolm);
    const { store } = w;
    await store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.append(view);
    await view.updateComplete;
    const root = view.shadowRoot!;
    const lock = () => root.querySelector<HTMLButtonElement>('.tool.lock');
    return { ...w, view, root, lock };
}

async function infoPage(store: Store, jid: string): Promise<AimEncryptionInfo> {
    const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = jid;
    document.body.append(el);
    await el.updateComplete;
    return el;
}

const dev = (over: Partial<MatrixDevice> & Record<string, unknown> = {}): MatrixDevice =>
    ({ mxid: '@p:x', device_id: 'D', name: '', ed25519: '', curve25519: '', trust: 'unverified', signed_by_ssk: false, first_seen: 0, last_used: 0, ...over }) as MatrixDevice;

describe("the names megolm/0 adds (protocol/megolm.ts)", () => {
    it('takes an OMEMO binding only when libtacky says it is bound', () => {
        expect(boundOmemo(dev({ omemo_device: 31415, bound: true }))).toBe(31415);
        expect(boundOmemo(dev({ omemo_device: 31415 }))).toBe(0);
        expect(boundOmemo(dev({ omemo_device: 31415, bound: false }))).toBe(0);
        expect(boundOmemo(dev({ omemo_device: 0, bound: true }))).toBe(0);
        expect(boundOmemo(dev())).toBe(0);
    });

    it("takes a member's JID from libtacky, never from the user id", () => {
        expect(memberJid({ jid: 'pavel@another.im' })).toBe('pavel@another.im');
        expect(memberJid({})).toBe('');
    });

    it("tells a gateway's chat from a Megolm chat between XMPP accounts by the row's word", () => {
        expect(rowAtGateway({ matrix: { encrypted: false, trust: 'none', gateway: true } })).toBe(true);
        expect(rowAtGateway({ matrix: { encrypted: true, trust: 'unverified', gateway: false } })).toBe(false);
        expect(rowAtGateway({})).toBe(false);
        expect(rowIsMegolm({ matrix: { encrypted: false, trust: 'none', gateway: false } })).toBe(false);
        expect(rowIsMegolm({ matrix: { encrypted: true, trust: 'unverified', gateway: false } })).toBe(true);
        expect(rowIsMegolm({ matrix: { encrypted: false, trust: 'none', gateway: true } })).toBe(true);
        expect(megolmMode({ requires: [MEGOLM_NS] })).toBe(true);
        expect(megolmMode({ requires: [] })).toBe(false);
    });

    it("reads libtacky's reason word off a refusal, and words it", () => {
        expect(megolmReason('no_devices')).toBe('no_devices');
        expect(megolmReason('pavel@another.im cannot be a Megolm chat: anonymous_room')).toBe('anonymous_room');
        expect(megolmReason('Encryption could not be turned on: open_room')).toBe('open_room');
        expect(megolmReason('the gateway said no')).toBe('');
        expect(megolmRefusalText('room@muc.another.im cannot be a Megolm chat: no_members')).toBe("The room's member list hasn't come yet");
        expect(megolmRefusalText('Megolm is off for this account')).toBe('Megolm is off for this account');
        expect(megolmRefusalText('the gateway said no')).toBe('the gateway said no');
        expect(megolmRefusalText('')).toBe('No answer');
    });

    it("words a withheld key's reason as libtacky says it, and keeps one it does not know", () => {
        expect(matrixWithheldText({ reason: 'withheld', text: "The key to this message was withheld: the sender's device has blocked this device." })).toBe(
            "The key was withheld: the sender's device has blocked this one.",
        );
        expect(matrixWithheldText({ reason: 'withheld', text: 'The key to this message was withheld: the sender shares keys with verified devices only.' })).toBe(
            'The key was withheld: the sender shares keys with verified devices only.',
        );
        expect(matrixWithheldText({ reason: 'withheld', text: 'Something else.' })).toBe('Something else.');
        expect(matrixWithheldText({ reason: 'no_key', text: 'The key to this message has not arrived yet.' })).toBe('');
    });

    it('counts a gone device as none', () => {
        expect(liveDevices({ devices: [dev({ device_id: 'A', gone: true }), dev({ device_id: 'B' })] }).map((d) => d.device_id)).toEqual(['B']);
        expect(liveDevices({ devices: [dev({ gone: true })] })).toEqual([]);
    });

    it('treats a megolm+https file as an encrypted one the backend opens, its key never shown', () => {
        const url = `megolm+https://upload.another.im/abc/minutes.pdf#${'ab'.repeat(80)}`;
        expect(isMegolmUrl(url)).toBe(true);
        expect(isMatrixUrl(url)).toBe(true);
        expect(isGatewayFileUrl(url)).toBe(true);
        expect(loggable(url)).toBe('megolm+https://upload.another.im/abc/minutes.pdf#...');
        expect(isMegolmUrl('https://upload.another.im/abc')).toBe(false);
    });
});

describe('a Megolm chat between XMPP accounts', () => {
    it("is no Megolm chat until it is encrypted, though `matrix state` names the peer's devices", async () => {
        const { store } = await world();
        const mx = matrixChats(store);
        mx.peek(ACC, MEGOLM_PEER);
        await waitUntil(() => mx.othersHaveDevices(ACC, MEGOLM_PEER));
        expect(mx.entry(ACC, MEGOLM_PEER)).toBeNull();
        expect(mx.isMatrix(ACC, MEGOLM_PEER)).toBe(false);
        expect(mx.atGateway(ACC, MEGOLM_PEER)).toBe(false);
        expect(mx.peerMxid(ACC, MEGOLM_PEER)).toBe(MEGOLM_PEER_MXID);
        expect(mx.memberName(ACC, MEGOLM_PEER_MXID)).toBe('Pavel');
        // A contact libtacky has no Megolm answer for: nothing, and asked once.
        mx.peek(ACC, 'mira@example.org');
        await new Promise((r) => setTimeout(r, 50));
        expect(mx.othersHaveDevices(ACC, 'mira@example.org')).toBe(false);
    });

    it('is offered on the padlock beside OMEMO, asked first, and then wears the Megolm shield', async () => {
        const { store, lock, calls, view } = await chatPage(MEGOLM_PEER);
        const mx = matrixChats(store);
        await waitUntil(() => !!lock() && mx.othersHaveDevices(ACC, MEGOLM_PEER) && !!mx.ownKeys(ACC));
        await view.updateComplete;
        lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        const menu = store.ui.state.menu!;
        const labels = menu.items.map((i) => i.label);
        expect(labels.slice(0, 3)).toEqual(['OMEMO', 'Megolm', 'No encryption']);
        const asked: string[] = [];
        (store.ui as unknown as { confirm: (o: { title: string }) => Promise<boolean> }).confirm = async (o) => (asked.push(o.title), true);
        menu.items.find((i) => i.label === 'Megolm')!.run();
        await waitUntil(() => calls('matrix', 'set_encrypted').length === 1);
        expect(asked).toEqual(['Switch to Megolm?']);
        // The answer is not the switch: the chat is Megolm once <State> says so.
        expect(calls('matrix', 'set_encrypted')[0]).toEqual({ acc: ACC, jid: MEGOLM_PEER });
        await waitUntil(() => mx.entry(ACC, MEGOLM_PEER)?.encrypted === true && !!lock()?.querySelector('.matrix-shield'));
        expect(lock()!.getAttribute('title')).toBe('Megolm · devices not verified; tap for the encryption, hold for the keys');
        // A tap: what it is, emoji verification, the window -- no Matrix words, no switch back.
        lock()!.click();
        const tapMenu = store.ui.state.menu!;
        expect(tapMenu.title).toBe('Encrypted with Megolm');
        expect(tapMenu.subtitle).toBeUndefined();
        expect(tapMenu.items.map((i) => i.label)).toEqual(['Verify with emoji', 'Encryption information']);
        tapMenu.items[0]!.run();
        await waitUntil(() => calls('matrix', 'verify_user').length === 1);
        expect(calls('matrix', 'verify_user')[0]).toMatchObject({ mxid: MEGOLM_PEER_MXID });
    });

    it("is offered on the tap's menu for a contact with Megolm and no OMEMO", async () => {
        const { store, backend, lock, calls, view } = await chatPage(MEGOLM_PEER);
        const mx = matrixChats(store);
        // Pavel's app announces no OMEMO: the padlock cannot switch, a tap opens its menu.
        const state = { jid: MEGOLM_PEER, enabled: false, explicit: false, peer_supports: 'no', reason: 'peer_unsupported', profiles: [], legacy_jids: [] };
        backend.notify('mock', 'emit', { module: 'omemo', name: 'ChatState', args: { acc: ACC, jid: MEGOLM_PEER, state } });
        await waitUntil(() => lock()?.getAttribute('aria-haspopup') === 'menu' && mx.othersHaveDevices(ACC, MEGOLM_PEER) && !!mx.ownKeys(ACC));
        await view.updateComplete;
        lock()!.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Not end-to-end encrypted');
        expect(menu.items[0]!.label).toBe('Megolm');
        (store.ui as unknown as { confirm: () => Promise<boolean> }).confirm = async () => true;
        menu.items[0]!.run();
        await waitUntil(() => calls('matrix', 'set_encrypted').length === 1);
    });

    it('is not offered for a contact without a Megolm device', async () => {
        const { store, lock, view } = await chatPage(MEGOLM_PEER, false);
        await waitUntil(() => !!lock() && !!matrixChats(store).ownKeys(ACC));
        await new Promise((r) => setTimeout(r, 50));
        await view.updateComplete;
        await waitUntil(() => matrixChats(store).peek(ACC, MEGOLM_PEER).known);
        await view.updateComplete;
        lock()!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
        // libtacky's reason no_devices in a 1:1: nothing to offer, as for most contacts.
        expect(store.ui.state.menu!.items.map((i) => i.label)).not.toContain('Megolm');
    });
});

describe('one trust flow', () => {
    it("shows a Megolm chat's device as one row, the OMEMO key it is bound to a detail of it", async () => {
        const { store } = await world();
        await matrixChats(store).setEncrypted(ACC, MEGOLM_PEER);
        await waitUntil(() => matrixChats(store).isMatrix(ACC, MEGOLM_PEER));
        const el = await infoPage(store, MEGOLM_PEER);
        const root = el.shadowRoot!;
        await waitUntil(() => !!root.querySelector(`.mx-device[data-device="${MEGOLM_PEER_DEVICE}"] .omemo-bound`));
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Encryption');
        expect(root.querySelector('.status .title')!.textContent).toBe('Encrypted with Megolm');
        expect(root.querySelector('.matrix-member h4')!.textContent).toContain('Pavel');
        const row = root.querySelector(`.mx-device[data-device="${MEGOLM_PEER_DEVICE}"]`)!;
        expect(row.querySelector('.omemo-bound')!.getAttribute('data-omemo')).toBe(String(MEGOLM_PEER_OMEMO));
        // One trust word per row, whichever verified it.
        expect(row.querySelectorAll('button.trust')).toHaveLength(1);
        await waitUntil(() => !!row.querySelector('aim-fingerprint[colored]'));
        expect((row.querySelector('aim-fingerprint[colored]') as unknown as { value: string }).value).toMatch(/^05a1b2c3/);
        expect(root.textContent).not.toContain('Matrix');
    });

    it("redraws a device's row at <DeviceTrust>, and shows a gone device dimmed, counting for nothing", async () => {
        const { store, backend } = await world();
        await matrixChats(store).setEncrypted(ACC, MEGOLM_PEER);
        await waitUntil(() => matrixChats(store).view(ACC, MEGOLM_PEER).known);
        const el = await infoPage(store, MEGOLM_PEER);
        const root = el.shadowRoot!;
        const row = (id: string) => root.querySelector<HTMLElement>(`.mx-device[data-device="${id}"]`);
        await waitUntil(() => !!row(MEGOLM_PEER_GONE));
        expect(row(MEGOLM_PEER_GONE)!.dataset.gone).toBe('1');
        expect(row(MEGOLM_PEER_GONE)!.querySelector('.sub')!.textContent).toContain('No longer used');
        expect(row(MEGOLM_PEER_DEVICE)!.dataset.gone).toBeUndefined();
        // Verified on the OMEMO side (a scanned code): libtacky tells the bound Megolm device's new word.
        backend.notify('mock', 'deviceTrust', { mxid: MEGOLM_PEER_MXID, device: MEGOLM_PEER_DEVICE, trust: 'verified' });
        await waitUntil(() => row(MEGOLM_PEER_DEVICE)?.dataset.trust === 'verified');
        // The gone laptop, still unverified, does not keep the chat from "verified".
        expect(matrixChats(store).entry(ACC, MEGOLM_PEER)!.trust).toBe('verified');
    });

    it("offers emoji beside the QR code where the contact has a Megolm device, the QR code alone where not", async () => {
        const { store, calls } = await world();
        const el = await infoPage(store, MEGOLM_PEER);
        const root = el.shadowRoot!;
        await waitUntil(() => root.querySelector('.tool.verify')?.getAttribute('aria-haspopup') === 'menu');
        root.querySelector<HTMLButtonElement>('.tool.verify')!.click();
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => i.label)).toEqual(['Verify with emoji', 'Verify keys with a QR code']);
        menu.items[0]!.run();
        await waitUntil(() => calls('matrix', 'verify_user').length === 1);
        expect(calls('matrix', 'verify_user')[0]).toMatchObject({ mxid: MEGOLM_PEER_MXID });
        el.remove();

        const plain = await infoPage(store, 'mira@example.org');
        await new Promise((r) => setTimeout(r, 50));
        await plain.updateComplete;
        expect(plain.shadowRoot!.querySelector('.tool.verify')!.hasAttribute('aria-haspopup')).toBe(false);
    });

    it('names the Megolm device an OMEMO device is bound to on its row', async () => {
        const { store } = await world();
        const list = document.createElement('aim-trust-list') as HTMLElement & { store: Store; acc: string; jid: string; updateComplete: Promise<boolean> };
        Object.assign(list, { store, acc: ACC, jid: MEGOLM_PEER });
        document.body.append(list);
        await list.updateComplete;
        await waitUntil(() => !!list.shadowRoot!.querySelector(`.device[data-device="${MEGOLM_PEER_OMEMO}"] .megolm`));
        expect(list.shadowRoot!.querySelector(`.device[data-device="${MEGOLM_PEER_OMEMO}"] .megolm`)!.textContent!.trim()).toBe(`· Megolm ${MEGOLM_PEER_DEVICE}`);
    });
});

describe("a MUX channel's mode", () => {
    async function room(mode: boolean, device = true) {
        const w = await world(false);
        w.backend.notify('mock', 'mux_room', {});
        await waitUntil(() => w.store.state.chats.some((c) => c.mux_room));
        w.backend.notify('mock', 'megolmMode', { mode, device });
        await mux(w.store).refreshChannels(ACC, MUX_ROOM);
        return w;
    }

    it('offers OMEMO and Megolm for a new channel where the service has megolm/0, text or voice, and asks for megolm/0', async () => {
        const { store, calls } = await room(true);
        await waitUntil(() => megolmChannels(store).modeOffered(ACC, MUX_ROOM) === true);
        const el = document.createElement('aim-mux-channel-new') as AimMuxChannelNew;
        Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const radio = (name: string, value: string) => root.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!;
        expect(radio('mode', 'omemo').checked).toBe(true);
        expect(radio('kind', 'text').checked).toBe(true);
        const name = root.querySelector<HTMLInputElement>('input.name')!;
        name.value = 'Talk';
        name.dispatchEvent(new Event('input'));
        radio('mode', 'megolm').click();
        radio('kind', 'voice').click();
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => calls('mux', 'create_channel').length === 1);
        expect(calls('mux', 'create_channel')[0]).toMatchObject({ name: 'Talk', kind: 'voice', requires: [MEGOLM_NS] });
    });

    it('offers no choice where the service has no megolm/0, and an OMEMO channel asks for nothing', async () => {
        const { store, calls } = await room(false);
        await waitUntil(() => megolmChannels(store).modeOffered(ACC, MUX_ROOM) === false);
        const el = document.createElement('aim-mux-channel-new') as AimMuxChannelNew;
        Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('input[name="mode"]')).toBeNull();
        const name = root.querySelector<HTMLInputElement>('input.name')!;
        name.value = 'Plain';
        name.dispatchEvent(new Event('input'));
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => calls('mux', 'create_channel').length === 1);
        expect(calls('mux', 'create_channel')[0]!.requires).toBeUndefined();
        expect(calls('mux', 'create_channel')[0]!.kind).toBe('text');
    });

    it('makes a stage: a voice channel with voice_stage, the audience raising hands (libtacky 1.3.0-rc9)', async () => {
        const { store, calls } = await room(false);
        const el = document.createElement('aim-mux-channel-new') as AimMuxChannelNew;
        Object.assign(el, { store, acc: ACC, jid: MUX_ROOM, close: () => undefined });
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        const name = root.querySelector<HTMLInputElement>('input.name')!;
        name.value = 'Town hall';
        name.dispatchEvent(new Event('input'));
        root.querySelector<HTMLInputElement>('input[name="kind"][value="stage"]')!.click();
        await el.updateComplete;
        root.querySelector<HTMLFormElement>('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await waitUntil(() => calls('mux', 'create_channel').length === 1);
        expect(calls('mux', 'create_channel')[0]).toMatchObject({ name: 'Town hall', kind: 'voice', voice_stage: true });
    });

    it("says how often a Megolm channel's key changes, the defaults where the channel says none", () => {
        expect(megolmRotationText({})).toBe('A new key every 7 days or 100 messages');
        expect(megolmRotationText({ rotation_period_ms: 3_600_000, rotation_period_msgs: 1 })).toBe('A new key every 1 hour or 1 message');
        expect(megolmRotationText({ rotation_period_ms: 86_400_000, rotation_period_msgs: 500 })).toBe('A new key every 1 day or 500 messages');
        expect(megolmRotationText(undefined)).toBe('');
    });

    it("is Megolm from the start: a channel row requiring megolm/0 wears Megolm's padlock before libtacky's word, never OMEMO's", async () => {
        const w = await world(false);
        const jid = 'another.talk@mux.another.im';
        const row = { jid, name: 'Talk', groupchat: true, mux_room: MUX_ROOM, requires: [MEGOLM_NS] } as unknown as (typeof w.store.state.chats)[number];
        w.store.state.chats = [...w.store.state.chats, row];
        const mx = matrixChats(w.store);
        expect(mx.entry(ACC, jid)).toEqual({ encrypted: true, trust: 'unverified' });
        const view = document.createElement('aim-chat-view') as AimChatView;
        Object.assign(view, { store: w.store, acc: ACC, chat: row, messages: [] });
        document.body.append(view);
        await view.updateComplete;
        const lock = view.shadowRoot!.querySelector<HTMLButtonElement>('.tool.lock')!;
        expect(lock.classList.contains('channel-lock')).toBe(false);
        expect(lock.querySelector('.matrix-shield [data-megolm]')).not.toBeNull();
        expect(lock.getAttribute('title')).toContain('Megolm');
        // Megolm off on this device: no padlock at all (the composer says "Needs Megolm.").
        w.store.settings.set('matrix_e2e_enabled', '0');
        view.requestUpdate();
        await view.updateComplete;
        expect(view.shadowRoot!.querySelector('.tool.lock')).toBeNull();
    });

    it('shows a Megolm channel as unsupported on a device without Megolm, usable with it', async () => {
        const off = await room(true, false);
        const c = { jid: 'another.m@mux.another.im', requires: [MEGOLM_NS] };
        await waitUntil(() => megolmChannels(off.store).device(ACC) === false);
        expect(missingFeatures(off.store, ACC, c)).toEqual([MEGOLM_NS]);
        expect(needsAppText([MEGOLM_NS])).toBe('Needs Megolm.');
        expect(needsAppText(['https://ns.another.im/future/9'])).toBe('Needs a newer app.');
        const on = await room(true, true);
        await waitUntil(() => megolmChannels(on.store).device(ACC) === true);
        expect(missingFeatures(on.store, ACC, c)).toEqual([]);
    });
});

/*
 * Owner ruling 2026-11-30: a device that cannot get the account's
 * cross-signing seeds (libtacky's `cross_signing` unavailable, own_keys and
 * <CrossSigning>) is told so and offered "Reset Matrix encryption keys";
 * the reset happens only on the user's press, never by itself.
 */
describe('the reset of the Matrix encryption keys', () => {
    async function ownWindow(megolm = false) {
        const w = await world(megolm);
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        Object.assign(el, { store: w.store, acc: ACC, jid: ACC });
        document.body.append(el);
        await el.updateComplete;
        const row = () => el.shadowRoot!.querySelector('.xsign-reset');
        const button = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.xsign-reset .reset-xsign');
        return { ...w, el, row, button };
    }

    function answerConfirm(store: Store, answers: boolean[]): string[] {
        const asked: string[] = [];
        (store.ui as unknown as { confirm: (o: { title: string }) => Promise<boolean> }).confirm = async (o) => {
            asked.push(o.title);
            return answers.shift() ?? false;
        };
        return asked;
    }

    it('reads cross_signing off own_keys and <CrossSigning>, anything else as unsaid', () => {
        expect(ownCrossSigning({ cross_signing: '' })).toBe('');
        expect(ownCrossSigning({ cross_signing: 'unavailable' })).toBe('unavailable');
        expect(ownCrossSigning({ cross_signing: 'other' })).toBe('');
        expect(ownCrossSigning(null)).toBe('');
        expect(crossSigningWord('waiting')).toBe('waiting');
        expect(crossSigningWord(1)).toBe('');
    });

    it("shows the row in the account's Encryption window only while unavailable, and it goes on ready", async () => {
        const { store, backend, el, row, calls } = await ownWindow();
        const mx = matrixChats(store);
        await waitUntil(() => mx.crossSigning(ACC) === 'ready');
        await el.updateComplete;
        expect(row()).toBeNull();
        backend.notify('mock', 'crossSigning', { state: 'waiting' });
        await waitUntil(() => mx.crossSigning(ACC) === 'waiting');
        await el.updateComplete;
        expect(row()).toBeNull();
        backend.notify('mock', 'crossSigning', { state: 'unavailable' });
        await waitUntil(() => !!row());
        expect(row()!.textContent).toContain("This device can't get your verification keys. Verify it from another device, or reset.");
        expect(row()!.querySelector('.reset-xsign')!.textContent!.trim()).toBe('Reset Matrix encryption keys');
        backend.notify('mock', 'crossSigning', { state: 'ready' });
        await waitUntil(() => !row());
        // Told, and never reset by itself.
        expect(calls('matrix', 'reset_cross_signing')).toEqual([]);
    });

    it("shows it in a Megolm chat's Encryption window too, where this device's keys are shown", async () => {
        const w = await world(true);
        const mx = matrixChats(w.store);
        await waitUntil(() => mx.peek(ACC, MEGOLM_PEER).known && mx.othersHaveDevices(ACC, MEGOLM_PEER));
        await mx.setEncrypted(ACC, MEGOLM_PEER);
        await waitUntil(() => mx.isMatrix(ACC, MEGOLM_PEER));
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        Object.assign(el, { store: w.store, acc: ACC, jid: MEGOLM_PEER });
        document.body.append(el);
        await el.updateComplete;
        await waitUntil(() => !!el.shadowRoot!.querySelector('[data-megolm]') && !!el.shadowRoot!.querySelector('.matrix-own .reset-xsign'));
        expect(el.shadowRoot!.querySelector('.xsign-reset')).toBeNull();
        w.backend.notify('mock', 'crossSigning', { state: 'unavailable' });
        await waitUntil(() => !!el.shadowRoot!.querySelector('[data-megolm] + .xsign-reset .reset-xsign'));
        // The row stands in for the quiet button: one reset control.
        expect(el.shadowRoot!.querySelector('.matrix-own .reset-xsign')).toBeNull();
        expect(el.shadowRoot!.querySelectorAll('.reset-xsign')).toHaveLength(1);
        expect(w.calls('matrix', 'reset_cross_signing')).toEqual([]);
    });

    it('calls reset_cross_signing once per confirmed press, and never without one', async () => {
        const { store, backend, button, row, calls } = await ownWindow();
        backend.notify('mock', 'crossSigning', { state: 'unavailable' });
        await waitUntil(() => !!button());
        // The state said again, own_keys read again: still nothing.
        backend.notify('mock', 'crossSigning', { state: 'unavailable' });
        await waitUntil(() => calls('matrix', 'own_keys').length >= 1);
        expect(calls('matrix', 'reset_cross_signing')).toEqual([]);
        // Pressed, then No: nothing.
        const asked = answerConfirm(store, [false, true, true]);
        button()!.click();
        await waitUntil(() => asked.length === 1);
        expect(calls('matrix', 'reset_cross_signing')).toEqual([]);
        // Pressed twice, Yes both times: one reset.
        button()!.click();
        button()!.click();
        await waitUntil(() => calls('matrix', 'reset_cross_signing').length === 1 && asked.length === 3);
        expect(asked).toEqual(['Reset Matrix encryption keys?', 'Reset Matrix encryption keys?', 'Reset Matrix encryption keys?']);
        expect(calls('matrix', 'reset_cross_signing')).toEqual([{ acc: ACC }]);
        // The mock says ready after it: the row goes, nothing more is sent.
        await waitUntil(() => !row());
        expect(calls('matrix', 'reset_cross_signing')).toHaveLength(1);
    });
});

describe('turning Megolm on', () => {
    it('gives up "Turning on…" with a toast when <State> never says encrypted after an accepted set_encrypted', async () => {
        const { store } = await world(true);
        const mx = matrixChats(store);
        const was = SWITCH_WAIT.ms;
        SWITCH_WAIT.ms = 60;
        const toasts: string[] = [];
        (store.ui as unknown as { toast: (text: string) => void }).toast = (text) => toasts.push(text);
        // Accepted, and nothing more ever comes.
        (store.api as unknown as { matrixSetEncrypted: () => Promise<void> }).matrixSetEncrypted = async () => undefined;
        try {
            await mx.setEncrypted(ACC, MEGOLM_PEER);
            expect(mx.switching(ACC, MEGOLM_PEER)).toBe(true);
            await waitUntil(() => !mx.switching(ACC, MEGOLM_PEER));
            expect(toasts).toEqual(['Could not encrypt the chat: No answer']);
        } finally {
            SWITCH_WAIT.ms = was;
        }
    });

    it('ends "Turning on…" with libtacky\'s reason in words when it refuses afterwards (<DecryptFailed> check)', async () => {
        const { store, backend } = await world(true);
        const mx = matrixChats(store);
        const toasts: string[] = [];
        (store.ui as unknown as { toast: (text: string) => void }).toast = (text) => toasts.push(text);
        (store.api as unknown as { matrixSetEncrypted: () => Promise<void> }).matrixSetEncrypted = async () => undefined;
        await mx.setEncrypted(ACC, MEGOLM_PEER);
        expect(mx.switching(ACC, MEGOLM_PEER)).toBe(true);
        backend.notify('mock', 'emit', { module: 'matrix', name: 'DecryptFailed', args: { acc: ACC, jid: MEGOLM_PEER, reason: 'check', text: 'Encryption could not be turned on: no_devices' } });
        await waitUntil(() => !mx.switching(ACC, MEGOLM_PEER));
        // libtacky's reason word, in the reader's words.
        expect(toasts).toEqual(['Could not encrypt the chat: Not every member has Megolm']);
    });

    it('ends "Turning on…" at once on <State> encrypted 0 after an accepted set_encrypted, saying why', async () => {
        const { store, backend } = await world(true);
        const mx = matrixChats(store);
        const toasts: string[] = [];
        (store.ui as unknown as { toast: (text: string) => void }).toast = (text) => toasts.push(text);
        (store.api as unknown as { matrixSetEncrypted: () => Promise<void> }).matrixSetEncrypted = async () => undefined;
        (store.api as unknown as { matrixState: () => Promise<unknown> }).matrixState = async () => ({ encrypted: false, can_encrypt: false, reason: 'no_devices', members: [] });
        await mx.setEncrypted(ACC, MEGOLM_PEER);
        expect(mx.switching(ACC, MEGOLM_PEER)).toBe(true);
        backend.notify('mock', 'emit', { module: 'matrix', name: 'State', args: { acc: ACC, jid: MEGOLM_PEER, encrypted: false, attention: 0 } });
        await waitUntil(() => !mx.switching(ACC, MEGOLM_PEER) && toasts.length > 0);
        expect(toasts).toEqual(['Could not encrypt the chat: Not every member has Megolm']);
    });

    it('says nothing when <State> comes within the wait', async () => {
        const { store, calls } = await world(true);
        const mx = matrixChats(store);
        const was = SWITCH_WAIT.ms;
        SWITCH_WAIT.ms = 400;
        const toasts: string[] = [];
        (store.ui as unknown as { toast: (text: string) => void }).toast = (text) => toasts.push(text);
        try {
            await waitUntil(() => mx.peek(ACC, MEGOLM_PEER).known);
            await mx.setEncrypted(ACC, MEGOLM_PEER);
            await waitUntil(() => calls('matrix', 'set_encrypted').length === 1 && !mx.switching(ACC, MEGOLM_PEER));
            await new Promise((r) => setTimeout(r, 500));
            expect(toasts).toEqual([]);
        } finally {
            SWITCH_WAIT.ms = was;
        }
    });
});

describe('a Megolm event in an OMEMO chat (FR13 C1)', () => {
    const offer = (backend: Backend, sender = MEGOLM_PEER) =>
        backend.notify('mock', 'emit', { module: 'matrix', name: 'MegolmOffer', args: { acc: ACC, jid: MEGOLM_PEER, sender } });

    it('keeps the chat OMEMO and offers the switch, which is asked and then set_encrypted', async () => {
        const { store, backend, root, view, calls } = await chatPage(MEGOLM_PEER);
        const card = () => root.querySelector('.plain-card.offer');
        await view.updateComplete;
        expect(card()).toBeNull();
        offer(backend);
        await waitUntil(() => (view.requestUpdate(), !!card()));
        expect(card()!.querySelector('.text')!.textContent).toBe('Pavel uses Megolm');
        // Nothing switched by the event itself.
        expect(calls('matrix', 'set_encrypted')).toEqual([]);
        expect(matrixChats(store).isMatrix(ACC, MEGOLM_PEER)).toBe(false);
        const asked: string[] = [];
        (store.ui as unknown as { confirm: (o: { title: string }) => Promise<boolean> }).confirm = async (o) => (asked.push(o.title), true);
        card()!.querySelector<HTMLButtonElement>('.go')!.click();
        await waitUntil(() => calls('matrix', 'set_encrypted').length === 1);
        expect(asked).toEqual(['Switch to Megolm?']);
        expect(calls('matrix', 'set_encrypted')[0]).toEqual({ acc: ACC, jid: MEGOLM_PEER });
        // Megolm on: the offer goes.
        await waitUntil(() => (view.requestUpdate(), matrixChats(store).entry(ACC, MEGOLM_PEER)?.encrypted === true && !card()));
    });

    it('is put away by its close, on this device, and a No switches nothing', async () => {
        const { store, backend, root, view, calls } = await chatPage(MEGOLM_PEER);
        const card = () => root.querySelector('.plain-card.offer');
        offer(backend);
        await waitUntil(() => (view.requestUpdate(), !!card()));
        (store.ui as unknown as { confirm: () => Promise<boolean> }).confirm = async () => false;
        card()!.querySelector<HTMLButtonElement>('.go')!.click();
        await new Promise((r) => setTimeout(r, 30));
        expect(calls('matrix', 'set_encrypted')).toEqual([]);
        card()!.querySelector<HTMLButtonElement>('.close')!.click();
        await waitUntil(() => (view.requestUpdate(), !card()));
        expect(matrixChats(store).offer(ACC, MEGOLM_PEER)).toBeNull();
        expect(JSON.parse(localStorage.getItem('anotherim.megolmOffer.closed')!)).toEqual([`${ACC} ${MEGOLM_PEER}`]);
    });

    it("takes libtacky's kept offer from `matrix state` (megolm_offer), with no sender", async () => {
        const { store, backend } = await world();
        const mx = matrixChats(store);
        backend.notify('mock', 'emit', { module: 'matrix', name: 'State', args: { acc: ACC, jid: MEGOLM_PEER, encrypted: false, attention: 0 } });
        const real = store.api.matrixState.bind(store.api);
        (store.api as unknown as { matrixState: typeof real }).matrixState = async (acc, jid) => ({ ...(await real(acc, jid)), megolm_offer: true }) as never;
        mx.refresh(ACC, MEGOLM_PEER);
        await waitUntil(() => mx.offer(ACC, MEGOLM_PEER) !== null);
        expect(mx.offer(ACC, MEGOLM_PEER)).toEqual({ sender: '' });
    });
});

describe('the padlock offer read again', () => {
    it('reads matrix state again when a chat that is not Megolm is opened anew, not a Megolm one', async () => {
        const { store, calls } = await world(true);
        const mx = matrixChats(store);
        await waitUntil(() => mx.peek(ACC, MEGOLM_PEER).known);
        const n = calls('matrix', 'state').length;
        mx.opened(ACC, MEGOLM_PEER);
        await waitUntil(() => calls('matrix', 'state').length === n + 1);
        // Never read: nothing asked.
        mx.opened(ACC, 'nobody@another.im');
        await mx.setEncrypted(ACC, MEGOLM_PEER);
        await waitUntil(() => mx.isMatrix(ACC, MEGOLM_PEER) && mx.view(ACC, MEGOLM_PEER).encrypted);
        await new Promise((r) => setTimeout(r, 300));
        const m = calls('matrix', 'state').length;
        mx.opened(ACC, MEGOLM_PEER);
        await new Promise((r) => setTimeout(r, 300));
        expect(calls('matrix', 'state').length).toBe(m);
        expect(calls('matrix', 'state').filter((a) => a.jid === 'nobody@another.im')).toEqual([]);
    });
});

describe('a file in a Megolm chat', () => {
    it('goes up the backend way (send_file -path) in a browser too, never as the page upload', async () => {
        const { store, calls } = await world(true);
        const mx = matrixChats(store);
        await waitUntil(() => mx.peek(ACC, MEGOLM_PEER).known);
        await mx.setEncrypted(ACC, MEGOLM_PEER);
        await waitUntil(() => store.state.chats.some((c) => c.jid === MEGOLM_PEER && rowIsMegolm(c)));
        await store.openChat(MEGOLM_PEER);
        store.sendFile([new File([new TextEncoder().encode('megolm file')], 'note.txt', { type: 'text/plain' })]);
        await waitUntil(() => calls('message', 'send_file').length === 1);
        const sent = calls('message', 'send_file')[0]!;
        expect(typeof sent.path).toBe('string');
        expect(sent.url ?? '').toBe('');
        expect(String(sent.path)).not.toBe('');
        expect(calls('message', 'upload_slot')).toEqual([]);
    });
});
