// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import '../src/views/avatar.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';

/*
 * A reaction pill's hover (the user, 2026-11-23: "this '🔥 desu; ❤
 * Еврейский бизнес' is looking ugly ... Use avatars and line breaks as in
 * readers hover"): no native title, the eye's card instead -- one person a
 * line, face, name and the emoji at the line's end, five at most.
 */

const ACC = 'ann@another.im';
const ROOM = 'tacky@conference.another.im';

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

async function row(reactions: Message['reactions'], room = true, names: Record<string, string> = {}): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = msg(room ? { reactions } : { from_jid: 'pavel@another.im', nick: '', reactions });
    el.showNick = room;
    el.avatarAcc = ACC;
    el.reactorNames = names;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

async function hover(el: AimMessageRow, pointerType = 'mouse'): Promise<HTMLElement | null> {
    const pill = el.shadowRoot!.querySelector<HTMLButtonElement>('.reactions .reaction')!;
    pill.dispatchEvent(new PointerEvent('pointerenter', { pointerType }));
    await el.updateComplete;
    return el.shadowRoot!.querySelector<HTMLElement>('[data-testid="reactors-card"]');
}

const lines = (card: HTMLElement) =>
    [...card.querySelectorAll('li')].map((li) => `${li.querySelector('.seen-name')!.textContent}|${li.querySelector('.seen-emoji')?.textContent ?? ''}`);

afterEach(() => document.body.replaceChildren());

describe("a reaction pill's hover card", () => {
    it('the folded pill (the report): no "; " title, one line a person with face and emoji', async () => {
        const el = await row({ '\u{1f525}': { reactors: ['desu'], mine: false }, '\u{2764}\u{fe0f}': { reactors: ['Еврейский бизнес'], mine: false } });
        const pill = el.shadowRoot!.querySelector<HTMLButtonElement>('.reaction--folded')!;
        expect(pill.hasAttribute('title')).toBe(false);
        expect(pill.getAttribute('aria-label')).toBe('desu \u{1f525}, Еврейский бизнес \u{2764}\u{fe0f}');
        expect(pill.getAttribute('aria-label')).not.toContain(';');
        const card = (await hover(el))!;
        expect(card).not.toBeNull();
        expect(card.getAttribute('role')).toBe('tooltip');
        expect(card.querySelector('.seen-head')!.textContent).toBe('Reactions');
        expect(lines(card)).toEqual(['desu|\u{1f525}', 'Еврейский бизнес|\u{2764}\u{fe0f}']);
        const faces = [...card.querySelectorAll<HTMLElement & { jid: string }>('li aim-avatar')].map((a) => a.jid);
        expect(faces).toEqual([`${ROOM}/desu`, `${ROOM}/Еврейский бизнес`]);
        pill.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[data-testid="reactors-card"]')).toBeNull();
    });

    it('one person with two kinds is one line with both; a full occupant JID is named by its nick', async () => {
        const el = await row({ '\u{1f44d}': { reactors: [`${ROOM}/Noor`, 'Lena'], mine: false }, '\u{1f602}': { reactors: ['Lena'], mine: false } });
        const card = (await hover(el))!;
        expect(lines(card)).toEqual(['Noor|\u{1f44d}', 'Lena|\u{1f44d}\u{1f602}']);
        expect((card.querySelector('li aim-avatar') as HTMLElement & { jid: string }).jid).toBe(`${ROOM}/Noor`);
    });

    it('a single-kind pill: no title either, the card lists them, five at most and "+N more"', async () => {
        const who = Array.from({ length: 7 }, (_, i) => `p${i}`);
        const el = await row({ '\u{1f44d}': { reactors: who, mine: false } });
        const pill = el.shadowRoot!.querySelector<HTMLButtonElement>('.reaction')!;
        expect(pill.hasAttribute('title')).toBe(false);
        expect(pill.getAttribute('aria-label')).toBe(`\u{1f44d} ${who.join(', ')}`);
        const card = (await hover(el))!;
        expect(lines(card)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'].map((n) => `${n}|\u{1f44d}`));
        expect(card.querySelector('.seen-more')!.textContent).toBe('+2 more');
    });

    it('a 1:1 names them as the rows are, faces by their address', async () => {
        const el = await row(
            { '\u{2764}\u{fe0f}': { reactors: ['pavel@another.im', ACC], mine: true }, '\u{1f602}': { reactors: ['pavel@another.im'], mine: false } },
            false,
            { [ACC]: 'Ann', 'pavel@another.im': 'Pavel' },
        );
        expect(el.shadowRoot!.querySelector('.reaction--folded')!.getAttribute('aria-label')).toBe('Pavel \u{2764}\u{fe0f} \u{1f602}, Ann \u{2764}\u{fe0f}');
        const card = (await hover(el))!;
        expect(lines(card)).toEqual(['Pavel|\u{2764}\u{fe0f}\u{1f602}', 'Ann|\u{2764}\u{fe0f}']);
        expect([...card.querySelectorAll<HTMLElement & { jid: string }>('li aim-avatar')].map((a) => a.jid)).toEqual(['pavel@another.im', ACC]);
    });

    it("names a room's reactor who came by a bare address as the room or roster knows them, the address only with no name (issue #250)", async () => {
        const el = await row({ '\u{1f44d}': { reactors: ['pavel@another.im', 'stranger@example.com', 'reed'], mine: false } }, true, { 'pavel@another.im': 'Pavel' });
        const card = (await hover(el))!;
        expect(lines(card)).toEqual(['Pavel|\u{1f44d}', 'stranger@example.com|\u{1f44d}', 'reed|\u{1f44d}']);
    });

    it('names our own reaction, never by our address: in a room "You", in the list by name (issue #250, K184)', async () => {
        const el = await row({ '\u{1f44d}': { reactors: [ACC, 'reed'], mine: true }, '\u{1f602}': { reactors: ['reed'], mine: false } });
        const card = (await hover(el))!;
        expect(lines(card)).toEqual(['You|\u{1f44d}', 'reed|\u{1f44d}\u{1f602}']);
        expect((card.querySelector('li aim-avatar') as HTMLElement & { jid: string }).jid).toBe(ACC);
        // The folded pill's list: each kind's title names the givers as the card does.
        const dm = await row(
            { '\u{2764}\u{fe0f}': { reactors: ['pavel@another.im', ACC], mine: true }, '\u{1f602}': { reactors: ['pavel@another.im'], mine: false } },
            false,
            { [ACC]: 'Ann', 'pavel@another.im': 'Pavel' },
        );
        dm.shadowRoot!.querySelector<HTMLButtonElement>('.reaction--folded')!.click();
        await dm.updateComplete;
        const kinds = [...dm.shadowRoot!.querySelectorAll<HTMLElement>('.reactions-pop .reaction')];
        expect(kinds.map((k) => k.title)).toEqual(['Pavel, Ann', 'Pavel']);
        expect(kinds.map((k) => k.getAttribute('aria-label'))).toEqual(['\u{2764}\u{fe0f} Pavel, Ann', '\u{1f602} Pavel']);
    });

    it('a touch shows no card, and a tap still opens the list; the open list hides the card', async () => {
        const el = await row({ '\u{1f525}': { reactors: ['desu'], mine: false }, '\u{2764}\u{fe0f}': { reactors: ['x'], mine: false } });
        expect(await hover(el, 'touch')).toBeNull();
        expect(await hover(el)).not.toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.reaction--folded')!.click();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.reactions-pop')).not.toBeNull();
        expect(el.shadowRoot!.querySelector('[data-testid="reactors-card"]')).toBeNull();
    });
});
