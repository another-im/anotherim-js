// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import type { Store } from '../src/state/store.js';
import type { MenuItem, MenuSpec } from '../src/state/ui.js';
import { reactionKinds, reactorPeople, reactorsItem, reactorsShown } from '../src/views/room-views.js';
import '../src/views/avatar.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * Who reacted (the user, 2026-11-30): in every room by nick, never an
 * address; in a broadcast channel only the counts; and a "Reactions" line in
 * the message menu for a touch and the keyboard, its list in the menu's
 * place with Back, a tap on a person their card.
 */

const ACC = 'ann@another.im';
const ROOM = 'hike@conference.another.im';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000,
        from_jid: `${ROOM}/reed`,
        nick: 'reed',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        server_status: '',
        remote_status: '',
        content: { type: 'text', body: 'hi' },
        ...over,
    };
}

/** A store with only what the menu line uses: the menus it opens and the pages a tap asks for. */
function fakeStore() {
    const menus: MenuSpec[] = [];
    const pages: Array<[string, Record<string, unknown>]> = [];
    const store = {
        ui: {
            menu: (m: MenuSpec) => menus.push(m),
            open: (kind: string, props: Record<string, unknown>) => {
                pages.push([kind, props]);
                return 'attached';
            },
        },
    } as unknown as Store;
    return { store, menus, pages };
}

const REACTIONS: Message['reactions'] = {
    '\u{2615}': { reactors: ['Noor', 'Lena'], mine: false },
    '\u{1f44d}': { reactors: ['ann'], mine: true },
    '\u{1f525}': { reactors: [`${ROOM}/Kai`, 'Noor'], mine: false },
};

afterEach(() => document.body.replaceChildren());

describe('who reacted', () => {
    it('names a room\'s reactors by nick -- a full occupant JID by its nick -- each with every emoji they gave, faces by occupant', () => {
        const people = reactorPeople(reactionKinds(REACTIONS), { groupchat: true, fromJid: `${ROOM}/reed`, acc: ACC, names: {} });
        expect(people.map((p) => [p.name, p.jid, p.emojis.join('')])).toEqual([
            ['Noor', `${ROOM}/Noor`, '\u{2615}\u{1f525}'],
            ['Lena', `${ROOM}/Lena`, '\u{2615}'],
            ['Kai', `${ROOM}/Kai`, '\u{1f525}'],
            ['ann', `${ROOM}/ann`, '\u{1f44d}'],
        ]);
        // Never an address in a room's list.
        expect(people.some((p) => p.name.includes('@'))).toBe(false);
    });

    it('names a 1:1\'s reactors as the rows are', () => {
        const people = reactorPeople(reactionKinds({ '\u{1f389}': { reactors: ['lena@example.org'], mine: false } }), {
            groupchat: false,
            fromJid: 'lena@example.org',
            acc: ACC,
            names: { 'lena@example.org': 'Lena Ots' },
        });
        expect(people.map((p) => [p.name, p.jid])).toEqual([['Lena Ots', 'lena@example.org']]);
    });

    it('is shown everywhere but a broadcast channel', () => {
        expect(reactorsShown({})).toBe(true);
        expect(reactorsShown({ channel: false })).toBe(true);
        expect(reactorsShown({ channel: true })).toBe(false);
    });
});

