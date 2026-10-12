// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { CHATS } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { wantsReview, type OmemoDevice } from '../src/state/omemo.js';
import type { AimKeyReviewBar } from '../src/views/key-review-bar.js';
import type { AimChatView } from '../src/views/chat-view.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import type { AimTrustList, AimTrustPicker } from '../src/views/trust-list.js';
import '../src/views/key-review-bar.js';
import '../src/views/chat-view.js';
import '../src/views/encryption-info.js';
import { fakeBackend, flush } from './fake-transport.js';

const ACC = 'ann@another.im';
const PEER = 'reed@example.net';
const ROOM = 'crew@rooms.example.org';
const FP = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';
const FP2 = '05ffeeddccbbaa99887766554433221100ffeeddccbbaa998877665544332211';

type Row = Record<string, JsonValue>;
const dev = (device: number, trust: string, over: Row = {}): Row => ({ device, active: true, trust, fingerprint: FP, label: '', last_active: 0, ...over });

const DECIDED = [dev(11, 'trusted', { verified: true }), dev(12, 'trusted')];
const OURS = [dev(4242, 'trusted'), dev(77, 'trusted')];

function chatState(enabled: boolean): JsonValue {
    return { jid: PEER, enabled, explicit: false, peer_supports: 'yes', reason: enabled ? 'default' : 'off_by_user' };
}

function roomStatus(enabled: boolean): JsonValue {
    return {
        jid: ROOM,
        eligible: true,
        enabled,
        reasons: [],
        members: [],
        attention: 0,
        offered: true,
        member_list: 'complete',
        profile: '',
        unreachable: [],
    };
}

/** The bar on a chat, with every read answered: `lists` by subject JID. */
async function mounted(opts: { room?: boolean; enabled?: boolean; lists: Record<string, Row[]> }) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const el = document.createElement('aim-key-review-bar') as AimKeyReviewBar;
    el.store = store;
    el.acc = ACC;
    el.jid = opts.room ? ROOM : PEER;
    el.room = !!opts.room;
    document.body.appendChild(el);
    await el.updateComplete;
    const answered = new Set<number>();
    const answerLists = async () => {
        for (const [args, token] of transport.calls('omemo', 'trust_list')) {
            if (token === undefined || answered.has(token)) continue;
            answered.add(token);
            transport.deliver(['result', token, (opts.lists[String(args.jid)] ?? []) as unknown as JsonValue]);
        }
        await flush();
        await el.updateComplete;
    };
    if (opts.room) transport.answer('omemo', 'room_status', roomStatus(opts.enabled ?? true));
    else transport.answer('omemo', 'chat_state', chatState(opts.enabled ?? true));
    await answerLists();
    const bar = () => el.shadowRoot!.querySelector<HTMLButtonElement>('.bar');
    return { transport, store, el, bar, answerLists, done: () => el.remove() };
}

describe('wantsReview', () => {
    const d = (over: Partial<OmemoDevice>): OmemoDevice => ({
        device: 1,
        trust: 'trusted',
        fingerprint: FP,
        active: true,
        label: '',
        profiles: [],
        lastActive: 0,
        verified: false,
        newFingerprint: '',
        ...over,
    });
    it('asks for an active undecided or compromised device, or one whose key changed', () => {
        expect(wantsReview([d({})])).toBe(false);
        expect(wantsReview([d({ trust: 'untrusted' })])).toBe(false);
        expect(wantsReview([d({ trust: 'undecided' })])).toBe(true);
        expect(wantsReview([d({ trust: 'compromised' })])).toBe(true);
        expect(wantsReview([d({ newFingerprint: FP2 })])).toBe(true);
        // An inactive device asks nothing.
        expect(wantsReview([d({ trust: 'undecided', active: false })])).toBe(false);
        expect(wantsReview([])).toBe(false);
    });
});

