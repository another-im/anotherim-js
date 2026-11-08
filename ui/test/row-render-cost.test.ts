// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LinkMetadata, Message } from '../src/protocol/model.js';
import '../src/views/message-row.js';
import { REPLY_COMMIT_PX, type AimMessageRow } from '../src/views/message-row.js';

/*
 * Review 2026-11-08 J6: what a row does not redo on a parent's render or a
 * finger's move -- the link cards keep the preview objects they were given,
 * and a reply swipe moves the row without drawing the bubble again.
 */

afterEach(() => {
    document.body.replaceChildren();
});

const URL_A = 'https://trails.example.org/lake-loop';

function msg(over: Partial<Message> = {}): Message {
    return {
        timestamp: 9,
        from_jid: 'lena@example.org',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: { type: 'text', body: `Look: ${URL_A}` },
        ...over,
    };
}

async function draw(m: Message): Promise<AimMessageRow> {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const previews = (el: AimMessageRow) =>
    [...el.shadowRoot!.querySelectorAll('aim-link-card')].map((c) => (c as unknown as { preview: unknown }).preview);

function touch(el: Element, type: string, x: number) {
    el.dispatchEvent(
        new PointerEvent(type, { pointerType: 'touch', pointerId: 7, clientX: x, clientY: 100, bubbles: true, composed: true }),
    );
}

describe('a row on a parent render', () => {
    it('keeps the same preview objects while the words and the list stay, and makes new ones when either changes', async () => {
        const meta: LinkMetadata[] = [{ url: URL_A, site: 'Trails', title: 'Lake loop' }];
        const el = await draw(msg({ link_metadata: meta }));
        const [first] = previews(el);
        expect(first).toBeTruthy();
        // A parent's render (a transfer tick, a receipt) hands the row a new
        // message object with the same words and list.
        el.message = { ...el.message!, remote_status: 'read' };
        await el.updateComplete;
        expect(previews(el)[0]).toBe(first);
        el.requestUpdate();
        await el.updateComplete;
        expect(previews(el)[0]).toBe(first);
        // New words or a new list: read again.
        el.message = { ...el.message!, link_metadata: [{ url: URL_A, site: 'Trails', title: 'Lake loop, edited' }] };
        await el.updateComplete;
        const [second] = previews(el);
        expect(second).not.toBe(first);
        expect((second as { title: string }).title).toBe('Lake loop, edited');
        el.message = { ...el.message!, content: { type: 'text', body: 'no link now' } };
        await el.updateComplete;
        expect(previews(el)).toEqual([]);
    });
});

describe('a reply swipe', () => {
    it('moves the row with the finger without rendering the bubble per pointermove, and snaps it back to 0', async () => {
        const el = await draw(msg());
        const bubble = el.shadowRoot!.querySelector('.bubble')!;
        const rowEl = el.shadowRoot!.querySelector<HTMLElement>('.row')!;
        touch(bubble, 'pointerdown', 200);
        touch(bubble, 'pointermove', 180);
        await el.updateComplete; // the swiping attribute: one render
        const render = vi.spyOn(el as unknown as { render: () => unknown }, 'render');
        for (const x of [175, 170, 160, 150, 200 - REPLY_COMMIT_PX - 5]) {
            touch(bubble, 'pointermove', x);
            await el.updateComplete;
        }
        expect(render).not.toHaveBeenCalled();
        expect(rowEl.style.getPropertyValue('--pull')).toBe(String(REPLY_COMMIT_PX + 5));
        // A render mid-swipe (a receipt) leaves the offset where the finger is.
        el.requestUpdate();
        await el.updateComplete;
        expect(rowEl.style.getPropertyValue('--pull')).toBe(String(REPLY_COMMIT_PX + 5));
        touch(bubble, 'pointerup', 200 - REPLY_COMMIT_PX - 5);
        await el.updateComplete;
        expect(rowEl.style.getPropertyValue('--pull')).toBe('0');
        expect(el.hasAttribute('settling')).toBe(true);
        expect(el.hasAttribute('swiping')).toBe(false);
    });
});