describe('the message menu\'s Reactions line', () => {
    const room = { jid: ROOM, groupchat: true };

    it('counts every reaction, and its tap draws the list in the menu\'s place, Back first, a person their card', () => {
        const { store, menus, pages } = fakeStore();
        let backs = 0;
        const item = reactorsItem(store, ACC, room, msg({ reactions: REACTIONS }), {}, { x: 10, y: 20 }, () => backs++)!;
        expect(item.label).toBe('Reactions');
        expect(item.trail).toBe('5');
        item.run();
        expect(menus).toHaveLength(1);
        const list = menus[0]!;
        expect([list.x, list.y, list.title]).toEqual([10, 20, 'Reactions']);
        const [back, ...people] = list.items as MenuItem[];
        expect(back!.back).toBe(true);
        back!.run();
        expect(backs).toBe(1);
        expect(people.map((p) => [p.label, p.trail, p.avatar?.jid])).toEqual([
            ['Noor', '\u{2615}\u{1f525}', `${ROOM}/Noor`],
            ['Lena', '\u{2615}', `${ROOM}/Lena`],
            ['Kai', '\u{1f525}', `${ROOM}/Kai`],
            ['ann', '\u{1f44d}', `${ROOM}/ann`],
        ]);
        people[0]!.run();
        expect(pages).toEqual([['contact-info', { acc: ACC, room: ROOM, nick: 'Noor' }]]);
    });

    it('opens a 1:1 reactor\'s card by their address', () => {
        const { store, menus, pages } = fakeStore();
        const m = msg({ from_jid: 'lena@example.org', nick: '', reactions: { '\u{1f389}': { reactors: ['lena@example.org'], mine: false } } });
        reactorsItem(store, ACC, { jid: 'lena@example.org', groupchat: false }, m, { 'lena@example.org': 'Lena Ots' }, { x: 0, y: 0 }, () => {})!.run();
        const people = (menus[0]!.items as MenuItem[]).slice(1);
        expect(people.map((p) => p.label)).toEqual(['Lena Ots']);
        people[0]!.run();
        expect(pages).toEqual([['contact-info', { acc: ACC, jid: 'lena@example.org' }]]);
    });

    it('is not there without reactions, nor in a broadcast channel', () => {
        const { store } = fakeStore();
        expect(reactorsItem(store, ACC, room, msg(), {}, { x: 0, y: 0 }, () => {})).toBeNull();
        expect(reactorsItem(store, ACC, { ...room, channel: true }, msg({ reactions: REACTIONS }), {}, { x: 0, y: 0 }, () => {})).toBeNull();
    });
});

describe('a broadcast channel\'s pills', () => {
    async function row(noReactors: boolean): Promise<AimMessageRow> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ reactions: REACTIONS });
        el.showNick = true;
        el.avatarAcc = ACC;
        el.noReactors = noReactors;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('show counts only: a pill named by its emoji and count, no hover card', async () => {
        const el = await row(true);
        const pills = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.reactions .reaction')];
        expect(pills.map((p) => p.getAttribute('aria-label'))).toEqual(['\u{2615} 2', '\u{1f525} 2', '\u{1f44d} 1']);
        expect(pills.map((p) => p.querySelector('.count')?.textContent)).toEqual(['2', '2', '1']);
        pills[0]!.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[data-testid="reactors-card"]')).toBeNull();
    });

    it('elsewhere name the givers and show the card', async () => {
        const el = await row(false);
        const pill = el.shadowRoot!.querySelector<HTMLButtonElement>('.reactions .reaction')!;
        expect(pill.getAttribute('aria-label')).toBe('\u{2615} Noor, Lena');
        pill.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[data-testid="reactors-card"]')).not.toBeNull();
    });
});

describe("a short message's width for its pills", () => {
    // The user, 2026-11-30: as Telegram's nice width -- rows of at most five, balanced.
    async function sized(n: number): Promise<number> {
        const emojis = ['\u{1f44d}', '\u{1f602}', '\u{1f525}', '\u{2764}\u{fe0f}', '\u{1f389}', '\u{1f62e}', '\u{1f618}', '\u{1f97a}', '\u{1f44c}', '\u{1f60d}'];
        const reactions: Message['reactions'] = {};
        for (const e of emojis.slice(0, n)) reactions[e] = { reactors: ['Noor'], mine: false };
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg({ reactions });
        el.showNick = true;
        el.avatarAcc = ACC;
        document.body.appendChild(el);
        await el.updateComplete;
        const sizer = el.shadowRoot!.querySelector('.reactions-sizer');
        expect(sizer?.getAttribute('aria-hidden')).toBe('true');
        // Its stand-ins are not pills: nothing counts them as reactions.
        expect(el.shadowRoot!.querySelectorAll('.reaction')).toHaveLength(n);
        const k = sizer!.querySelectorAll('.reaction-size').length;
        el.remove();
        return k;
    }

    it('is the first row of a balanced layout of at most five a row', async () => {
        expect(await sized(1)).toBe(1);
        expect(await sized(3)).toBe(3);
        expect(await sized(5)).toBe(5);
        expect(await sized(6)).toBe(3);
        expect(await sized(7)).toBe(4);
        expect(await sized(10)).toBe(5);
    });

    it('is not there without reactions', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = msg();
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.reactions-sizer')).toBeNull();
    });
});
