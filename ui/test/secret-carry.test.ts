// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import type { Args, JsonValue } from '../src/protocol/frames.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { tclDict, tclList } from '../src/protocol/tcl-list.js';
import { carrySecret12, read12 } from '../src/state/secret-carry.js';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';
import { answerLists, chatRow } from './seeded-store.js';
import { waitUntil } from './timing.js';

/*
 * A secret chat's draft and pins from libtacky 1.2 (app 0.8), left in the
 * account's settings by 1.3's cleanup (b9e60a307), moved once into the
 * app's secret_drafts / secret_pins and cleared there (FR13 D1).
 */

const ACC = 'ann@another.im';
const OTR = 'bob@another.im/phone';
const TG = '123+e2e-5@telegram.example.org';
const PLAIN = 'carol@another.im';

describe('a Tcl list as 1.2 wrote it', () => {
    it('takes braces as they are, quotes and bare words with their backslashes', () => {
        expect(tclList('1700 {hello {nested} there}')).toEqual(['1700', 'hello {nested} there']);
        expect(tclList('a\\ b "c\\nd" {}')).toEqual(['a b', 'c\nd', '']);
        expect(tclList('  x\ty  ')).toEqual(['x', 'y']);
        expect(tclList('{unclosed')).toBeNull();
        expect(tclList('{a}b')).toBeNull();
        expect(tclDict('id m1 at 5')).toEqual([
            ['id', 'm1'],
            ['at', '5'],
        ]);
        expect(tclDict('odd')).toBeNull();
    });

    it("reads a chat's draft unless cleared since, and its pins", () => {
        const got = read12({
            [`draft:${OTR}`]: '1700000000000000 {hello there}',
            [`draft:${TG}`]: '1700000000000000 old',
            [`draft_cleared:${TG}`]: '1700000000000001',
            chatsync_pins: `${OTR} {{id m1 at 1700000000} {id m2 at 1700000100}} ${TG} {{id t1 at 5}}`,
        });
        expect(got.get(OTR)).toEqual({ text: 'hello there', ts: '1700000000000000', pins: [{ id: 'm1', at: 1700000000 }, { id: 'm2', at: 1700000100 }] });
        expect(got.get(TG)).toEqual({ text: '', ts: '', pins: [{ id: 't1', at: 5 }] });
    });
});

async function world(settings: Record<string, string>, own: Record<string, string> = {}) {
    const { transport, backend } = await fakeBackend();
    const acc = { ...settings };
    transport.auto.set('setting.list', (a: Args) => (a.acc === ACC ? Object.keys(acc) : []) as JsonValue);
    transport.auto.set('setting.get_many', (a: Args) => {
        const keys = Array.isArray(a.keys) ? a.keys.map(String) : [];
        return Object.fromEntries(keys.map((k) => [k, a.acc === ACC ? (acc[k] ?? '') : (own[k] ?? '')])) as JsonValue;
    });
    transport.auto.set('setting.get', (a: Args) => (a.acc ? (acc[String(a.key)] ?? '') : (own[String(a.key)] ?? '')) as JsonValue);
    const store = new Store(backend);
    const begun = store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings((k) => own[k] ?? '');
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', [ACC]);
    await flush();
    const rows: ChatEntry[] = [chatRow({ jid: OTR, kind: 'secret' }), chatRow({ jid: TG, kind: 'mtproto' }), chatRow({ jid: PLAIN })];
    answerLists(transport, { [ACC]: rows });
    transport.answer('roster', 'get', []);
    await flush();
    transport.answer('calls', 'list', []);
    await begun;
    transport.sent = [];
    return { transport, store };
}

const sets = (transport: Awaited<ReturnType<typeof world>>['transport']) => transport.calls('setting', 'set').map(([a]) => a);

describe("a secret chat's 1.2 draft and pins", () => {
    const LEFT = {
        [`draft:${OTR}`]: '1700000000000000 {hello there}',
        [`draft:${TG}`]: '1700000000000000 old',
        [`draft_cleared:${TG}`]: '1700000000000001',
        chatsync_pins: `${OTR} {{id m1 at 1700000000}} ${TG} {{id t1 at 5}}`,
        chatsync_pins_ts: '1700000100000000',
        // A chat that is no secret one (a cleanup that did not run): left alone.
        [`draft:${PLAIN}`]: '1 {not secret}',
    };

    it('moves into secret_drafts and secret_pins, then clears the account settings it took, and no other', async () => {
        const { transport, store } = await world(LEFT);
        expect(await carrySecret12(store, ACC)).toBe(2);
        const all = sets(transport);
        const drafts = all.find((a) => a.key === 'secret_drafts' && !a.acc)!;
        expect(JSON.parse(String(drafts.value))).toEqual({ [`${ACC}\u001f${OTR}`]: 'hello there' });
        const pins = all.find((a) => a.key === 'secret_pins' && !a.acc)!;
        expect(JSON.parse(String(pins.value))).toEqual({
            [`${ACC}\u001f${OTR}`]: [{ id: 'm1', at: 1700000000 }],
            [`${ACC}\u001f${TG}`]: [{ id: 't1', at: 5 }],
        });
        // Written first, then cleared, each with an empty value.
        const cleared = all.filter((a) => a.acc === ACC);
        expect(all.indexOf(drafts)).toBeLessThan(all.indexOf(cleared[0]!));
        expect(cleared.every((a) => a.value === '')).toBe(true);
        expect(cleared.map((a) => a.key).sort()).toEqual([`draft:${OTR}`, `draft:${TG}`, `draft_cleared:${TG}`, 'chatsync_pins', 'chatsync_pins_ts'].sort());
        // The draft shows in its chat.
        const { drafts: d } = await import('../src/state/drafts.js');
        await waitUntil(() => d(store).words(ACC, OTR) === 'hello there');
    });

    it("keeps what this device already has for a chat, and still clears the 1.2 keys", async () => {
        const own = { secret_drafts: JSON.stringify({ [`${ACC}\u001f${OTR}`]: 'newer' }) };
        const { transport, store } = await world(LEFT, own);
        await carrySecret12(store, ACC);
        const all = sets(transport);
        const drafts = all.find((a) => a.key === 'secret_drafts' && !a.acc);
        expect(JSON.parse(String(drafts!.value))).toEqual({ [`${ACC}\u001f${OTR}`]: 'newer' });
        expect(all.filter((a) => a.acc === ACC).map((a) => a.key)).toContain(`draft:${OTR}`);
    });

    it('does nothing when 1.2 left nothing', async () => {
        const { transport, store } = await world({});
        expect(await carrySecret12(store, ACC)).toBe(0);
        expect(sets(transport)).toEqual([]);
    });

    it('leaves chatsync_pins in place while it holds a chat not known as secret', async () => {
        const { transport, store } = await world({ chatsync_pins: `${OTR} {{id m1 at 1}} unknown@x/res {{id u at 2}}` });
        await carrySecret12(store, ACC);
        expect(sets(transport).filter((a) => a.acc === ACC)).toEqual([]);
        expect(JSON.parse(String(sets(transport).find((a) => a.key === 'secret_pins')!.value))).toEqual({ [`${ACC}\u001f${OTR}`]: [{ id: 'm1', at: 1 }] });
    });
});
