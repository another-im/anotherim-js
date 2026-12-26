// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackendError } from '../src/protocol/backend.js';
import { MATRIX_BOB } from '../src/protocol/mock/matrix.js';
import { MIRA_SECRET } from '../src/protocol/mock/otr.js';
import { MUX_ROOM, MUX_VOICE } from '../src/protocol/mock/mux.js';
import { MATRIX_SERVICE, addMockService } from '../src/protocol/mock/people.js';
import { MOCK_PROTOCOLS } from '../src/protocol/mock/preferences.js';
import { messageBody, sameChat, type ChatEntry, type Message } from '../src/protocol/model.js';
import { buildProtocols, type BuildProtocol } from '../src/state/build-protocols.js';
import { matrixChats } from '../src/state/matrix.js';
import { mtproto } from '../src/state/mtproto.js';
import { mux } from '../src/state/mux.js';
import { muxVoice } from '../src/state/mux-voice.js';
import { omemoChats } from '../src/state/omemo-chat.js';
import { openPgp } from '../src/state/openpgp.js';
import { reactionReason, reason, reasonWords } from '../src/state/reason.js';
import { chatWord, roomWord } from '../src/state/room-word.js';
import { withKind } from '../src/state/secret-chat.js';
import type { Store } from '../src/state/store.js';
import { composerGate } from '../src/views/composer-gates.js';
import { menuItems } from '../src/views/menus.js';
import { secretOptions } from '../src/views/secret-chats.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import '../src/views/chat-list.js';
import '../src/views/preferences.js';
import '../src/views/mux.js';
import type { AimPreferences } from '../src/views/preferences.js';
import '../src/views/contact-info.js';
import '../src/views/encryption-info.js';
import type { AimContactInfo } from '../src/views/contact-info.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import { failReasonText, sendErrorText } from '../src/views/message-row.js';
import { chatRow, seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';
import { ANN, mount, page, settle, until, world } from './sealed-rig.js';

/*
 * What the build of libtacky carries (state/build-protocols.ts, the owner,
 * 2026-12-25): what is not in it is not offered, what is there already stays
 * readable, and nothing is sent into it, least of all in the clear.
 */

const ALL = MOCK_PROTOCOLS as BuildProtocol[];
const GONE = 'Not available in this app';
const OFF = 'Off in Advanced settings';

beforeEach(() => localStorage.clear());
afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

/** What a build offers of each optional protocol, seen where a user would. */
async function offered(store: Store): Promise<string[]> {
    const out: string[] = [];
    const contact = (over: Partial<ChatEntry>) => chatRow({ jid: 'zoe@example.net', source: 'roster', presence: 'available', acc: ANN, ...over });
    const put = (c: ChatEntry) => ((store as unknown as { state: { chats: ChatEntry[] } }).state.chats.push(c), c);
    const otr = put(contact({ jid: 'otr@example.net', otr_capable: true }));
    const tg = put(contact({ jid: 'tg@example.net', mtproto_capable: true }));
    if (secretOptions(store, ANN, otr).options.some((o) => o.kind === 'otr')) out.push('otr');
    if (secretOptions(store, ANN, tg).options.some((o) => o.kind === 'telegram') && mtproto(store).capable(ANN, tg.jid)) out.push('mtproto');
    if (matrixChats(store).enabled) out.push('olm');
    if (openPgp(store).built('openpgp')) out.push('openpgp');
    if (openPgp(store).built('chatmail')) out.push('chatmail');
    if (!muxVoice(store).none) out.push('livekit');
    const bridged = put(contact({ jid: 'mx@example.net', callable: true, matrix: { gateway: true, encrypted: true } as never }));
    if (store.reachOf(bridged, ANN) === 'yes') out.push('matrixrtc');
    if (omemoChats(store).own(ANN, 'mari@example.net').peerSupports !== 'no') out.push('omemo');
    const prefs = await mount<AimPreferences>('aim-preferences', { store });
    await until(() => prefs.shadowRoot!.querySelector('.category'));
    prefs.shadowRoot!.querySelector<HTMLButtonElement>('.category[data-section="expert"]')!.click();
    await settle(50);
    const has = (cls: string) => !!prefs.shadowRoot!.querySelector(`.${cls}`);
    expect(has('mtproto-enabled')).toBe(out.includes('mtproto'));
    expect(has('otr-enabled')).toBe(out.includes('otr'));
    expect(has('matrix-e2e-enabled')).toBe(out.includes('olm'));
    prefs.remove();
    return out.sort();
}

describe('what is offered', () => {
    const builds: Array<[string, BuildProtocol[]]> = [['nothing', []], ['all', ALL], ...ALL.map((p): [string, BuildProtocol[]] => [`${p} alone`, [p]])];
    it.each(builds)('a build with %s', async (_n, carries) => {
        const errors = vi.spyOn(console, 'error');
        const w = await world({ without: ALL.filter((p) => !carries.includes(p)) });
        expect(await offered(w.store)).toEqual([...carries].sort());
        // The page's own words; the rig's refused fetch is no word of ours.
        expect(errors.mock.calls.filter((c) => typeof c[0] === 'string')).toEqual([]);
        expect(w.transport.calls('library', 'version').length).toBeGreaterThan(0);
    });
});

describe('the question', () => {
    const start = async (answer: (t: Awaited<ReturnType<typeof seededStore>>['transport']) => void) => {
        const w = await seededStore({ [ANN]: [] });
        // Asked afresh by a second store over the same backend.
        w.transport.auto.delete('library.version');
        const { Store: S } = await import('../src/state/store.js');
        const store = new S(w.backend);
        const b = buildProtocols(store);
        expect([b.told, b.has('otr'), b.lacks('otr')]).toEqual([false, false, false]);
        answer(w.transport);
        await flush();
        return { b, transport: w.transport };
    };

    it('is asked before any chat is, once', async () => {
        const w = await world({});
        const sent = w.transport.sent.map((f) => `${f[0]}.${f[1]}`);
        expect(sent.indexOf('library.version')).toBeGreaterThan(-1);
        expect(sent.indexOf('library.version')).toBeLessThan(sent.indexOf('chatlist.get'));
        expect(sent.filter((x) => x === 'library.version')).toHaveLength(1);
    });

    it('an older library, without `protocols` or without the method, has them all', async () => {
        const a = await start((t) => t.answer('library', 'version', { version: '1.2.0' }));
        expect(ALL.every((p) => a.b.has(p) && !a.b.lacks(p))).toBe(true);
        const b = await start((t) => t.fail('library', 'version', 'unknown method: library version'));
        expect(ALL.every((p) => b.b.has(p))).toBe(true);
    });

    it('messages closed are no answer: asked again with the next look', async () => {
        const { b, transport } = await start((t) => t.fail('library', 'version', 'the main tier is closed', { code: 'TACKY TIER main library' }));
        expect(b.told).toBe(false);
        const n = transport.calls('library', 'version').length;
        b.has('otr');
        expect(transport.calls('library', 'version').length).toBe(n + 1);
        transport.answer('library', 'version', { protocols: ['otr'] });
        await flush();
        expect([b.has('otr'), b.lacks('olm')]).toEqual([true, true]);
    });
});

describe('a chat sealed with what the build lacks', () => {
    const gate = (store: Store, jid: string) => {
        const chat = store.state.chats.find((c) => sameChat(c, ANN, jid))!;
        return composerGate({ store, acc: ANN, chat, messages: store.state.messages });
    };
    const drawn = async (store: Store, jid: string) => {
        const p = await page(store, jid);
        await until(() => p.root.querySelector('aim-gone-gate'));
        const gate = p.root.querySelector('aim-gone-gate')!.shadowRoot!;
        return { p, gate, words: gate.querySelector('.why')!.textContent!.trim() };
    };

    it('OTR: read, its messages there; no bar, no verify, no way to write, and nothing asked of the module', async () => {
        const { store, transport } = await world({ without: ['otr'] });
        const { p, words } = await drawn(store, MIRA_SECRET);
        expect(words).toBe('This app has no OTR. You can only read this chat.');
        expect(p.root.querySelectorAll('aim-message-row').length).toBeGreaterThan(0);
        expect(p.root.querySelector('aim-secret-bar, .secret-verify, aim-composer')).toBeNull();
        expect(p.root.querySelector('.secret-line')!.textContent).toContain(GONE);
        store.send('in the clear?');
        store.sendFile([new File(['x'], 'x.txt')]);
        store.forward(ANN, 'mari@example.net', '1' as never, MIRA_SECRET);
        await settle();
        expect(transport.sent.filter((f) => f[0] === 'otr' || ['send', 'send_file', 'forward'].includes(f[1]))).toEqual([]);
        const labels = menuItems('chat-header', { acc: ANN, chat: store.state.chats.find((c) => c.jid === MIRA_SECRET)! } as never, store).map((i) => i.label);
        expect(labels).toContain('Clear history…');
        expect(labels.filter((l) => /secret|Verify|Start/i.test(l))).toEqual([]);
    });

    it('MTProto: known by its address, as libtacky gives it no kind then', async () => {
        expect(withKind(chatRow({ jid: '100200300+e2e-7@telegram.example.org' })).kind).toBe('mtproto');
        expect(withKind(chatRow({ jid: 'mari@example.net' })).kind).toBeUndefined();
        const w = await seededStore({ [ANN]: [chatRow({ jid: '100200300+e2e-7@telegram.example.org' })] });
        expect(w.store.state.chats[0]!.kind).toBe('mtproto');
        const { store, transport } = await world({ without: ['mtproto'] });
        const jid = store.state.chats.find((c) => c.kind === 'mtproto')!.jid;
        const { p, words } = await drawn(store, jid);
        expect(words).toBe('This app has no MTProto. You can only read this chat.');
        expect(p.root.querySelector('aim-composer, aim-e2e-gate')).toBeNull();
        expect(transport.sent.filter((f) => f[0] === 'mtproto' && !f[1].startsWith('webapp_'))).toEqual([]);
    });

    it('Matrix: never in the clear, though libtacky no longer calls it a Matrix chat', async () => {
        const { store, transport } = await world({ without: ['olm', 'matrixrtc'] });
        // As its list has it without Olm: no word of Matrix but its messages'.
        const last = { timestamp: 9, from_jid: MATRIX_BOB, encryption: 'matrix', content: { type: 'text', body: 'hi' } };
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: MATRIX_BOB, last_message: last as unknown as Message }) as never });
        await until(() => store.state.chats.some((c) => c.jid === MATRIX_BOB));
        const { p, words } = await drawn(store, MATRIX_BOB);
        expect(words).toBe('This app has no Megolm. You can only read this chat.');
        const lock = p.root.querySelector('.tool.lock')!;
        expect(lock.classList.contains('lock--off')).toBe(false);
        expect(lock.getAttribute('title')).toBe(words);
        store.send('in the clear?');
        await settle();
        // A notification's reply and a retry come by here.
        await expect(store.api.messageSend(ANN, MATRIX_BOB, 'in the clear?')).rejects.toThrow(GONE);
        store.api.messageResend(ANN, MATRIX_BOB, '9' as never);
        expect(transport.sent.filter((f) => f[0] === 'message' && ['send', 'resend'].includes(f[1]))).toEqual([]);
        // Whether it is encrypted, which a build without Olm answers too, and no more.
        expect([...new Set(transport.sent.filter((f) => f[0] === 'matrix').map((f) => f[1]))]).toEqual(['state']);
        expect(p.root.querySelector('aim-gone-gate')!.shadowRoot!.querySelector('.to-settings')).toBeNull();
    });

    it.each(['the answer', '<State>'])('Matrix off, a chat of the gateway with nothing sealed in it: asked as it opens, closed by %s (libtacky 1.5), and nowhere "Not encrypted"', async (by) => {
        addMockService(MATRIX_SERVICE);
        const { store, transport } = await world({});
        await until(() => buildProtocols(store).told);
        store.settings.set('olm_enabled', '0');
        const NEW = `new%matrix.org@${MATRIX_BOB.split('@')[1]}`;
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: NEW }) as never });
        await until(() => store.state.chats.some((c) => c.jid === NEW));
        const state = vi.spyOn(store.api, 'matrixState').mockResolvedValue({ encrypted: by === 'the answer' } as never);
        const p = await page(store, NEW);
        await until(() => state.mock.calls.length);
        expect(state.mock.calls[0]).toEqual([ANN, NEW]);
        if (by === '<State>') {
            await until(() => p.root.querySelector('aim-composer'));
            transport.event('matrix', 'State', { acc: ANN, jid: NEW, encrypted: 1, attention: 0 });
        }
        await until(() => p.root.querySelector('aim-gone-gate'));
        expect(p.root.querySelector('aim-composer')).toBeNull();
        expect(p.root.querySelector('.matrix-off')).toBeNull();
        expect(p.root.querySelector('.tool.lock')!.classList.contains('lock--off')).toBe(false);
        const info = await mount<AimContactInfo>('aim-contact-info', { store, acc: ANN, jid: NEW });
        await until(() => info.shadowRoot!.querySelector('.tile.encryption'));
        expect(info.shadowRoot!.querySelector('.tile.encryption')!.textContent!.trim()).toBe(OFF);
        const keys = await mount<AimEncryptionInfo>('aim-encryption-info', { store, acc: ANN, jid: NEW });
        expect(keys.shadowRoot!.querySelector('.status')!.className).toContain('shut');
        const open = vi.spyOn(store.ui, 'open').mockReturnValue(undefined as never);
        keys.shadowRoot!.querySelector<HTMLButtonElement>('.to-settings')!.click();
        expect(open).toHaveBeenCalledWith('preferences', { section: 'expert' });
        // Asked anew with the next connection; a chat that is no Matrix one is not.
        const asked = state.mock.calls.length;
        transport.event('conn', 'State', { acc: ANN, state: 'disconnected' });
        transport.event('conn', 'State', { acc: ANN, state: 'connected' });
        await until(() => state.mock.calls.length > asked);
        await page(store, 'mari@example.net');
        await settle(50);
        expect(state.mock.calls.every(([, jid]) => jid === NEW)).toBe(true);
        store.settings.set('olm_enabled', '1');
        expect(buildProtocols(store).gone(ANN, NEW)).toBe('');
    });

    it('a row that failed for it (fail_reason `matrix`) says why in plain words', () => {
        const NO_OLM = 'this chat is encrypted with Megolm, nothing is sent in the clear: this build has no olm (libtacky built with WITH_OLM=0)';
        expect(sendErrorText('this chat is encrypted with Megolm, which is off here (olm_enabled): nothing is sent in the clear')).toBe('Turn on Matrix encryption to write here');
        expect(sendErrorText(NO_OLM)).toBe(GONE);
        expect(sendErrorText('this chat is encrypted: a message made for it in the clear is not sent, write it again')).toBe('Not sent: the chat is encrypted now. Send it again');
        expect(sendErrorText('the gateway did not say whether this chat is encrypted (remote-server-timeout)')).toBe('Not sent: the Matrix gateway did not answer');
        expect(failReasonText('matrix')).toBe('Could not encrypt');
        expect(reactionReason(new BackendError('message', 'react', 'x', 'MESSAGE CARRIER_OFF matrix'))).toBe('Turn on Matrix encryption to write here');
    });

    it('Matrix: read-only too where only its switch in Settings is off, and written in again once it is on', async () => {
        const { store, transport } = await world({});
        const last = { timestamp: 9, from_jid: MATRIX_BOB, encryption: 'matrix', content: { type: 'text', body: 'hi' } };
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: MATRIX_BOB, last_message: last as unknown as Message }) as never });
        await until(() => store.state.chats.some((c) => c.jid === MATRIX_BOB));
        const b = buildProtocols(store);
        await until(() => b.told);
        expect(b.gone(ANN, MATRIX_BOB)).toBe('');
        store.settings.set('olm_enabled', '0');
        expect(b.gone(ANN, MATRIX_BOB)).toBe('olm');
        const { words, gate } = await drawn(store, MATRIX_BOB);
        expect(words).toBe('Megolm encryption is off in Advanced settings. You can only read this chat.');
        const open = vi.spyOn(store.ui, 'open').mockReturnValue(undefined as never);
        gate.querySelector<HTMLButtonElement>('.to-settings')!.click();
        expect(open).toHaveBeenCalledWith('preferences', { section: 'expert' });
        await expect(store.api.messageSend(ANN, MATRIX_BOB, 'in the clear?')).rejects.toThrow(OFF);
        expect(transport.sent.filter((f) => f[0] === 'message' && f[1] === 'send')).toEqual([]);
        store.settings.set('olm_enabled', '1');
        expect(b.gone(ANN, MATRIX_BOB)).toBe('');
    });

    it('Matrix, off since the first start: a message sealed there closes the chat, which nothing else calls a Matrix one', async () => {
        const { store, transport } = await world({});
        await until(() => buildProtocols(store).told);
        store.settings.set('olm_enabled', '0');
        const NEW = `new%matrix.org@${MATRIX_BOB.split('@')[1]}`;
        const last = { timestamp: 9, from_jid: NEW, encryption: 'unreadable:https://ns.another.im/matrix-e2e/0', content: { type: 'text', body: '[Matrix] This message is encrypted in a way this client cannot read.' } };
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: NEW, last_message: last as unknown as Message }) as never });
        await until(() => store.state.chats.some((c) => c.jid === NEW));
        await until(() => buildProtocols(store).gone(ANN, NEW) === 'olm');
        await expect(store.api.messageSend(ANN, NEW, 'in the clear?')).rejects.toThrow(OFF);
        expect(messageBody(last as unknown as Message)).toBe('A Megolm message. Megolm encryption is off in Advanced settings.');
    });

    it('Matrix off, nothing sealed heard yet: a line over the composer, with the way to the switch; none elsewhere, none while on', async () => {
        // The server lists its Matrix gateway.
        addMockService(MATRIX_SERVICE);
        const { store, transport } = await world({});
        await until(() => buildProtocols(store).told);
        const NEW = `new%matrix.org@${MATRIX_BOB.split('@')[1]}`;
        transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: NEW }) as never });
        await until(() => store.state.chats.some((c) => c.jid === NEW));
        const p = await page(store, NEW);
        const line = () => p.root.querySelector('.plain-notice.matrix-off');
        await until(() => p.root.querySelector('aim-composer'));
        await settle(100);
        expect(line()).toBeNull();
        store.settings.set('olm_enabled', '0');
        await until(line);
        expect(line()!.querySelector('span')!.textContent).toBe('Matrix encryption is off. Messages here are not encrypted.');
        expect(line()!.nextElementSibling!.localName).toBe('aim-composer');
        expect(p.root.querySelector('.plain-card')).toBeNull();
        const open = vi.spyOn(store.ui, 'open').mockReturnValue(undefined as never);
        line()!.querySelector('button')!.click();
        expect(open).toHaveBeenCalledWith('preferences', { section: 'expert' });
        store.settings.set('olm_enabled', '1');
        await until(() => !line());
        store.settings.set('olm_enabled', '0');
        const other = await page(store, 'mari@example.net');
        await settle(100);
        expect(other.root.querySelector('.matrix-off')).toBeNull();
    });

    it('a send libtacky refuses as Matrix encryption is off: said, and the words are back in the field', async () => {
        const { store } = await world({});
        await store.openChat('mari@example.net', ANN);
        const said = 'Turn on Matrix encryption to write here';
        const words = (key: string) => `this chat is encrypted with Megolm, which is off here (${key}): nothing is sent in the clear`;
        const err = new BackendError('message', 'send', words('olm_enabled'), 'MESSAGE CARRIER_OFF matrix');
        const { drafts } = await import('../src/state/drafts.js');
        drafts(store);
        vi.spyOn(store.api, 'messageSend').mockRejectedValue(err);
        const toast = vi.spyOn(store.ui, 'toast');
        store.send('hello');
        await until(() => toast.mock.calls.length);
        expect(toast).toHaveBeenCalledWith(said, 5000);
        expect(drafts(store).get(ANN, 'mari@example.net').text).toBe('hello');
        // On a failed row, and of a libtacky that sends no code.
        expect(reasonWords(words('matrix_e2e_enabled'))).toBe(said);
        expect(reason(new BackendError('message', 'send', words('matrix_e2e_enabled')))).toBe(said);
        expect(reason(new BackendError('message', 'send', 'x', 'MESSAGE CARRIER_OFF chatmail'))).not.toBe(said);
    });

    it('OTR off: not offered; its chat is read, says where the switch is, can be deleted, and no dead button', async () => {
        const { store, transport } = await world({});
        await until(() => buildProtocols(store).told);
        store.settings.set('otr_enabled', '0');
        const zoe = chatRow({ jid: 'zoe@example.net', source: 'roster', presence: 'available', acc: ANN, otr_capable: true } as never);
        expect(secretOptions(store, ANN, zoe).options).toEqual([]);
        expect(menuItems('chat-header', { acc: ANN, chat: zoe } as never, store).map((i) => i.label)).not.toContain('Start secret chat');
        const { p, words } = await drawn(store, MIRA_SECRET);
        expect(words).toBe('OTR secret chats are off in Advanced settings. You can only read this chat.');
        expect(p.root.querySelector('aim-secret-bar, aim-secret-gate, .secret-verify, aim-composer')).toBeNull();
        expect(p.root.querySelector('.secret-line')!.textContent).toContain(OFF);
        await expect(store.api.messageSend(ANN, MIRA_SECRET, 'in the clear?')).rejects.toThrow(OFF);
        expect(transport.sent.filter((f) => f[0] === 'message' && f[1] === 'send')).toEqual([]);
        const secret = store.state.chats.find((c) => c.jid === MIRA_SECRET)!;
        const labels = () => menuItems('chat-header', { acc: ANN, chat: secret } as never, store).map((i) => i.label);
        expect(labels().filter((l) => /secret|Verify|Start|Accept/i.test(l))).toEqual(['Delete secret chat…']);
        // On again: written in as before.
        store.settings.set('otr_enabled', '1');
        expect(buildProtocols(store).gone(ANN, MIRA_SECRET)).toBe('');
        expect(labels()).not.toEqual(['Delete secret chat…']);
    });

    it('OTR off: a sealed message and a bare invitation say so in one line, words beside one stay', async () => {
        const { store } = await world({});
        const body = (text: string, more = {}) => messageBody({ timestamp: 1, from_jid: 'zoe@example.net', content: { type: 'text', body: text }, ...more } as unknown as Message);
        const sealed = { encryption: 'unreadable:urn:xmpp:otr:0' };
        await until(() => buildProtocols(store).told);
        expect(body('?OTRv3?')).toBe('?OTRv3?');
        store.settings.set('otr_enabled', '0');
        expect(body('[OTR] This message is encrypted in a way this client cannot read.', sealed)).toBe('An OTR message. OTR secret chats are off in Advanced settings.');
        for (const q of ['?OTRv3?', '?OTR?', '?OTR?v23?']) expect(body(q)).toBe('Invites you to an OTR secret chat. They are off in Advanced settings.');
        for (const q of ['?OTRv3? are you there?', '?OTR', 'hello']) expect(body(q)).toBe(q);
        expect(body('?OTRv3?', { is_outgoing: true })).toBe('?OTRv3?');
        store.settings.set('otr_enabled', '1');
        expect(body('?OTRv3?')).toBe('?OTRv3?');
    });

    it('Telegram secret chats off: the chat is read, says where the switch is, and no dead button', async () => {
        const { store } = await world({});
        await until(() => buildProtocols(store).told);
        store.settings.set('mtproto_enabled', '0');
        const chat = store.state.chats.find((c) => c.kind === 'mtproto')!;
        const { p, words } = await drawn(store, chat.jid);
        expect(words).toBe('Telegram secret chats are off in Advanced settings. You can only read this chat.');
        expect(p.root.querySelector('aim-composer, aim-e2e-gate')).toBeNull();
        expect(p.root.querySelector('aim-e2e-bar')!.shadowRoot!.textContent).toContain(OFF);
        const labels = menuItems('chat-header', { acc: ANN, chat } as never, store).map((i) => i.label);
        expect(labels.filter((l) => /secret|Accept|key|timer/i.test(l))).toEqual(['Delete secret chat…']);
    });

    it('the chat list: an invitation whose kind is off has no buttons and says why', async () => {
        const { store, transport } = await world({});
        await until(() => buildProtocols(store).told);
        const rows = [
            chatRow({ jid: 'zoe@example.net/phone', kind: 'secret', peer: 'zoe@example.net', otr_state: 'pending', acc: ANN } as never),
            chatRow({ jid: '100200300+e2e-9@telegram.example.org', kind: 'mtproto', mtproto_state: 'offered', acc: ANN } as never),
        ];
        for (const item of rows) transport.event('chatlist', 'Item', { acc: ANN, item: item as never });
        await until(() => rows.every((r) => store.state.chats.some((c) => c.jid === r.jid)));
        const chats = store.state.chats.filter((c) => rows.some((r) => r.jid === c.jid));
        const list = await mount('aim-chat-list', { store, acc: ANN, chats });
        await until(() => list.shadowRoot!.querySelectorAll('.secret-offer .accept').length === 2);
        store.settings.set('otr_enabled', '0');
        store.settings.set('mtproto_enabled', '0');
        (list as unknown as { requestUpdate(): void }).requestUpdate();
        await until(() => list.shadowRoot!.querySelectorAll('.secret-offer').length === 0);
        expect([...list.shadowRoot!.querySelectorAll('.secret-state')].map((x) => x.textContent!.trim())).toEqual([OFF, OFF]);
    });

    it('nothing at all goes into it, whoever asks: a reaction, a vote, an app by itself, an upload begun before; a retraction does', async () => {
        const { store, transport } = await world({ without: ['otr'] });
        await until(() => buildProtocols(store).told);
        expect(buildProtocols(store).gone(ANN, MIRA_SECRET)).toBe('otr');
        const w = store.api.wire;
        const at = { acc: ANN, jid: MIRA_SECRET };
        const before = transport.sent.length;
        await expect(store.api.messageReact(ANN, MIRA_SECRET, '9' as never, '👍')).rejects.toThrow(GONE);
        await expect(w.polls.vote({ ...at, id: 'p', choices: ['a'] } as never)).rejects.toThrow(GONE);
        await expect(w.webxdc.send_update({ ...at, app_id: 'x', payload: '1' })).rejects.toThrow(GONE);
        await expect(w.webxdc.send_realtime({ ...at, app_id: 'x', data: 'AA==' })).rejects.toThrow(GONE);
        await expect(w.message.edit({ acc: ANN, chat: MIRA_SECRET, id: '9', body: 'x' } as never)).rejects.toThrow(GONE);
        store.api.messageRetryUpload(ANN, MIRA_SECRET, '9' as never);
        store.api.messageSendFile(ANN, MIRA_SECRET, { url: 'https://up/x', name: 'x', mime: '', size: 1 } as never);
        store.api.messageForward(ANN, 'mari@example.net', '9' as never, MIRA_SECRET);
        expect(transport.sent.slice(before)).toEqual([]);
        w.message.retract({ acc: ANN, chat: MIRA_SECRET, id: '9' } as never).catch(() => undefined);
        expect(transport.sent.slice(before).map((f) => f[1])).toEqual(['retract']);
        // Out of it, into another chat, as ever.
        store.api.messageForward(ANN, MIRA_SECRET, '9' as never, 'mari@example.net');
        expect(transport.sent.slice(before).map((f) => f[1])).toEqual(['retract', 'forward']);
    });

    it('a row a stranger names Megolm does not close a chat that is no Matrix one', async () => {
        const { store, transport } = await world({});
        await until(() => buildProtocols(store).told);
        store.settings.set('olm_enabled', '0');
        const last = { timestamp: 9, from_jid: 'mari@example.net', encryption: 'unreadable:https://ns.another.im/megolm/0', content: { type: 'text', body: '' } };
        const say = async (matrix?: object) => {
            transport.event('chatlist', 'Item', { acc: ANN, item: chatRow({ jid: 'mari@example.net', last_message: last as unknown as Message, ...(matrix ? { matrix } : {}) } as never) as never });
            await until(() => store.state.chats.find((c) => c.jid === 'mari@example.net')?.last_message?.encryption === last.encryption && !!store.state.chats.find((c) => c.jid === 'mari@example.net')?.matrix === !!matrix);
        };
        await say();
        expect(buildProtocols(store).gone(ANN, 'mari@example.net')).toBe('');
        await say({ gateway: true, encrypted: false });
        expect(buildProtocols(store).gone(ANN, 'mari@example.net')).toBe('olm');
    });

    it('OMEMO: unencrypted from the user’s word on, and not before', async () => {
        const sealed = { timestamp: 1, from_jid: 'romeo@example.net', encryption: 'omemo', content: { type: 'text', body: 'hi' } } as unknown as Message;
        const rows = { [ANN]: [chatRow({ jid: 'romeo@example.net', acc: ANN, last_message: sealed }), chatRow({ jid: 'plain@example.net', acc: ANN, last_message: { ...sealed, encryption: '' } })] };
        expect(gate((await seededStore(rows)).store, 'romeo@example.net')).toBeNull();
        const { store } = await seededStore(rows, []);
        const b = buildProtocols(store);
        expect([b.gone(ANN, 'romeo@example.net'), b.gone(ANN, 'plain@example.net')]).toEqual(['omemo', '']);
        expect(gate(store, 'romeo@example.net')).not.toBeNull();
        const el = await mount('aim-gone-gate', { store, acc: ANN, jid: 'romeo@example.net' });
        const ask = vi.spyOn(store.ui, 'confirm').mockResolvedValue(false);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.plain')!.click();
        await flush();
        expect(b.gone(ANN, 'romeo@example.net')).toBe('omemo');
        ask.mockResolvedValue(true);
        el.shadowRoot!.querySelector<HTMLButtonElement>('.plain')!.click();
        await flush();
        expect(b.gone(ANN, 'romeo@example.net')).toBe('');
    });

    it('with everything built none of it is closed', async () => {
        const { store } = await world({});
        const b = buildProtocols(store);
        expect(store.state.chats.filter((c) => b.gone(ANN, c.jid))).toEqual([]);
    });
});

