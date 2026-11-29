// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { OutboundFrame } from '../src/protocol/frames.js';
import type { MatrixDevice } from '../src/protocol/generated/api.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MEGOLM_PEER, MEGOLM_PEER_DEVICE, MEGOLM_PEER_GONE, MEGOLM_PEER_MXID, MEGOLM_PEER_OMEMO } from '../src/protocol/mock/matrix.js';
import { MUX_ROOM } from '../src/protocol/mock/mux.js';
import { MEGOLM_NS, boundOmemo, megolmMode, memberJid, rowAtGateway, rowIsMegolm } from '../src/protocol/megolm.js';
import { isGatewayFileUrl, isMatrixUrl, isMegolmUrl, loggable } from '../src/state/attachments.js';
import { Store } from '../src/state/store.js';
import { matrixChats } from '../src/state/matrix.js';
import { megolmChannels } from '../src/state/megolm-channels.js';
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
