// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { attachment } from '../src/protocol/mock/fixtures.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/message-row.js';

/*
 * In selection mode a tap anywhere on a row picks it (the user, 2026-10-18:
 * "when selecting messages, clicking to a message with image attached -
 * opens an image instead of selecting a message"). The picture's own click
 * ran before the row's, so the viewer opened and the row was never picked;
 * the same went for a file card's Download, a clip's fetch and a link.
 */

const CHAT = 'pavel@another.im';
const URL_A = 'https://x/a.jpg';

function withFile(a: Partial<Attachment> & Pick<Attachment, 'url'>, over: Partial<Message> = {}): Message {
    return {
        timestamp: 1_000_000,
        jid: CHAT,
        from_jid: CHAT,
        is_outgoing: false,
        body: '',
        content: { type: 'media', caption: '', attachments: [attachment(a)] },
        ...over,
    } as Message;
}

const photo = () => withFile({ url: URL_A, type: 'image', name: 'a.jpg', mime: 'image/jpeg', size: 2048 });
const done: Transfer = { state: 'done', loaded: 9, total: 9, src: 'blob:a', width: 640, height: 480, error: '' };

async function row(m: Message, transfers: Record<string, Transfer> = {}, selecting = false) {
    const el = document.createElement('aim-message-row') as AimMessageRow;
    el.message = m;
    el.transfers = transfers;
    el.selecting = selecting;
    document.body.appendChild(el);
    await el.updateComplete;
    const heard: string[] = [];
    for (const name of ['toggle-select', 'open-attachment', 'load-attachment', 'save-attachment', 'goto-reply']) {
        el.addEventListener(name, () => heard.push(name));
    }
    return { el, heard, $: (sel: string) => el.shadowRoot!.querySelector(sel) as HTMLElement };
}

afterEach(() => {
    document.body.innerHTML = '';
});

describe('a tap in selection mode', () => {
    it('on a picture picks the row and does not open the viewer', async () => {
        const { heard, $ } = await row(photo(), { [URL_A]: done }, true);
        $('img.shot').click();
        expect(heard).toEqual(['toggle-select']);
    });

    it('on a picture not fetched yet picks the row and does not fetch it', async () => {
        const { heard, $ } = await row(photo(), {}, true);
        $('.shot--waiting').click();
        expect(heard).toEqual(['toggle-select']);
    });

    it("on a file card's button picks the row and does not download or save", async () => {
        const file = withFile({ url: 'https://x/b.pdf', type: 'file', name: 'b.pdf', mime: 'application/pdf', size: 10 });
        const idle = await row(file, {}, true);
        idle.$('.attachment button.link').click();
        expect(idle.heard).toEqual(['toggle-select']);
        document.body.innerHTML = '';
        const fetched = await row(file, { 'https://x/b.pdf': { ...done, src: 'blob:b' } }, true);
        fetched.$('.attachment button.link').click();
        expect(fetched.heard).toEqual(['toggle-select']);
    });

    it('on a clip picks the row and does not fetch it', async () => {
        const clip = withFile({ url: 'https://x/c.mp4', type: 'file', name: 'c.mp4', mime: 'video/mp4', size: 10 });
        const { heard, $ } = await row(clip, {}, true);
        $('.clip--idle').click();
        expect(heard).toEqual(['toggle-select']);
    });

    it('on a link picks the row and is not followed', async () => {
        const m = withFile({ url: URL_A }, { content: { type: 'text', body: 'see https://example.org/x' } } as Partial<Message>);
        const { heard, $ } = await row(m, {}, true);
        const a = $('a');
        expect(a).toBeTruthy();
        const click = new MouseEvent('click', { bubbles: true, composed: true, cancelable: true });
        let followed = false;
        a.addEventListener('click', () => (followed = true));
        a.dispatchEvent(click);
        expect(heard).toEqual(['toggle-select']);
        expect(followed).toBe(false);
        expect(click.defaultPrevented).toBe(true);
    });

    it('on a reply quote picks the row and does not jump', async () => {
        const m = withFile({ url: URL_A }, { content: { type: 'text', body: 'yes' }, reply_body: 'question?', reply_author_jid: CHAT } as Partial<Message>);
        const { heard, $ } = await row(m, {}, true);
        $('button.quote').click();
        expect(heard).toEqual(['toggle-select']);
    });

    it('by Enter or Space on a focused picture button picks the row once', async () => {
        const { heard, $ } = await row(photo(), {}, true);
        const b = $('.shot--waiting');
        for (const key of ['Enter', ' ']) {
            const down = new KeyboardEvent('keydown', { key, bubbles: true, composed: true, cancelable: true });
            b.dispatchEvent(down);
            expect(down.defaultPrevented).toBe(true);
        }
        b.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, composed: true }));
        expect(heard).toEqual(['toggle-select', 'toggle-select']);
    });
});

describe('outside selection mode', () => {
    it('a tap on a picture still opens the viewer and picks nothing', async () => {
        const { heard, $ } = await row(photo(), { [URL_A]: done });
        $('img.shot').click();
        expect(heard).toEqual(['open-attachment']);
    });

    it('a file card still downloads and Enter is left to the button', async () => {
        const file = withFile({ url: 'https://x/b.pdf', type: 'file', name: 'b.pdf', mime: 'application/pdf', size: 10 });
        const { heard, $ } = await row(file);
        const down = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, composed: true, cancelable: true });
        $('.attachment button.link').dispatchEvent(down);
        expect(down.defaultPrevented).toBe(false);
        $('.attachment button.link').click();
        expect(heard).toEqual(['load-attachment']);
    });
});