describe('a voice channel without LiveKit', () => {
    it('stays listed, greyed, with why; nothing joins it, and none can be made', async () => {
        const { store, transport } = await world({ without: ['livekit', 'matrixrtc'] });
        await until(() => mux(store).channels(ANN, MUX_ROOM));
        const row = await mount('aim-mux-voice-channel', { store, acc: ANN, room: MUX_ROOM, channel: { jid: MUX_VOICE, name: 'Voice', kind: 'voice' } });
        await settle();
        const pick = row.shadowRoot!.querySelector<HTMLButtonElement>('.pick')!;
        expect(pick.disabled).toBe(true);
        expect(pick.textContent).toContain(GONE);
        const toast = vi.spyOn(store.ui, 'toast');
        expect(await muxVoice(store).join(ANN, MUX_VOICE, MUX_ROOM)).toBe(false);
        expect(toast.mock.calls.map((c) => c[0])).toEqual([GONE]);
        expect(transport.calls('groupcall', 'join')).toEqual([]);
    });

    it.each([[[], false], [['livekit'], true]] as Array<[string[], boolean]>)('its row on the room’s page, and the choice of kind for a new channel (without %j)', async (without, dead) => {
        const { store } = await world({ without });
        await until(() => mux(store).channels(ANN, MUX_ROOM));
        const space = await mount('aim-mux-space', { store, acc: ANN, jid: MUX_ROOM });
        await until(() => space.shadowRoot!.querySelector(`li.ghost[data-jid="${MUX_VOICE}"]`));
        const line = space.shadowRoot!.querySelector(`li.ghost[data-jid="${MUX_VOICE}"]`)!;
        expect(line.querySelector('.row')!.getAttribute('aria-disabled')).toBe(String(dead));
        expect(line.textContent!.includes(GONE)).toBe(dead);
        const sheet = await mount('aim-mux-channel-new', { store, acc: ANN, jid: MUX_ROOM });
        expect(!!sheet.shadowRoot!.querySelector('input[name="kind"][value="voice"]')).toBe(!dead);
    });
});

describe('an error {TACKY NOT_BUILT …}', () => {
    const said = 'otr start: this build has no OTR (libtacky built with WITH_OTR=0)';
    const err = new BackendError('otr', 'start', said, 'TACKY NOT_BUILT otr');

    it('is one short sentence, from the code or a failed row’s text', () => {
        expect(reason(err)).toBe(GONE);
        expect(reactionReason(err)).toBe(GONE);
        expect(reasonWords(said)).toBe(GONE);
    });

    it('is no word a file would wait for', async () => {
        const api = { omemoChatState: () => Promise.reject(err), omemoRoomStatus: () => Promise.reject(err) } as never;
        expect(await chatWord(api, ANN, 'mari@example.net')).toBe('clear');
        expect(await roomWord(api, ANN, 'r@m?join')).toBe('clear');
    });
});