describe('<aim-key-review-bar>', () => {
    it('shows for an undecided device of the contact, saying how many and whose, with the amber shield and Review', async () => {
        const { bar, done } = await mounted({ lists: { [PEER]: [dev(11, 'undecided'), dev(12, 'trusted')], [ACC]: OURS } });
        expect(bar()).not.toBeNull();
        // What waits, in words, and the one action; the amber "!" shield.
        expect(bar()!.querySelector('.text')!.textContent!.trim()).toBe(`1 new device of ${PEER} to review`);
        expect(bar()!.querySelector('.go')!.textContent!.trim()).toBe('Review');
        const sh = bar()!.querySelector('.glyph svg.shield')!;
        expect([sh.getAttribute('data-trust'), sh.getAttribute('data-fill')]).toEqual(['unchecked', 'solid']);
        done();
    });

    it('says "keys" for a compromised device, and for a key that changed; names the chat as the header does', async () => {
        const a = await mounted({ lists: { [PEER]: [dev(11, 'compromised')], [ACC]: OURS } });
        expect(a.bar()).not.toBeNull();
        expect(a.el.words).toBe(`1 key of ${PEER} to review`);
        a.el.name = 'hx26';
        a.answerLists();
        await a.el.updateComplete;
        expect(a.bar()!.querySelector('.text')!.textContent!.trim()).toBe('1 key of hx26 to review');
        a.done();
        const b = await mounted({ lists: { [PEER]: [dev(11, 'trusted', { new_fingerprint: FP2 })], [ACC]: OURS } });
        expect(b.bar()).not.toBeNull();
        b.done();
    });

    it('asks nothing for our own devices: the window it opens does not show them', async () => {
        const ours = [dev(4242, 'trusted'), dev(77, 'undecided'), dev(78, 'compromised'), dev(79, 'trusted', { new_fingerprint: FP2 })];
        const { bar, done } = await mounted({ lists: { [PEER]: DECIDED, [ACC]: ours } });
        expect(bar()).toBeNull();
        done();
        const room = await mounted({ room: true, lists: { [ROOM]: [dev(21, 'trusted')], [ACC]: ours } });
        expect(room.bar()).toBeNull();
        room.done();
    });

    it('goes once every device the window shows is decided there, whatever our own devices wait for', async () => {
        const { transport, store, el, bar, done } = await mounted({ lists: { [PEER]: [dev(11, 'undecided')], [ACC]: [dev(4242, 'trusted'), dev(77, 'undecided')] } });
        expect(bar()).not.toBeNull();
        const win = document.createElement('aim-encryption-info') as AimEncryptionInfo;
        win.store = store;
        win.acc = ACC;
        win.jid = PEER;
        document.body.appendChild(win);
        await win.updateComplete;
        const list = win.shadowRoot!.querySelector<AimTrustList>('aim-trust-list')!;
        await list.updateComplete;
        const picker = list.shadowRoot!.querySelector<AimTrustPicker>('.device[data-device="11"] aim-trust-picker')!;
        await picker.updateComplete;
        picker.shadowRoot!.querySelector<HTMLButtonElement>('button[data-value="trusted"]')!.click();
        expect(transport.calls('omemo', 'trust').at(-1)![0]).toMatchObject({ acc: ACC, jid: PEER, device: 11, state: 'trusted' });
        transport.event('omemo', 'TrustList', { acc: ACC, jid: PEER, trustList: [dev(11, 'trusted', { verified: true })] as unknown as JsonValue });
        await el.updateComplete;
        expect(bar()).toBeNull();
        win.remove();
        done();
    });

    it('counts our own undecided devices once a QR link verified one of ours: they no longer receive encrypted messages', async () => {
        const ours = [dev(4242, 'trusted', { verified: true }), dev(77, 'undecided')];
        const { bar, done } = await mounted({ lists: { [PEER]: DECIDED, [ACC]: ours } });
        expect(bar()).not.toBeNull();
        expect(bar()!.querySelector('.text')!.textContent!.trim()).toBe('1 device of yours to review');
        done();
        const both = await mounted({ lists: { [PEER]: [dev(11, 'undecided'), dev(12, 'undecided')], [ACC]: ours } });
        expect(both.el.words).toBe(`2 new devices of ${PEER} to review · 1 device of yours to review`);
        both.done();
    });

    it('is hidden when every device is decided, or only an inactive one waits', async () => {
        const { bar, done } = await mounted({ lists: { [PEER]: [...DECIDED, dev(13, 'undecided', { active: false }), dev(14, 'untrusted')], [ACC]: OURS } });
        expect(bar()).toBeNull();
        done();
    });

    it('is hidden while OMEMO is off', async () => {
        const { bar, done } = await mounted({ enabled: false, lists: { [PEER]: [dev(11, 'undecided')], [ACC]: OURS } });
        expect(bar()).toBeNull();
        done();
    });

    it('opens the chat\'s Encryption information when tapped', async () => {
        const { bar, store, done } = await mounted({ lists: { [PEER]: [dev(11, 'undecided')], [ACC]: OURS } });
        bar()!.click();
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: PEER } });
        done();
    });

    it('goes when the trust list says the device is decided, and comes back for a new device', async () => {
        const { transport, el, bar, done } = await mounted({ lists: { [PEER]: [dev(11, 'undecided')], [ACC]: OURS } });
        expect(bar()).not.toBeNull();
        transport.event('omemo', 'TrustList', { acc: ACC, jid: PEER, trustList: DECIDED as unknown as JsonValue });
        await el.updateComplete;
        expect(bar()).toBeNull();
        // A new device is read again quietly; the bar follows the new list.
        transport.event('omemo', 'NewDevice', { acc: ACC, jid: PEER, device: 15, fingerprint: FP2, own: false, profiles: ['v2'] });
        expect(bar()).toBeNull();
        const lists = { [PEER]: [...DECIDED, dev(15, 'undecided', { fingerprint: FP2 })] };
        const [args, token] = transport.calls('omemo', 'trust_list').at(-1)!;
        expect(args.jid).toBe(PEER);
        transport.deliver(['result', token!, lists[PEER] as unknown as JsonValue]);
        await flush();
        await el.updateComplete;
        expect(bar()).not.toBeNull();
        // A trust change is read again the same way.
        transport.event('omemo', 'TrustChanged', { acc: ACC, jid: PEER, device: 15, state: 'trusted' });
        transport.answer('omemo', 'trust_list', [...DECIDED, dev(15, 'trusted', { fingerprint: FP2 })] as unknown as JsonValue);
        await flush();
        await el.updateComplete;
        expect(bar()).toBeNull();
        done();
    });

    it('in a room: the members\' devices (the room\'s trust list), and opens the room\'s window', async () => {
        const undecided = await mounted({ room: true, lists: { [ROOM]: [dev(21, 'trusted'), dev(22, 'undecided')], [ACC]: OURS } });
        expect(undecided.bar()).not.toBeNull();
        expect(undecided.el.words).toBe(`1 new device in ${ROOM} to review`);
        undecided.bar()!.click();
        expect(undecided.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'encryption-info', props: { acc: ACC, jid: ROOM, room: true } });
        undecided.done();
        const compromised = await mounted({ room: true, lists: { [ROOM]: [dev(21, 'compromised')], [ACC]: OURS } });
        expect(compromised.bar()).not.toBeNull();
        compromised.done();
        const changed = await mounted({ room: true, lists: { [ROOM]: [dev(21, 'trusted', { new_fingerprint: FP2 })], [ACC]: OURS } });
        expect(changed.bar()).not.toBeNull();
        changed.done();
        const decided = await mounted({ room: true, lists: { [ROOM]: [dev(21, 'trusted'), dev(22, 'untrusted')], [ACC]: OURS } });
        expect(decided.bar()).toBeNull();
        decided.done();
        const off = await mounted({ room: true, enabled: false, lists: { [ROOM]: [dev(22, 'undecided')], [ACC]: OURS } });
        expect(off.bar()).toBeNull();
        off.done();
    });
});

