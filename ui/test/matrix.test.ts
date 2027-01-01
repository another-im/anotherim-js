// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { html } from 'lit';
import { Backend, BackendError } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Transport } from '../src/protocol/transport.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { MATRIX_BOB, MATRIX_DAVE, MATRIX_FILE_URL, MATRIX_ROOM, MOCK_SAS_EMOJI } from '../src/protocol/mock/matrix.js';
import type { TackyApi } from '../src/protocol/api.js';
import { Attachments, isGatewayFileUrl, isMatrixUrl } from '../src/state/attachments.js';
import { carriesEncryptedFile } from '../src/state/forward.js';
import { secretOptions } from '../src/views/secret-chats.js';
import { menuItems } from '../src/views/menus.js';
import '../src/views/attach-menu.js';
import { Store } from '../src/state/store.js';
import { chatTrustOf, matrixChats, membersFrom, matrixRowTrust, matrixTrustWord, mxidOf, sasCancelText, sasEmojiFrom } from '../src/state/matrix.js';
import { OLM_ENABLED, matrixE2eEnabled } from '../src/state/preferences.js';
import { matrixLine, matrixRoomLine } from '../src/state/gateway-chat.js';
import { matrixShieldFill, matrixShieldTrust } from '../src/views/shield.js';
import { registerSheet } from '../src/views/sheets/registry.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/matrix-sas.js';
import '../src/views/encryption-info.js';
import '../src/views/muc-details.js';
import '../src/views/message-row.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimMatrixSas } from '../src/views/matrix-sas.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimMucDetails } from '../src/views/muc-details.js';
import { matrixKeyHex } from '../src/views/encryption-info.js';
import { refusalOf } from '../src/state/own-changes.js';
import { matrixKeyGroups } from '../src/protocol/megolm.js';
import { expireLayerGuards } from '../src/views/modal-layer.js';

/*
 * Matrix end-to-end encryption in the app, the design's WP5
 * (matrix-e2ee-design.md §5; the user, 2026-10-25: "let's start the Matrix
 * plan", "just go"), over the mock's Matrix world (protocol/mock/matrix.ts,
 * §3.3 until WP3 lands): the header's states for an encrypted and a plain
 * DM and an encrypted room, the SAS sheet driven by a <Sas> sequence, the
 * pill of a message waiting for its key and its turning into the message,
 * the retracted row with its history, and the members' devices with their
 * pickers.
 */

const settle = () => new Promise((r) => setTimeout(r, 30));
const until = async (ok: () => boolean, ms = 3000) => {
    const end = Date.now() + ms;
    while (!ok()) {
        if (Date.now() > end) throw new Error('timed out');
        await settle();
    }
};

class Tapped implements Transport {
    #inner: MockTransport;
    #onFrame: ((f: InboundFrame) => void) | null = null;
    sent: OutboundFrame[] = [];
    constructor(inner: MockTransport) {
        this.#inner = inner;
    }
    start(onFrame: (f: InboundFrame) => void) {
        this.#onFrame = onFrame;
        return this.#inner.start(onFrame);
    }
    send(frame: OutboundFrame) {
        this.sent.push(frame);
        this.#inner.send(frame);
    }
    stop() {
        this.#onFrame = null;
        return this.#inner.stop();
    }
    event(module: string, name: string, args: Record<string, JsonValue>) {
        this.#onFrame?.(['event', module, name, args]);
    }
    /** The args of every frame sent as `module method`. */
    calls(module: string, method: string): Record<string, JsonValue>[] {
        return this.sent.filter((f) => f[0] === module && f[1] === method).map((f) => (f[2] ?? {}) as Record<string, JsonValue>);
    }
}

/**
 * The mock's Matrix world. Matrix end-to-end encryption is experimental and
 * on unless `olm_enabled` is `0` (libtacky 1.3.0, state/preferences.ts):
 * every test here has it on but the "switched off" ones, which write `0`.
 */
async function world(on = true) {
    const transport = new Tapped(new MockTransport({ autoScript: false }));
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    store.settings.set(OLM_ENABLED, on ? '1' : '0');
    backend.notify('mock', 'matrix', {});
    await until(() => store.state.chats.some((c) => c.jid === MATRIX_ROOM));
    return { transport, backend, store };
}

