// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { OmemoChatState } from '../src/state/omemo-chat.js';
import { Store } from '../src/state/store.js';
import { encryptionReason } from '../src/views/encryption-info.js';
import type { AimEncryptionInfo } from '../src/views/encryption-info.js';
import '../src/views/encryption-info.js';
import { fakeBackend, flush, type FakeTransport } from './fake-transport.js';

/*
 * Encryption information's words and parts the page's own tests leave: the
 * state line while their keys are still fetched, in a build with no OMEMO,
 * and for a reason it does not know; a room whose member lists could only
 * be read in part, with members held back by undecided keys or by keys
 * none of which can be used; and our own devices a QR link left undecided.
 */

const ACC = 'ann@another.im';
const PEER = 'reed@example.net';
const ROOM = 'tacky@conference.another.im';
const FP = '05a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f';

function chat(over: Partial<OmemoChatState>): OmemoChatState {
    return { known: true, enabled: true, explicit: false, peerSupports: 'yes', reason: 'default', profiles: [], legacyJids: [], ...over };
}

async function page(jid: string, room = false) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    const el = document.createElement('aim-encryption-info') as AimEncryptionInfo;
    el.store = store;
    el.acc = ACC;
    el.jid = jid;
    el.room = room;
    document.body.appendChild(el);
    await el.updateComplete;
    const redraw = async () => {
        await flush();
        await el.updateComplete;
    };
    return { transport, store, el, root: el.shadowRoot!, redraw };
}

function answerAll(transport: FakeTransport, module: string, method: string, value: (args: Record<string, JsonValue>) => JsonValue) {
    for (const [args, token] of transport.calls(module, method)) transport.deliver(['result', token!, value(args as Record<string, JsonValue>)]);
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('the state line’s reason', () => {
    it('promises nothing while their device lists have not come, and says what is so once they have', async () => {
        const { transport, root, redraw } = await page(PEER);
        const said = () => [root.querySelector('.status .title')?.textContent, root.querySelector('.status .why')?.textContent, root.querySelector<SVGElement>('.status .glyph svg')?.dataset.icon];
        transport.answer('omemo', 'chat_state', { jid: PEER, enabled: true, explicit: false, peer_supports: 'unknown', reason: 'default' });
        await redraw();
        expect(said()).toEqual(['Encryption not known yet', expect.stringMatching(/^Looking for \S+'s keys\. Whether messages will be encrypted is not known yet\.$/), 'key']);
        const tell = async (state: Record<string, JsonValue>) => {
            transport.event('omemo', 'ChatState', { acc: ACC, jid: PEER, state: { jid: PEER, explicit: false, ...state } });
            await redraw();
        };
        await tell({ enabled: false, peer_supports: 'no', reason: 'peer_unsupported' });
        expect(said()[0]).toBe('Not encrypted');
        await tell({ enabled: true, peer_supports: 'yes', reason: 'default' });
        expect(root.querySelector('.status')).toBeNull();
        // The person's own choice is a promise whatever is known of theirs.
        await tell({ enabled: true, explicit: true, peer_supports: 'unknown', reason: 'explicit' });
        expect(root.querySelector('.status')).toBeNull();
    });

    it('says the build has no OMEMO', () => {
        expect(encryptionReason(chat({ enabled: false, reason: 'unavailable' }), 'Reed')).toBe('This version of another.im has no OMEMO.');
    });

    it('says encrypted for a reason it does not know when the chat is, and nothing when it is not', () => {
        expect(encryptionReason(chat({ reason: 'room_not_eligible' }), 'Reed')).toBe('Messages to Reed are end-to-end encrypted.');
        expect(encryptionReason(chat({ enabled: false, reason: 'something_new' }), 'Reed')).toBe('');
    });
});

describe('a room whose member lists were read in part', () => {
    it('says only the members seen are encrypted to, and why each member held back needs attention', async () => {
        const { transport, root, redraw } = await page(ROOM, true);
        const member = (jid: string, over: Record<string, JsonValue>) => ({
            jid,
            keys: 1,
            trusted: 0,
            undecided: 0,
            untrusted: 0,
            compromised: 0,
            attention: true,
            reason: '',
            ...over,
        });
        transport.answer('omemo', 'room_status', {
            jid: ROOM,
            eligible: true,
            enabled: true,
            reasons: [],
            members: [member('mira@example.org', { keys: 2, undecided: 2 }), member('pavel@another.im', { keys: 1 })],
            attention: 2,
            offered: true,
            member_list: 'partial',
            profile: '',
            unreachable: [],
            unreachable_sent: false,
        });
        await redraw();
        expect(root.querySelector('.status .why.partial')!.textContent!.trim()).toBe(
            "Some member lists could not be read: only members seen here are encrypted to.",
        );
        const why = Object.fromEntries(
            [...root.querySelectorAll<HTMLElement>('.member')].map((m) => [m.dataset.jid, m.querySelector('.member-attention')!.textContent]),
        );
        expect(why).toEqual({
            'mira@example.org': 'Undecided keys are not encrypted to: trust or distrust them',
            'pavel@another.im': 'no device that can be used: trust one of their keys',
        });
    });
});

describe('our own devices left undecided by a QR link', () => {
    it('are listed under Your devices on a contact’s page once one of ours is verified', async () => {
        const { transport, root, redraw } = await page(PEER);
        transport.answer('omemo', 'chat_state', { jid: PEER, enabled: true, explicit: false, peer_supports: 'yes', reason: 'default' });
        expect(root.querySelector('.card.keys.own')).toBeNull();
        answerAll(transport, 'omemo', 'trust_list', (a) =>
            a.jid === ACC
                ? [
                      { device: 1, active: true, trust: 'trusted', verified: true, fingerprint: FP, label: 'This laptop' },
                      { device: 2, active: true, trust: 'undecided', verified: false, fingerprint: FP, label: 'Old phone' },
                  ]
                : [],
        );
        answerAll(transport, 'omemo', 'blind_trust', () => false);
        await redraw();
        const own = root.querySelector('.card.keys.own')!;
        expect(own.querySelector('h3')!.textContent).toBe('Your devices');
        expect((own.querySelector('aim-own-review') as HTMLElement & { acc: string }).acc).toBe(ACC);
    });
});
