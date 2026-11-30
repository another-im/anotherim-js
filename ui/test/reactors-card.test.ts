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
    it('two kinds (the report): no "; " title on any pill, each pill\'s card who gave that one, headed by it and how many', async () => {
        const el = await row({ '\u{1f525}': { reactors: ['desu'], mine: false }, '\u{2764}\u{fe0f}': { reactors: ['Еврейский бизнес'], mine: false } });
        const pills = [...el.shadowRoot!.querySelectorAll<HTMLButtonElement>('.reactions .reaction')];
        expect(pills.map((p) => p.hasAttribute('title'))).toEqual([false, false]);
        expect(pills.map((p) => p.getAttribute('aria-label'))).toEqual(['\u{1f525} desu', '\u{2764}\u{fe0f} Еврейский бизнес']);
        const pill = pills[0]!;
        const card = (await hover(el))!;
        expect(card).not.toBeNull();
        expect(card.getAttribute('role')).toBe('tooltip');
        // The user, 2026-11-30: a pill shows who gave its own emoji, not every emoji each of them gave.
        expect(card.querySelector('.seen-head')!.textContent).toBe('\u{1f525} 1');
        expect(lines(card)).toEqual(['desu|']);
        const faces = [...card.querySelectorAll<HTMLElement & { jid: string }>('li aim-avatar')].map((a) => a.jid);
        expect(faces).toEqual([`${ROOM}/desu`]);
        pill.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse' }));
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('[data-testid="reactors-card"]')).toBeNull();
        // The other pill's hover: its own emoji's givers.
        pills[1]!.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
        await el.updateComplete;
        const other = el.shadowRoot!.querySelector<HTMLElement>('[data-testid="reactors-card"]')!;
        expect(other.querySelector('.seen-head')!.textContent).toBe('\u{2764}\u{fe0f} 1');
        expect(lines(other)).toEqual(['Еврейский бизнес|']);
    });

    it('one person with two kinds is on each pill\'s card without the other emoji; a full occupant JID is named by its nick', async () => {
        const el = await row({ '\u{1f44d}': { reactors: [`${ROOM}/Noor`, 'Lena'], mine: false }, '\u{1f602}': { reactors: ['Lena'], mine: false } });
        const card = (await hover(el))!;
        expect(card.querySelector('.seen-head')!.textContent).toBe('\u{1f44d} 2');
        expect(lines(card)).toEqual(['Noor|', 'Lena|']);
        expect((card.querySelector('li aim-avatar') as HTMLElement & { jid: string }).jid).toBe(`${ROOM}/Noor`);
    });

    it('a single-kind pill: no title either, the card lists them, five at most and "+N more"', async () => {
        const who = Array.from({ length: 7 }, (_, i) => `p${i}`);
        const el = await row({ '\u{1f44d}': { reactors: who, mine: false } });
        const pill = el.shadowRoot!.querySelector<HTMLButtonElement>('.reaction')!;
        expect(pill.hasAttribute('title')).toBe(false);
        expect(pill.getAttribute('aria-label')).toBe(`\u{1f44d} ${who.join(', ')}`);
        const card = (await hover(el))!;
        expect(card.querySelector('.seen-head')!.textContent).toBe('\u{1f44d} 7');
        expect(lines(card)).toEqual(['p0', 'p1', 'p2', 'p3', 'p4'].map((n) => `${n}|`));
        expect(card.querySelector('.seen-more')!.textContent).toBe('+2 more');
    });

    it('a 1:1 names them as the rows are, faces by their address', async () => {
        const el = await row(
            { '\u{2764}\u{fe0f}': { reactors: ['pavel@another.im', ACC], mine: true }, '\u{1f602}': { reactors: ['pavel@another.im'], mine: false } },
            false,
            { [ACC]: 'Ann', 'pavel@another.im': 'Pavel' },
        );
        expect([...el.shadowRoot!.querySelectorAll('.reactions .reaction')].map((p) => p.getAttribute('aria-label'))).toEqual([
            '\u{2764}\u{fe0f} Pavel, Ann',
            '\u{1f602} Pavel',
        ]);
        const card = (await hover(el))!;
        expect(lines(card)).toEqual(['Pavel|', 'Ann|']);
        expect([...card.querySelectorAll<HTMLElement & { jid: string }>('li aim-avatar')].map((a) => a.jid)).toEqual(['pavel@another.im', ACC]);
    });

    it('a touch shows no card, and a tap still toggles that kind; the tap hides the card', async () => {
        const el = await row({ '\u{1f525}': { reactors: ['desu'], mine: false }, '\u{2764}\u{fe0f}': { reactors: ['x'], mine: false } });
        expect(await hover(el, 'touch')).toBeNull();
        expect(await hover(el)).not.toBeNull();
        const got: Array<{ emoji: string }> = [];
        el.addEventListener('react', (e) => got.push((e as CustomEvent).detail));
        el.shadowRoot!.querySelector<HTMLButtonElement>('.reactions .reaction')!.click();
        await el.updateComplete;
        expect(got.map((d) => d.emoji)).toEqual(['\u{1f525}']);
        expect(el.shadowRoot!.querySelector('.reactions-pop')).toBeNull();
        expect(el.shadowRoot!.querySelector('[data-testid="reactors-card"]')).toBeNull();
    });
});