describe('the review bar in the chat', () => {
    function chat(over: Partial<ChatEntry>): ChatEntry {
        return { ...CHATS[0]!, acc: ACC, unread: 0, ...over } as ChatEntry;
    }

    it('floats over the top of the feed, under the header and a contact request\'s bar', async () => {
        const { transport, backend } = await fakeBackend();
        const store = new Store(backend);
        const v = document.createElement('aim-chat-view') as AimChatView;
        v.store = store;
        v.acc = ACC;
        v.chat = chat({ jid: PEER, name: 'Reed' });
        v.messages = [];
        document.body.appendChild(v);
        await v.updateComplete;
        transport.event('roster', 'Subscribe', { acc: ACC, jid: PEER, type: 'subscribe', nick: 'Reed', status: '', preauth: false });
        for (const [, token] of transport.calls('omemo', 'chat_state')) transport.deliver(['result', token!, chatState(true)]);
        for (const [args, token] of transport.calls('omemo', 'trust_list')) {
            transport.deliver(['result', token!, (args.jid === ACC ? OURS : [dev(11, 'undecided')]) as unknown as JsonValue]);
        }
        await flush();
        await v.updateComplete;
        const review = v.shadowRoot!.querySelector<AimKeyReviewBar>('aim-key-review-bar')!;
        await review.updateComplete;
        const header = v.shadowRoot!.querySelector('header')!;
        expect(header.nextElementSibling!.tagName).toBe('AIM-REQUEST-BAR');
        // Over the top of the feed, taking no height: nothing under it moves.
        expect(review.parentElement).toBe(v.shadowRoot!.querySelector('.feed'));
        expect(review.shadowRoot!.querySelector('.bar')).not.toBeNull();
        expect(review.name).toBe('Reed');
        const css = (customElements.get('aim-key-review-bar') as unknown as { styles: Array<{ cssText: string }> }).styles.map((x) => x.cssText).join('\n');
        expect(css).toMatch(/:host\s*\{[^}]*position:\s*absolute/);
        v.remove();
    });
});