async function page(jid: string, on = true) {
    const w = await world(on);
    const { store } = w;
    await store.openChat(jid);
    const view = document.createElement('aim-chat-view') as AimChatView;
    const draw = () => {
        const s = store.state;
        view.acc = s.activeAccount;
        view.chat = s.chats.find((c) => c.jid === s.openChat) ?? null;
        view.messages = s.messages;
        view.transfers = s.transfers;
        view.uploads = s.uploads;
    };
    view.store = store;
    draw();
    store.subscribe(draw);
    document.body.append(view);
    await view.updateComplete;
    await settle();
    const root = view.shadowRoot!;
    const redraw = async () => {
        await settle();
        await view.updateComplete;
    };
    return { ...w, view, root, redraw };
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('the words', () => {
    it('reads a gateway JID as its Matrix id', () => {
        expect(mxidOf('bob%matrix.org@matrix.another.im')).toBe('@bob:matrix.org');
        expect(mxidOf('first\\20last%example.org@matrix.another.im')).toBe('@first last:example.org');
        expect(mxidOf('!lounge%matrix.org@matrix.another.im/carol:matrix.org')).toBe('@carol:matrix.org');
        expect(mxidOf('!lounge%matrix.org@matrix.another.im')).toBe('');
        expect(mxidOf('pavel@another.im')).toBe('');
    });

    it('words a chat by its members, our own devices left out', () => {
        const dev = (trust: 'verified' | 'unverified' | 'blocked') => ({
            mxid: '',
            device_id: 'D',
            name: '',
            ed25519: '',
            curve25519: '',
            trust,
            signed_by_ssk: false,
            first_seen: 0,
            last_used: 0,
        });
        const me = { mxid: '@ann:another.im', name: '', verified: true, devices: [dev('unverified')] };
        const bob = (...t: Array<'verified' | 'unverified' | 'blocked'>) => ({ mxid: '@bob:x', name: '', verified: false, devices: t.map(dev) });
        expect(chatTrustOf([me, bob('verified', 'verified')], '@ann:another.im', true)).toBe('verified');
        expect(chatTrustOf([me, bob('verified', 'unverified')], '@ann:another.im', true)).toBe('mixed');
        expect(chatTrustOf([me, bob('blocked')], '@ann:another.im', true)).toBe('unverified');
        expect(chatTrustOf([me, bob('verified')], '@ann:another.im', false)).toBe('none');
        expect(matrixLine(null, true)).toBe('Via Matrix, end-to-end encrypted');
        expect(matrixRoomLine(true)).toBe('This room is encrypted on Matrix');
        expect([matrixShieldTrust('verified'), matrixShieldFill('verified')]).toEqual(['verified', 'solid']);
        expect([matrixShieldTrust('unverified'), matrixShieldFill('mixed')]).toEqual(['unchecked', 'outline']);
        expect(matrixShieldTrust('blocked')).toBe('refused');
    });

    it('takes the SAS emoji as objects or as two lists, and words a cancel by its code', () => {
        expect(sasEmojiFrom([{ emoji: '🐶', name: 'Dog' }])).toEqual([{ emoji: '🐶', name: 'Dog' }]);
        expect(sasEmojiFrom(['🐶', '🎂'], ['Dog', 'Cake'])).toEqual([
            { emoji: '🐶', name: 'Dog' },
            { emoji: '🎂', name: 'Cake' },
        ]);
        expect(sasCancelText('m.mismatched_sas')).toBe('The emoji did not match. The verification was cancelled.');
        expect(sasCancelText('m.timeout')).toBe('The verification took too long and was cancelled.');
        expect(sasCancelText('m.weird')).toBe('The verification was cancelled (m.weird).');
    });

    it('shows a key as hex groups and as Matrix shows it', () => {
        expect(matrixKeyHex('AAEC')).toBe('000102');
        expect(matrixKeyGroups('abcdefghij')).toBe('abcd efgh ij');
    });
});

describe('the header', () => {
    it('wears the shield for an encrypted Matrix DM, its trust in the title, and offers to verify with emoji', async () => {
        const { root, store, transport, redraw } = await page(MATRIX_BOB);
        const lock = root.querySelector<HTMLButtonElement>('.tool.lock')!;
        expect(lock.getAttribute('aria-pressed')).toBe('true');
        expect(lock.getAttribute('title')).toContain('Via Matrix, end-to-end encrypted');
        expect(lock.getAttribute('title')).toContain('Megolm · devices not verified');
        const mark = lock.querySelector('.matrix-shield')!;
        expect(mark.getAttribute('data-matrix-trust')).toBe('unverified');
        expect(mark.querySelector('svg')!.dataset.trust).toBe('unchecked');
        expect(mark.querySelector('svg')!.dataset.fill).toBe('outline');
        // No "not encrypted" card, no OMEMO switch.
        expect(root.querySelector('.plain-card')).toBeNull();
        lock.click();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Via Matrix, end-to-end encrypted');
        expect(menu.items.map((i) => i.label)).toEqual(['Verify with emoji', 'Matrix keys']);
        menu.items[0]!.run();
        await until(() => transport.calls('matrix', 'verify_user').length === 1);
        expect(transport.calls('matrix', 'verify_user')[0]).toMatchObject({ mxid: '@bob:matrix.org' });
        await redraw();
    });

    it('offers to encrypt a plain Matrix DM, and turns to the shield once it is', async () => {
        const { root, store, transport, redraw } = await page(MATRIX_DAVE);
        const lock = () => root.querySelector<HTMLButtonElement>('.tool.lock')!;
        expect(lock().getAttribute('aria-pressed')).toBe('false');
        expect(lock().getAttribute('title')).toBe('Not encrypted');
        expect(lock().querySelector('svg')!.dataset.icon).toBe('lockOpen');
        expect(root.querySelector('.plain-card .text')!.textContent).toBe('This Matrix chat is not end-to-end encrypted');
        lock().click();
        const menu = store.ui.state.menu!;
        expect(menu.items.map((i) => i.label)).toEqual(['Encrypt this chat (Matrix)', 'Matrix keys']);
        menu.items[0]!.run();
        await until(() => transport.calls('matrix', 'set_encrypted').length === 1);
        await until(() => lock().getAttribute('aria-pressed') === 'true');
        await redraw();
        expect(lock().querySelector('.matrix-shield')).not.toBeNull();
        expect(root.querySelector('.plain-card')).toBeNull();
    });

    it('says "This room is encrypted on Matrix" for an encrypted room, here and in Room details', async () => {
        const { root, store } = await page(MATRIX_ROOM);
        const lock = root.querySelector<HTMLButtonElement>('.tool.lock')!;
        expect(lock.getAttribute('title')).toContain('This room is encrypted on Matrix');
        // Carol is verified, Bob is not: mixed, once the members are read.
        await until(() => matrixChats(store).view(store.state.activeAccount, MATRIX_ROOM).known);
        expect(matrixChats(store).entry(store.state.activeAccount, MATRIX_ROOM)!.trust).toBe('mixed');
        const details = document.createElement('aim-muc-details') as AimMucDetails;
        details.store = store;
        details.acc = store.state.activeAccount;
        details.jid = MATRIX_ROOM;
        document.body.append(details);
        await details.updateComplete;
        const row = details.shadowRoot!.querySelector('.encryption-info.matrix')!;
        expect(row.querySelector('.encryption-state')!.textContent).toBe('This room is encrypted on Matrix');
    });

    it('finds the verified user behind a room row by the user id at a gateway, by the real address elsewhere, never by the nick', async () => {
        const { store } = await page(MATRIX_ROOM);
        const acc = store.state.activeAccount;
        const chats = matrixChats(store);
        await until(() => chats.view(acc, MATRIX_ROOM).known);
        const at = (nick: string) => ({ from_jid: `${MATRIX_ROOM}/${nick}` });
        expect(chats.userVerified(acc, MATRIX_ROOM, at('carol:matrix.org'))).toBe(true);
        expect(chats.userVerified(acc, MATRIX_ROOM, at('bob:matrix.org'))).toBe(false);
        // Nobody can tell who: a warning, since one member is verified.
        expect(chats.userVerified(acc, MATRIX_ROOM, at('somebody'))).toBe(true);
        // A room of XMPP accounts: bob@y verified, mallory@y goes by his name.
        const room = 'team@muc.y';
        const member = (jid: string, verified: boolean) => ({ mxid: `@${jid.split('@')[0]}:y`, jid, name: '', verified, devices: [] });
        store.api.matrixState = (async () => ({ encrypted: true, members: [member('bob@y', true), member('mallory@y', false)] })) as unknown as typeof store.api.matrixState;
        store.api.wire.muc.people = (async () => [{ nick: 'bob2', occupant_id: 'o-bob', jid: 'bob@y/phone' }, { nick: 'bob', occupant_id: 'o-mal', jid: 'mallory@y' }]) as unknown as typeof store.api.wire.muc.people;
        chats.refresh(acc, `${room}?join`);
        await until(() => chats.peek(acc, `${room}?join`).known);
        const from = (nick: string, occupant_id?: string) => ({ from_jid: `${room}/${nick}`, ...(occupant_id ? { occupant_id } : {}) });
        await until(() => !chats.userVerified(acc, `${room}?join`, from('bob', 'o-mal')));
        expect(chats.userVerified(acc, `${room}?join`, from('bob2', 'o-bob'))).toBe(true);
        expect(chats.userVerified(acc, `${room}?join`, from('bob'))).toBe(true);
    });

    it("draws a Matrix row's shield by its device's trust", async () => {
        const { root, store } = await page(MATRIX_BOB);
        await until(() => matrixChats(store).view(store.state.activeAccount, MATRIX_BOB).known);
        await settle();
        const rows = [...root.querySelectorAll<AimMessageRow>('aim-message-row')];
        const theirs = rows.find((r) => r.message?.content?.body === 'Hi Ann, writing from Element.')!;
        await theirs.updateComplete;
        const mark = theirs.shadowRoot!.querySelector('.omemo.matrix')!;
        expect(mark.getAttribute('data-matrix-trust')).toBe('unverified');
        expect(mark.getAttribute('aria-label')).toBe('Element X (Pixel) · Not verified (Megolm)');
        // A Matrix row in an encrypted Matrix chat is not "exposed".
        expect(theirs.hasAttribute('exposed')).toBe(false);
    });
});

describe('the SAS sheet', () => {
    async function sheet() {
        const w = await world();
        const el = document.createElement('aim-matrix-sas') as AimMatrixSas;
        el.store = w.store;
        document.body.append(el);
        await el.updateComplete;
        // Asked for a control to press: past the moment a request's buttons wait (modal-layer.ts GUARD_MS).
        const q = (sel: string) => (expireLayerGuards(), el.shadowRoot!.querySelector<HTMLElement>(sel));
        const redraw = async () => {
            await settle();
            await el.updateComplete;
        };
        return { ...w, el, q, redraw };
    }

    const sas = (stage: string, extra: Record<string, JsonValue> = {}) => ({
        acc: 'ann@another.im',
        txn: 'T1',
        mxid: '@bob:matrix.org',
        device: 'BOBPHONE01',
        stage,
        emoji: [],
        decimal: [],
        reason: '',
        ...extra,
    });

    it('walks a request asked of us through accept, the emoji, they match and done', async () => {
        const { transport, q, redraw } = await sheet();
        expect(q('aim-sheet')).toBeNull();
        transport.event('matrix', 'Sas', sas('requested'));
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verification request');
        expect(q('.lead')!.textContent).toContain('Bob (Matrix) wants to verify with you');
        q('.accept')!.click();
        await until(() => transport.calls('matrix', 'sas_accept').length === 1);
        expect(transport.calls('matrix', 'sas_accept')[0]).toEqual({ acc: 'ann@another.im', txn: 'T1' });
        transport.event('matrix', 'Sas', sas('started'));
        await redraw();
        expect(q('.waiting')!.textContent).toBe('Starting the verification…');
        transport.event('matrix', 'Sas', sas('keys', { emoji: MOCK_SAS_EMOJI as unknown as JsonValue, decimal: [1903, 4471, 2186] }));
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verify Bob (Matrix)');
        const items = [...q('.emoji')!.querySelectorAll('li')];
        expect(items.map((li) => li.querySelector('.glyph')!.textContent)).toEqual(['🐶', '🎂', '🤖', '🔑', '🌍', '🎸', '🐧']);
        expect(items.map((li) => li.querySelector('.name')!.textContent)).toEqual(['Dog', 'Cake', 'Robot', 'Key', 'Globe', 'Guitar', 'Penguin']);
        expect(q('.decimal')!.textContent).toBe('Or compare these numbers: 1903 4471 2186');
        q('.match')!.click();
        await redraw();
        expect(transport.calls('matrix', 'sas_match')).toHaveLength(1);
        expect(q('.waiting')!.textContent).toBe('Waiting for Bob (Matrix) to confirm…');
        transport.event('matrix', 'Sas', sas('mac'));
        transport.event('matrix', 'Sas', sas('done'));
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verified');
        q('.finish')!.click();
        await redraw();
        expect(q('aim-sheet')).toBeNull();
    });

    it("cancels on They don't match and says why", async () => {
        const { transport, q, redraw } = await sheet();
        transport.event('matrix', 'Sas', sas('keys', { emoji: MOCK_SAS_EMOJI as unknown as JsonValue }));
        await redraw();
        q('.mismatch')!.click();
        await until(() => transport.calls('matrix', 'sas_mismatch').length === 1);
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verification cancelled');
        expect(q('.why')!.textContent).toBe('The emoji did not match. The verification was cancelled.');
    });

    it('Ignore declines a request: the asker is told (sas_cancel), and it is not shown again', async () => {
        const { transport, q, redraw } = await sheet();
        transport.event('matrix', 'Sas', sas('requested'));
        await redraw();
        q('.ignore')!.click();
        await redraw();
        expect(q('aim-sheet')).toBeNull();
        await until(() => transport.calls('matrix', 'sas_cancel').length === 1);
        expect(transport.calls('matrix', 'sas_cancel')[0]).toEqual({ acc: 'ann@another.im', txn: 'T1' });
        transport.event('matrix', 'Sas', sas('requested'));
        await redraw();
        expect(q('aim-sheet')).toBeNull();
        transport.event('matrix', 'Sas', sas('cancelled', { reason: 'm.user' }));
        await redraw();
        expect(q('aim-sheet')).toBeNull();
    });

    it('a request asked of us is answered by its buttons only: no ✕, and Esc or a click outside declines nothing', async () => {
        const { transport, q, redraw } = await sheet();
        transport.event('matrix', 'Sas', sas('requested'));
        await redraw();
        const card = q('aim-sheet')!;
        expect(card.hasAttribute('sticky')).toBe(true);
        expect(card.shadowRoot!.querySelector('.x')).toBeNull();
        card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
        card.click();
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verification request');
        expect(transport.calls('matrix', 'sas_cancel')).toEqual([]);
        // Once accepted it is ours to cancel by the ✕ again.
        q('.accept')!.click();
        await redraw();
        expect(q('aim-sheet')!.hasAttribute('sticky')).toBe(false);
    });

    it('an ended verification never hides a request under way', async () => {
        const { transport, q, redraw } = await sheet();
        transport.event('matrix', 'Sas', sas('requested', { txn: 'T2' }));
        await redraw();
        // An older one's end comes after it (read late, or another device's).
        transport.event('matrix', 'Sas', sas('cancelled', { txn: 'T0', reason: 'm.timeout' }));
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verification request');
        q('.accept')!.click();
        await until(() => transport.calls('matrix', 'sas_accept').length === 1);
        expect(transport.calls('matrix', 'sas_accept')[0]).toEqual({ acc: 'ann@another.im', txn: 'T2' });
        // With none under way the ended one is still there to read.
        transport.event('matrix', 'Sas', sas('cancelled', { txn: 'T2', reason: 'm.accepted' }));
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verification cancelled');
        expect(q('.why')!.textContent).toBe('The request was answered on another of your devices.');
    });

    it('runs our own verification against the mock from request to done, verifying both his devices', async () => {
        const { store, transport, q, redraw } = await sheet();
        const acc = store.state.activeAccount;
        matrixChats(store).view(acc, MATRIX_BOB);
        await until(() => matrixChats(store).view(acc, MATRIX_BOB).known);
        await matrixChats(store).verify(acc, '@bob:matrix.org');
        await redraw();
        expect(q('.waiting')!.textContent).toContain('Waiting for Bob (Matrix) to accept');
        await until(() => matrixChats(store).sas?.stage === 'keys');
        await redraw();
        expect(q('.emoji')!.querySelectorAll('li')).toHaveLength(7);
        q('.match')!.click();
        await until(() => matrixChats(store).sas?.stage === 'done');
        await until(() => matrixChats(store).entry(acc, MATRIX_BOB)!.trust === 'verified');
        expect(transport.calls('matrix', 'sas_match')).toHaveLength(1);
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Verified');
    });
});

describe('a message waiting for its key', () => {
    it('is a pill that asks again, says why when the key was withheld, and becomes the message when the key comes', async () => {
        const { root, transport, backend, redraw } = await page(MATRIX_BOB);
        const pill = () => root.querySelector('aim-matrix-utd-row');
        await until(() => !!pill());
        await (pill() as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        const button = () => pill()!.shadowRoot!.querySelector<HTMLButtonElement>('.pill')!;
        expect(button().querySelector('.what')!.textContent).toBe('Waiting for the key…');
        expect(button().querySelector('.withheld')).toBeNull();
        const ts = Number(pill()!.getAttribute('data-ts'));
        backend.notify('mock', 'matrixWithheld', {});
        await redraw();
        await (pill() as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(button().querySelector('.withheld')!.textContent).toContain('did not share the key');
        button().click();
        await until(() => transport.calls('matrix', 'request_keys').length === 1);
        // The mock's own device answers: the row is decrypted in place.
        await until(() => !pill());
        await redraw();
        const row = root.querySelector<AimMessageRow>(`aim-message-row[data-ts="${ts}"]`)!;
        expect(row.message!.content!.body).toBe('The key came after all: this one was waiting for it.');
        expect(row.message!.encryption).toBe('matrix');
    });
});

describe('a retracted row', () => {
    const retracted: Message = {
        timestamp: 1_950_000_000_000_000,
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: true,
        has_history: true,
        reply_to_ts: 0,
        reactions: {},
        encryption: 'matrix',
    };

    async function row(m: Message) {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        document.body.append(el);
        await el.updateComplete;
        return el;
    }

    it('stays in the chat with "Show history" (the Edit history window), which opens it', async () => {
        registerSheet('message-history', () => html`<p>history</p>`);
        const el = await row(retracted);
        expect(el.shadowRoot!.querySelector('.body.retracted')).not.toBeNull();
        let asked = '';
        el.addEventListener('show-history', ((e: CustomEvent<{ key: string }>) => (asked = e.detail.key)) as unknown as EventListener);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.show-history')!.click();
        expect(asked).toBe(keyOf(retracted));
        // A row with nothing kept offers nothing.
        const bare = await row({ ...retracted, has_history: false });
        expect(bare.shadowRoot!.querySelector('.show-history')).toBeNull();
    });

    it("opens the message's history from the chat", async () => {
        registerSheet('message-history', () => html`<p>history</p>`);
        const { root, store } = await page(MATRIX_BOB);
        const rows = [...root.querySelectorAll<AimMessageRow>('aim-message-row')];
        const gone = rows.find((r) => r.message?.retracted)!;
        await gone.updateComplete;
        gone.shadowRoot!.querySelector<HTMLButtonElement>('.show-history')!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'message-history', props: { chat: MATRIX_BOB, messageKey: keyOf(gone.message!) } });
    });
});

describe('Encryption information for a Matrix chat', () => {
    async function info(jid: string, room = false) {
        const w = await world();
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        el.store = w.store;
        el.acc = w.store.state.activeAccount;
        el.jid = jid;
        el.room = room;
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        await until(() => !!root.querySelector('.matrix-member'));
        await el.updateComplete;
        return { ...w, el, root };
    }

    it("lists each member's devices with a trust menu in Matrix's words, and Verify with emoji", async () => {
        const { root, transport, el, store } = await info(MATRIX_BOB);
        expect(root.querySelector('.status.matrix .title')!.textContent).toBe('Via Matrix, end-to-end encrypted');
        const members = [...root.querySelectorAll<HTMLElement>('.matrix-member')];
        // Bob alone: our own devices are under Your devices.
        expect(members.map((m) => m.dataset.mxid)).toEqual(['@bob:matrix.org']);
        const devices = [...members[0]!.querySelectorAll<HTMLElement>('.mx-device')];
        expect(devices.map((d) => d.dataset.device)).toEqual(['BOBPHONE01', 'BOBDESKTOP']);
        const word = devices[0]!.querySelector<HTMLButtonElement>('button.trust')!;
        expect(word.textContent!.trim()).toBe('Not verified');
        expect(devices[0]!.querySelector('aim-fingerprint')).not.toBeNull();
        word.click();
        const items = store.ui.state.menu!.items;
        expect(items.map((i) => i.label)).toEqual(['Verified', 'Not verified', 'Blocked']);
        expect(items.find((i) => i.checked)!.label).toBe('Not verified');
        items[0]!.run();
        expect(transport.calls('matrix', 'trust')).toEqual([{ acc: store.state.activeAccount, mxid: '@bob:matrix.org', device: 'BOBPHONE01', trust: 'verified' }]);
        await el.updateComplete;
        expect(root.querySelector<HTMLElement>('.mx-device[data-device=BOBPHONE01]')!.dataset.trust).toBe('verified');
        root.querySelector<HTMLButtonElement>('.verify-emoji')!.click();
        await until(() => transport.calls('matrix', 'verify_user').length === 1);
        const own = [...root.querySelectorAll<HTMLElement>('.matrix-own .mx-device')].map((d) => d.dataset.device);
        expect(own).toEqual(['ANNDESKTOP', 'ANNPHONE00']);
        expect(root.querySelector('.matrix-own .mx-device .text strong')!.textContent).toBe('This device');
    });

    it('offers to compare the codes of our own device that was only marked as trusted, and no other (libtacky 1.5)', async () => {
        const { root, transport, el, store, backend } = await info(MATRIX_BOB);
        const own = (id: string) => root.querySelector<HTMLElement>(`.matrix-own .mx-device[data-device=${id}]`)!;
        expect(root.querySelector('.compare')).toBeNull();
        backend.notify('mock', 'deviceTrust', { mxid: '@ann:another.im', device: 'ANNPHONE00', trust: 'verified', compared: 0 });
        await until(() => !!own('ANNPHONE00').querySelector('.compare'));
        expect(root.querySelectorAll('.compare')).toHaveLength(1);
        expect(own('ANNPHONE00').querySelector('.not-compared')!.textContent).toBe('For older messages, compare codes.');
        own('ANNPHONE00').querySelector<HTMLButtonElement>('.compare')!.click();
        await until(() => transport.calls('matrix', 'verify_user').length === 1);
        expect(transport.calls('matrix', 'verify_user')).toEqual([{ acc: store.state.activeAccount, mxid: '@ann:another.im', device: 'ANNPHONE00' }]);
        const sheet = document.createElement('aim-matrix-sas') as AimMatrixSas;
        sheet.store = store;
        document.body.append(sheet);
        await until(() => !!sheet.shadowRoot!.querySelector('.match'));
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('.match')!.click();
        await until(() => !!sheet.shadowRoot!.querySelector('.finish'));
        expect(sheet.shadowRoot!.textContent).toContain('Device verified');
        await until(() => !root.querySelector('.compare'));
        await el.updateComplete;
        // Nothing of it goes as a trust the user tapped, nor a tap as a comparison.
        expect(transport.calls('matrix', 'trust')).toEqual([]);
    });

    it.each([{ trust: 'unverified' }, { trust: 'blocked' }])('offers no comparison of our own device that is $trust', async ({ trust }) => {
        const { root, backend, transport } = await info(MATRIX_BOB);
        const n = transport.calls('matrix', 'state').length;
        backend.notify('mock', 'deviceTrust', { mxid: '@ann:another.im', device: 'ANNPHONE00', trust, compared: 0 });
        await until(() => transport.calls('matrix', 'state').length > n);
        await settle();
        expect(root.querySelector('.compare')).toBeNull();
    });

    it('lists every member of a room, a verified one without the emoji button', async () => {
        const { root } = await info(MATRIX_ROOM, true);
        expect(root.querySelector('.status.matrix .title')!.textContent).toBe('This room is encrypted on Matrix');
        const members = [...root.querySelectorAll<HTMLElement>('.matrix-member')];
        expect(members.map((m) => m.dataset.mxid)).toEqual(['@bob:matrix.org', '@carol:matrix.org']);
        expect(members[1]!.querySelector('.verify-emoji')).toBeNull();
        expect(members[1]!.querySelector('.verified-user')!.textContent).toBe('Verified');
    });

    it('offers Encrypt this chat for a plain one', async () => {
        const { root, transport } = await info(MATRIX_DAVE);
        expect(root.querySelector('.status.matrix .title')!.textContent).toBe('Not encrypted');
        root.querySelector<HTMLButtonElement>('.status.matrix .encrypt')!.click();
        await until(() => transport.calls('matrix', 'set_encrypted').length === 1);
    });
});

describe('the audit of 2026-11-02 (AUDIT-B)', () => {
    it("draws a row's sender as libtacky's state has it: Blocked only for a device the user blocked (B16)", () => {
        // A verified user's device not signed by their master key: libtacky flags it.
        expect(matrixRowTrust({ trust: 'unverified' }, true)).toBe('untrusted');
        expect(matrixTrustWord('untrusted')).toBe('Not verified by its owner');
        expect(matrixShieldTrust('untrusted')).toBe('refused');
        // A flagged row whose device no list here has, gone or its key handed on: said so, not in red, and never "Blocked".
        expect(matrixRowTrust(null, true)).toBe('unknown');
        // Of a user the person verified: a device that user's keys do not vouch for, a warning.
        expect(matrixRowTrust(null, true, true)).toBe('untrusted');
        expect(matrixRowTrust(null, false, true)).toBe('');
        expect(matrixTrustWord('unknown')).toBe('Device not known here');
        expect(matrixShieldTrust('unknown')).toBe('unchecked');
        expect(matrixRowTrust(undefined, false)).toBe('');
        expect(matrixRowTrust({ trust: 'blocked' }, true)).toBe('blocked');
        expect(matrixRowTrust({ trust: 'blocked' }, false)).toBe('blocked');
        expect(matrixRowTrust({ trust: 'verified' }, false)).toBe('verified');
        expect(matrixRowTrust({ trust: 'unverified' }, false)).toBe('unverified');
    });

    it('offers Reset cross-signing under Your devices, and the Matrix encryption keys row instead while this device cannot get them, only after the user confirms (B27)', async () => {
        const w = await world();
        const { store, transport, backend } = w;
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        el.store = store;
        el.acc = store.state.activeAccount;
        el.jid = MATRIX_BOB;
        document.body.append(el);
        await el.updateComplete;
        const root = el.shadowRoot!;
        // Ready: the quiet "Reset cross-signing…" under Your devices, as before.
        await until(() => !!root.querySelector('.matrix-own .reset-xsign'));
        expect(root.querySelector('.matrix-own .reset-xsign')!.textContent!.trim()).toBe('Reset cross-signing…');
        expect(root.querySelector('.xsign-reset')).toBeNull();
        // Unavailable: the attention row instead, never two reset controls.
        backend.notify('mock', 'crossSigning', { state: 'unavailable' });
        await until(() => !!root.querySelector('.xsign-reset .reset-xsign'));
        expect(root.querySelectorAll('.reset-xsign')).toHaveLength(1);
        const answers = [false, true];
        const asked: string[] = [];
        (store.ui as unknown as { confirm: (o: { title: string }) => Promise<boolean> }).confirm = async (o) => {
            asked.push(o.title);
            return answers.shift() ?? false;
        };
        const button = () => root.querySelector<HTMLButtonElement>('.xsign-reset .reset-xsign');
        expect(button()!.textContent!.trim()).toBe('Reset Matrix encryption keys');
        button()!.click();
        await settle();
        expect(transport.calls('matrix', 'reset_cross_signing')).toEqual([]);
        button()!.click();
        await until(() => transport.calls('matrix', 'reset_cross_signing').length > 0);
        expect(asked).toEqual(['Reset Matrix encryption keys?', 'Reset Matrix encryption keys?']);
        expect(transport.calls('matrix', 'reset_cross_signing')).toEqual([{ acc: store.state.activeAccount }]);
        // The mock says ready after the reset: the row goes, the quiet button is back.
        await until(() => !root.querySelector('.xsign-reset') && !!root.querySelector('.matrix-own .reset-xsign'));
        expect(root.querySelectorAll('.reset-xsign')).toHaveLength(1);
    });
});

describe('the key-review card', () => {
    it("says a member's device changed its key, and goes once a trust is picked", async () => {
        const { root, store, backend, redraw } = await page(MATRIX_BOB);
        const card = () => root.querySelector('aim-key-review-bar')!;
        await (card() as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(card().hidden).toBe(true);
        backend.notify('mock', 'matrixKeyChanged', {});
        await redraw();
        await until(() => !card().hidden);
        await (card() as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(card().shadowRoot!.querySelector('.text')!.textContent).toBe("Bob (Matrix)'s device changed its key");
        matrixChats(store).setTrust(store.state.activeAccount, '@bob:matrix.org', 'BOBPHONE01', 'unverified');
        await redraw();
        await until(() => card().hidden);
    });
});

describe('the key-review card, withheld keys and our own devices (FR13 C3)', () => {
    it("says a verified user's unverified device can't read, and goes once it is blocked", async () => {
        const { root, store, backend, redraw } = await page(MATRIX_BOB);
        const card = () => root.querySelector('aim-key-review-bar')!;
        const acc = store.state.activeAccount;
        backend.notify('mock', 'emit', { module: 'matrix', name: 'KeyWithheld', args: { acc, jid: MATRIX_BOB, mxid: '@bob:matrix.org', devices: ['BOBPHONE01'] } });
        await redraw();
        await until(() => !card().hidden);
        await (card() as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(card().shadowRoot!.querySelector('.text')!.textContent).toBe("1 unverified device of Bob (Matrix) can't read new messages");
        backend.notify('mock', 'deviceTrust', { mxid: '@bob:matrix.org', device: 'BOBPHONE01', trust: 'blocked' });
        await redraw();
        await until(() => card().hidden);
    });

    it("is up while libtacky's attention counts devices this run was not told of", async () => {
        const { root, store, backend, redraw } = await page(MATRIX_BOB);
        const card = () => root.querySelector('aim-key-review-bar')!;
        const acc = store.state.activeAccount;
        await until(() => matrixChats(store).view(acc, MATRIX_BOB).known);
        // As libtacky has it after a restart: two devices wait, none told in this run.
        const real = store.api.matrixState.bind(store.api);
        (store.api as unknown as { matrixState: typeof real }).matrixState = async (a, j) => ({ ...(await real(a, j)), attention: 2 }) as never;
        backend.notify('mock', 'emit', { module: 'matrix', name: 'State', args: { acc, jid: MATRIX_BOB, encrypted: true, attention: 2 } });
        await redraw();
        await until(() => !card().hidden);
        await (card() as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(card().shadowRoot!.querySelector('.text')!.textContent).toBe('Review encryption keys');
    });

    it('tells a new device of our own account once, and counts it as ours', async () => {
        const { root, store, backend, redraw } = await page(MATRIX_BOB);
        const card = () => root.querySelector('aim-key-review-bar')!;
        const acc = store.state.activeAccount;
        await until(() => !!matrixChats(store).ownKeys(acc));
        const toasts: string[] = [];
        const toast = store.ui.toast.bind(store.ui);
        store.ui.toast = (text: string, ms?: number) => (toasts.push(text), toast(text, ms));
        const own = { acc, mxid: '@ann:another.im', device: 'ANNNEWPHONE' };
        backend.notify('mock', 'emit', { module: 'matrix', name: 'NewDevice', args: own });
        backend.notify('mock', 'emit', { module: 'matrix', name: 'NewDevice', args: own });
        await redraw();
        await until(() => toasts.length > 0 && !card().hidden);
        await (card() as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        expect(toasts.filter((x) => x === 'New Megolm device on your account: ANNNEWPHONE')).toHaveLength(1);
        expect(card().shadowRoot!.querySelector('.text')!.textContent).toBe('1 device of yours to review');
        // A contact's new device is no toast.
        backend.notify('mock', 'emit', { module: 'matrix', name: 'NewDevice', args: { acc, mxid: '@bob:matrix.org', device: 'BOBTAB' } });
        await redraw();
        expect(toasts.filter((x) => x.startsWith('New Megolm device'))).toHaveLength(1);
    });
});

describe('a Matrix chat in 0.8: files, calls, the paperclip, secret chats', () => {
    it("fetches a Matrix file through the backend on a tap, never by itself, and asks before forwarding it in the clear", async () => {
        expect(isMatrixUrl(MATRIX_FILE_URL) && isGatewayFileUrl(MATRIX_FILE_URL)).toBe(true);
        expect(isMatrixUrl('https://x/y.png') || isGatewayFileUrl('aesgcm://x/y#00')).toBe(false);
        const onDisk = new Set<string>();
        const calls: string[] = [];
        const api = {
            fileDownload: async (_acc: string, url: string) => {
                calls.push(`download ${url}`);
                onDisk.add(url);
                return '';
            },
            fileRead: async (_acc: string, url: string) => {
                calls.push(`read ${url}`);
                if (!onDisk.has(url)) throw new Error('file is not on disk');
                return new Uint8Array([7, 8, 9]);
            },
            fileThumbnail: async () => null,
            settingGet: async () => '',
        } as unknown as TackyApi;
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:mx', revokeObjectURL: () => undefined }));
        const att = new Attachments(api, () => undefined);
        att.useAccount(() => 'ann@another.im');
        att.useContactTest(() => true);
        // A row draws it: nothing is asked of the gateway, only whether the device holds it.
        att.want(MATRIX_FILE_URL, { auto: true, mime: 'application/pdf', from: MATRIX_BOB });
        await until(() => calls.length === 1);
        await settle();
        expect(att.get(MATRIX_FILE_URL)?.state).toBe('idle');
        expect(calls).toEqual([`read ${MATRIX_FILE_URL}`]);
        // A tap: the backend downloads it through the gateway (hash checked, decrypted there), then file read.
        att.want(MATRIX_FILE_URL, { mime: 'application/pdf' });
        await until(() => att.get(MATRIX_FILE_URL)?.state === 'done');
        expect(calls.slice(1)).toEqual([`download ${MATRIX_FILE_URL}`, `read ${MATRIX_FILE_URL}`]);
        vi.unstubAllGlobals();
        const row = { content: { type: 'media', attachments: [{ url: MATRIX_FILE_URL }] } } as unknown as Message;
        expect(carriesEncryptedFile(row)).toBe(true);
    });

    it('offers the call button where the gateway carries calls, and no secret chat in a Matrix chat', async () => {
        const { root, store } = await page(MATRIX_BOB);
        expect(root.querySelector('.tool.call')).not.toBeNull();
        const acc = store.state.activeAccount;
        for (const jid of [MATRIX_BOB, MATRIX_DAVE]) {
            // The one entry stays (0.8's rule for every person) but no kind is open to a gateway's user.
            expect(secretOptions(store, acc, store.state.chats.find((c) => c.jid === jid)!).preferred).toBeNull();
        }
    });

    it("leaves Location out of an encrypted Matrix chat's paperclip menu, which libtacky would refuse", async () => {
        const { store } = await world();
        Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: () => undefined }, configurable: true });
        try {
            const acc = store.state.activeAccount;
            const labels = (jid: string) =>
                menuItems('attach', { acc, chat: store.state.chats.find((c) => c.jid === jid)!, pickFiles: () => undefined }, store).map((i) => i.label);
            expect(labels(MATRIX_BOB)).toEqual(['File', 'Contact']);
            expect(labels(MATRIX_DAVE)).toEqual(['File', 'Location', 'Contact']);
        } finally {
            delete (navigator as unknown as Record<string, unknown>).geolocation;
        }
    });
});

describe('switched off (olm_enabled 0)', () => {
    it('is on while unset (libtacky 1.3.0), off at 0', async () => {
        const { store } = await world(false);
        store.settings.set(OLM_ENABLED, '');
        expect(matrixE2eEnabled(store.settings)).toBe(true);
        store.settings.set(OLM_ENABLED, '0');
        expect(matrixE2eEnabled(store.settings)).toBe(false);
        expect(matrixChats(store).enabled).toBe(false);
        expect(matrixChats(store).isMatrix(store.state.activeAccount, MATRIX_BOB)).toBe(false);
        expect(matrixChats(store).entry(store.state.activeAccount, MATRIX_ROOM)).toBeNull();
    });

    it('hears the switch by its new name also where the one before was written (libtacky 1.5-rc3)', async () => {
        const { backend, store } = await world();
        expect(matrixChats(store).enabled).toBe(true);
        await backend.request('setting', 'set', { key: 'matrix_e2e_enabled', value: '0' });
        await until(() => !matrixChats(store).enabled);
        expect(await backend.request('setting', 'get', { key: 'olm_enabled' })).toBe('0');
    });

    it("draws a Matrix contact's chat as an ordinary gateway chat, and the pieces appear once switched on", async () => {
        const { root, store, transport, redraw } = await page(MATRIX_BOB, false);
        const lock = () => root.querySelector<HTMLButtonElement>('.tool.lock');
        expect(lock()?.querySelector('.matrix-shield') ?? null).toBeNull();
        expect(lock()?.getAttribute('title') ?? '').not.toContain('Matrix');
        // The one whose key never came asks for nothing.
        const utd = () => root.querySelector('aim-matrix-utd-row')!.shadowRoot!;
        expect(utd().querySelector('button')).toBeNull();
        expect(utd().textContent!.trim()).toBe("Encrypted message you can't read on this device");
        const rows = [...root.querySelectorAll<AimMessageRow>('aim-message-row')];
        for (const r of rows) await r.updateComplete;
        expect(rows.some((r) => !!r.shadowRoot!.querySelector('.omemo.matrix'))).toBe(false);
        expect(rows.some((r) => r.exposed)).toBe(false);
        // Known as encrypted all the same (libtacky 1.5): nothing can be written.
        expect(root.querySelector('aim-composer')).toBeNull();
        await expect(store.api.wire.message.send({ acc: store.state.activeAccount, chat: MATRIX_BOB, body: 'x' })).rejects.toThrow('Off in Advanced settings');
        // Only the open chat is asked about.
        expect(transport.calls('matrix', 'state').every((a) => a.jid === MATRIX_BOB)).toBe(true);
        store.settings.set(OLM_ENABLED, '1');
        await redraw();
        await until(() => !!lock()?.querySelector('.matrix-shield'));
        expect(lock()!.getAttribute('title')).toContain('Via Matrix, end-to-end encrypted');
        await until(() => !!utd().querySelector('button'));
    });

    it('opens no Matrix keys window, takes in no verification request, and keeps Location', async () => {
        const { store, transport } = await world(false);
        const acc = store.state.activeAccount;
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        el.store = store;
        el.acc = acc;
        el.jid = MATRIX_BOB;
        document.body.append(el);
        await el.updateComplete;
        await settle();
        expect(el.shadowRoot!.querySelector('.matrix-member, .matrix-own, .status.matrix')).toBeNull();
        expect(el.shadowRoot!.textContent ?? '').not.toContain('Matrix keys');
        const sas = document.createElement('aim-matrix-sas') as AimMatrixSas;
        sas.store = store;
        document.body.append(sas);
        transport.event('matrix', 'Sas', { acc, txn: 'T9', mxid: '@bob:matrix.org', device: 'BOBPHONE01', stage: 'requested', emoji: [], decimal: [], reason: '' });
        await settle();
        await sas.updateComplete;
        expect(sas.shadowRoot!.querySelector('aim-sheet')).toBeNull();
        expect(matrixChats(store).sas).toBeNull();
        Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: () => undefined }, configurable: true });
        try {
            const labels = menuItems('attach', { acc, chat: store.state.chats.find((c) => c.jid === MATRIX_BOB)!, pickFiles: () => undefined }, store).map((i) => i.label);
            expect(labels).toEqual(['File', 'Location', 'Contact']);
        } finally {
            delete (navigator as unknown as Record<string, unknown>).geolocation;
        }
    });

    it("draws no Matrix shield on a row, nor a blocked device's red, while off", async () => {
        const row = document.createElement('aim-message-row') as AimMessageRow;
        row.message = { timestamp: 1, encryption: 'matrix', is_outgoing: false, content: { type: 'text', body: 'hi' } } as unknown as Message;
        row.senderTrust = 'blocked';
        document.body.append(row);
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.omemo.matrix')).toBeNull();
        row.matrixUi = true;
        await row.updateComplete;
        expect(row.shadowRoot!.querySelector('.omemo.matrix')).not.toBeNull();
    });
});

/*
 * A member whose whole identity changed since the user verified it
 * (`MatrixMember.identity` `changed`, after libtacky 1.5-rc9, its #207):
 * nothing goes to them until the user decides.
 */
describe('a changed identity', () => {
    const BOB = '@bob:matrix.org';
    const CAROL = '@carol:matrix.org';
    const bar = (root: ShadowRoot) => root.querySelector('aim-key-review-bar')!.shadowRoot!;
    const text = (root: ShadowRoot) => bar(root).querySelector('.text')?.textContent ?? '';
    const ways = (root: ShadowRoot) => [...bar(root).querySelectorAll('button')].map((b) => b.textContent!.trim());
    const dialog = (store: Store) => store.ui.state.dialog as unknown as { title: string; text: string; note: string; confirm: string; resolve: (ok: boolean) => void } | null;
    const masterKey = async (store: Store, mxid = BOB) =>
        ((await store.api.matrixMembers(store.state.activeAccount, MATRIX_ROOM)) as unknown as Array<{ mxid: string; master_key: string }>).find((m) => m.mxid === mxid)!.master_key;

    async function changedPage(jid: string, mxid = BOB) {
        const p = await page(jid);
        p.backend.notify('mock', 'matrixIdentity', { mxid });
        await until(() => text(p.root).includes('identity changed'));
        return p;
    }

    async function failedRow(p: Awaited<ReturnType<typeof page>>, body: string) {
        p.store.api.messageSend(p.store.state.activeAccount, p.store.state.openChat!, body);
        await until(() => p.store.state.messages.some((m) => m.content?.body === body && m.server_status === 'failed'));
        await p.redraw();
        const key = keyOf(p.store.state.messages.find((m) => m.content?.body === body)!);
        const row = () => p.root.querySelector<AimMessageRow>(`aim-message-row[data-key="${key}"]`)!;
        const buttons = () => [...row().shadowRoot!.querySelectorAll('.failed-line button')].map((b) => b.textContent!.trim());
        return { key, row, buttons };
    }

    it('shows nothing where libtacky says nothing of it (1.5-rc9), nor for an identity that did not change', async () => {
        expect(membersFrom([{ mxid: BOB, verified: false, devices: [] }])[0]).not.toHaveProperty('identity');
        const p = await page(MATRIX_BOB);
        const acc = p.store.state.activeAccount;
        // What 1.5-rc9 says of a user whose master key is another: no device, no `identity`.
        p.backend.notify('mock', 'emit', { module: 'matrix', name: 'KeyChanged', args: { acc, mxid: BOB, device: '' } });
        await p.redraw();
        await until(() => matrixChats(p.store).view(acc, MATRIX_BOB).known);
        expect(matrixChats(p.store).changedMembers(acc, MATRIX_BOB)).toEqual([]);
        expect(p.root.querySelector<HTMLElement>('aim-key-review-bar')!.hidden).toBe(true);
        // Carol's changed: nothing of hers in Bob's chat.
        p.backend.notify('mock', 'matrixIdentity', { mxid: CAROL });
        await p.redraw();
        expect(p.root.querySelector<HTMLElement>('aim-key-review-bar')!.hidden).toBe(true);
    });

    it('says so over the chat, with Verify and the trust, which is asked again with the key and sends that key', async () => {
        const p = await changedPage(MATRIX_BOB);
        expect(text(p.root)).toBe("Bob (Matrix)'s Matrix identity changed");
        expect(ways(p.root)).toEqual(['Verify', 'Trust the new identity']);
        const key = await masterKey(p.store);
        bar(p.root).querySelector<HTMLButtonElement>('.trust')!.click();
        await until(() => !!dialog(p.store));
        const d = dialog(p.store)!;
        expect([d.title, d.text, d.note, d.confirm]).toEqual(["Trust Bob (Matrix)'s new identity?", "It isn't verified: it may be somebody else.", matrixKeyGroups(key), 'Trust the new identity']);
        d.resolve(false);
        await p.redraw();
        expect(p.transport.calls('matrix', 'accept_identity')).toEqual([]);
        bar(p.root).querySelector<HTMLButtonElement>('.trust')!.click();
        await until(() => !!dialog(p.store));
        dialog(p.store)!.resolve(true);
        await until(() => p.root.querySelector<HTMLElement>('aim-key-review-bar')!.hidden);
        expect(p.transport.calls('matrix', 'accept_identity')).toEqual([{ acc: p.store.state.activeAccount, mxid: BOB, master_key: key }]);
        expect(dialog(p.store)).toBeNull();
    });

    it('asks anew with the newer key where it changed while the user was asked', async () => {
        const p = await changedPage(MATRIX_BOB);
        const shown = await masterKey(p.store);
        bar(p.root).querySelector<HTMLButtonElement>('.trust')!.click();
        await until(() => !!dialog(p.store));
        const first = dialog(p.store)!;
        p.backend.notify('mock', 'matrixIdentity', { mxid: BOB, quiet: true });
        first.resolve(true);
        await until(() => !!dialog(p.store) && dialog(p.store) !== first);
        const newer = await masterKey(p.store);
        expect(newer).not.toBe(shown);
        expect([dialog(p.store)!.text, dialog(p.store)!.note]).toEqual(['It changed again. This is the newest one.', matrixKeyGroups(newer)]);
        dialog(p.store)!.resolve(true);
        await until(() => p.root.querySelector<HTMLElement>('aim-key-review-bar')!.hidden);
        expect(p.transport.calls('matrix', 'accept_identity').map((a) => a.master_key)).toEqual([shown, newer]);
    });

    it('says why the trust was not taken, and is silent where nothing is left to decide', async () => {
        const p = await changedPage(MATRIX_BOB);
        const toasts: string[] = [];
        p.store.ui.toast = ((words: string) => void toasts.push(words)) as never;
        const answerWith = (err: Error) => ((p.store.api as unknown as { matrixAcceptIdentity: () => Promise<void> }).matrixAcceptIdentity = () => Promise.reject(err));
        const trust = async () => {
            const asked = matrixChats(p.store).trustIdentity(p.store.state.activeAccount, MATRIX_BOB, BOB);
            await until(() => !!dialog(p.store));
            dialog(p.store)!.resolve(true);
            await asked;
        };
        answerWith(new BackendError('matrix', 'accept_identity', 'not changed', 'MATRIX NOT_CHANGED'));
        await trust();
        expect(toasts).toEqual([]);
        // A mismatch with no other key to show: no second question, no silence.
        answerWith(new BackendError('matrix', 'accept_identity', 'another key', 'MATRIX KEY_MISMATCH'));
        await trust();
        expect(toasts).toHaveLength(1);
        expect(toasts[0]).toMatch(/^Could not trust the new identity: /);
        expect(dialog(p.store)).toBeNull();
    });

    it('asks without a key where they have no master key now, and sends just that', async () => {
        const p = await changedPage(MATRIX_BOB);
        const acc = p.store.state.activeAccount;
        const sent: string[] = [];
        const api = p.store.api as unknown as { matrixState: (a: string, j: string) => Promise<unknown>; matrixAcceptIdentity: (a: string, m: string, k: string) => Promise<void> };
        const state = api.matrixState.bind(api);
        api.matrixState = async (a, j) => {
            const r = (await state(a, j)) as { members: Array<Record<string, unknown>> };
            return { ...r, members: r.members.map((m) => ({ ...m, master_key: '' })) };
        };
        api.matrixAcceptIdentity = async (_a, _m, k) => void sent.push(k);
        matrixChats(p.store).refresh(acc, MATRIX_BOB);
        await until(() => matrixChats(p.store).changedMembers(acc, MATRIX_BOB)[0]?.master_key === '');
        void matrixChats(p.store).trustIdentity(acc, MATRIX_BOB, BOB);
        await until(() => !!dialog(p.store));
        expect(dialog(p.store)!.note).toBeUndefined();
        dialog(p.store)!.resolve(true);
        await until(() => sent.length === 1);
        expect(sent).toEqual(['']);
    });

    it('a message that failed for it says why in our words, leads to the keys, and goes by Retry once decided, never by itself', async () => {
        const p = await changedPage(MATRIX_BOB);
        const { row, buttons, key } = await failedRow(p, 'are you there?');
        expect(row().shadowRoot!.querySelector('.failed-line .why')!.textContent).toBe('Not sent: their identity changed');
        expect(row().shadowRoot!.querySelector('.failed')!.getAttribute('title')).toBe('Not sent: their identity changed');
        expect(buttons()).toEqual(['Review', 'Retry']);
        row().shadowRoot!.querySelector<HTMLButtonElement>('.retry-send.keys')!.click();
        await p.redraw();
        expect(JSON.stringify(p.store.ui.state)).toContain('encryption-info');
        const asked = matrixChats(p.store).trustIdentity(p.store.state.activeAccount, MATRIX_BOB, BOB);
        await until(() => !!dialog(p.store));
        dialog(p.store)!.resolve(true);
        await asked;
        await until(() => buttons().join() === 'Retry');
        expect(p.transport.calls('message', 'resend')).toEqual([]);
        expect(p.store.state.messages.find((m) => keyOf(m) === key)!.server_status).toBe('failed');
        row().shadowRoot!.querySelector<HTMLButtonElement>('.retry-send')!.click();
        await until(() => p.store.state.messages.find((m) => keyOf(m) === key)!.server_status === '');
        expect(p.transport.calls('message', 'resend')).toHaveLength(1);
    });

    describe('a contact none of whose devices is trusted, one having been verified', () => {
        const NONE_TRUSTED = 'Not sent: you trust none of their devices';
        const why = (row: AimMessageRow) => row.shadowRoot!.querySelector('.failed-line .why')!.textContent;

        async function reinstalled() {
            const p = await page(MATRIX_BOB);
            p.backend.notify('mock', 'matrixReinstall', {});
            const acc = p.store.state.activeAccount;
            await until(() => matrixChats(p.store).attentionCount(acc, MATRIX_BOB) === 1);
            return { ...p, acc };
        }

        it('the failed message says so, leads to the keys, and goes by Retry once one is verified', async () => {
            const p = await reinstalled();
            const { row, buttons, key } = await failedRow(p, 'hello?');
            await until(() => why(row()) === NONE_TRUSTED);
            expect(row().shadowRoot!.querySelector('.failed')!.getAttribute('title')).toBe(NONE_TRUSTED);
            expect(buttons()).toEqual(['Review', 'Retry']);
            row().shadowRoot!.querySelector<HTMLButtonElement>('.retry-send.keys')!.click();
            await p.redraw();
            expect(JSON.stringify(p.store.ui.state)).toContain('encryption-info');
            const device = matrixChats(p.store).view(p.acc, MATRIX_BOB).members.find((m) => m.mxid === BOB)!.devices[0]!.device_id;
            p.backend.notify('matrix', 'trust', { acc: p.acc, mxid: BOB, device, trust: 'verified' });
            await until(() => buttons().join() === 'Retry');
            expect(p.transport.calls('message', 'resend')).toEqual([]);
            row().shadowRoot!.querySelector<HTMLButtonElement>('.retry-send')!.click();
            await until(() => p.store.state.messages.find((m) => keyOf(m) === key)!.server_status === '');
        });

        it('any other failure of the kind keeps its words, with Retry alone', async () => {
            const p = await reinstalled();
            const { row, buttons, key } = await failedRow(p, 'hello?');
            await until(() => buttons().length === 2);
            const m = p.store.state.messages.find((x) => keyOf(x) === key)!;
            for (const [error, words] of [
                ['the gateway did not take it', 'the gateway did not take it'],
                ['the gateway did not say whether this chat is encrypted (timeout)', 'Not sent: the Matrix gateway did not answer'],
            ] as const) {
                p.backend.notify('mock', 'emit', { module: 'message', name: 'Status', args: { acc: p.acc, jid: MATRIX_BOB, id: key, timestamp: m.timestamp, server_status: 'failed', fail_reason: 'matrix', error } });
                await until(() => why(row()) === words);
                expect(buttons()).toEqual(['Retry']);
            }
        });
    });

    it('goes once the emoji matched', async () => {
        const p = await changedPage(MATRIX_BOB);
        bar(p.root).querySelector<HTMLButtonElement>('.verify')!.click();
        await until(() => matrixChats(p.store).sas?.stage === 'keys');
        expect(p.transport.calls('matrix', 'verify_user')).toEqual([{ acc: p.store.state.activeAccount, mxid: BOB }]);
        await matrixChats(p.store).answer(matrixChats(p.store).sas!.txn, 'match');
        await until(() => p.root.querySelector<HTMLElement>('aim-key-review-bar')!.hidden);
        expect(p.transport.calls('matrix', 'accept_identity')).toEqual([]);
    });

    it('a room names the member in one line, before the others, and not again for their device', async () => {
        const p = await changedPage(MATRIX_ROOM, CAROL);
        expect(text(p.root)).toBe("Carol (Matrix)'s Matrix identity changed".replace('Carol (Matrix)', matrixChats(p.store).memberName(p.store.state.activeAccount, CAROL)));
        expect(ways(p.root)).toHaveLength(1);
        // The others read on; Carol's device is told as withheld, which the line has said already.
        p.store.api.messageSend(p.store.state.activeAccount, p.store.state.openChat!, 'hello all');
        await until(() => p.store.state.messages.some((m) => m.content?.body === 'hello all' && m.server_status === ''));
        await p.redraw();
        expect(text(p.root)).not.toContain('unverified device');
        // Bob's too: both named, and nobody is left to read it.
        p.backend.notify('mock', 'matrixIdentity', { mxid: BOB });
        await until(() => text(p.root).startsWith('Identity changed: '));
        expect(text(p.root)).toContain('Bob (Matrix), ');
        const { buttons } = await failedRow(p, 'anyone?');
        expect(buttons()).toEqual(['Review', 'Retry']);
    });

    it("the contact's keys window says it, with the same two ways", async () => {
        const w = await world();
        const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        Object.assign(el, { store: w.store, acc: w.store.state.activeAccount, jid: MATRIX_BOB });
        document.body.append(el);
        const root = el.shadowRoot!;
        await until(() => !!root.querySelector('.matrix-member'));
        expect(root.querySelector('.identity-changed')).toBeNull();
        w.backend.notify('mock', 'matrixIdentity', {});
        await until(() => !!root.querySelector('.identity-changed'));
        expect(root.querySelector('.identity-changed .member-attention')!.textContent).toBe('Their identity changed');
        expect(root.querySelector('.matrix-member .verify-emoji')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('.trust-identity')!.click();
        await until(() => !!dialog(w.store));
        dialog(w.store)!.resolve(true);
        await until(() => !root.querySelector('.identity-changed'));
        expect(w.transport.calls('matrix', 'accept_identity')).toHaveLength(1);
    });

    it('counts nothing verified before the change, and words a refused correction', () => {
        const dev = { trust: 'verified', gone: false } as never;
        const m = (identity?: 'changed' | 'unverified') => [{ mxid: BOB, jid: '', name: '', verified: false, devices: [dev], ...(identity ? { identity } : {}) }];
        expect(chatTrustOf(m(), '', true)).toBe('verified');
        expect(chatTrustOf(m('changed'), '', true)).toBe('unverified');
        expect(refusalOf({ change: 'edit', condition: 'identity_changed', error: 'the identity of @bob:matrix.org changed' }).words).toBe('Edit not sent: Their identity changed');
    });
});
