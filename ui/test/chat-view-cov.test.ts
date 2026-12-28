// @vitest-environment happy-dom
import { mockId } from '../src/protocol/mock/ids.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { selection } from '../src/state/selection.js';
import { hiddenSenders } from '../src/state/hidden-senders.js';
import { mentionAsks } from '../src/state/mentions.js';
import { drafts } from '../src/state/drafts.js';
import type { AimComposer } from '../src/views/composer.js';
import { ACC, MIRA, PAVEL, ROOM, chatPage, message, quietNetwork, settle } from './views1-cov-chat-helpers.js';

/*
 * The open chat page (views/chat-view.ts), the parts the other chat-view
 * tests leave: what the rows ask of it (a pick, a card's action, a
 * reaction, a file to save or open), a Telegram secret chat's page, a
 * network's own line, a member's Mention, a file dragged over and dropped,
 * the window left and come back to, and the card about plain text when the
 * browser keeps nothing.
 */

let loud: () => void = () => {};
beforeEach(() => {
    loud = quietNetwork();
});

afterEach(() => {
    loud();
    document.body.replaceChildren();
    vi.useRealTimers();
    localStorage.clear();
});

describe('what the rows ask of the page', () => {
    it('picks a row on toggle-select, and puts it back on a second', async () => {
        const p = await chatPage();
        const m = HISTORY[PAVEL]![0]!;
        p.fromFeed('toggle-select', { key: mockId(m.timestamp) });
        expect(selection(p.store).has(mockId(m.timestamp))).toBe(true);
        p.fromFeed('toggle-select', { key: mockId(m.timestamp) });
        expect(selection(p.store).has(mockId(m.timestamp))).toBe(false);
        // A row the window does not hold picks nothing.
        p.fromFeed('toggle-select', { key: '@1' });
        expect(selection(p.store).count).toBe(0);
        await p.done();
    });

    it("carries a card's action out, and says a poll with no id cannot be voted in yet", async () => {
        const p = await chatPage();
        const toast = vi.spyOn(p.store.ui, 'toast');
        const m = HISTORY[PAVEL]![0]!;
        p.fromFeed('card-action', { key: mockId(m.timestamp), action: 'vote', choices: ['a'] });
        await settle();
        expect(toast).toHaveBeenCalledWith('This poll cannot be voted in yet');
        toast.mockClear();
        p.fromFeed('card-action', { key: '@1', action: 'vote', choices: ['a'] });
        await settle();
        expect(toast).not.toHaveBeenCalled();
        await p.done();
    });

    it('sends a reaction a row asks for', async () => {
        const p = await chatPage();
        const m = HISTORY[PAVEL]![0]!;
        p.fromFeed('react', { key: mockId(m.timestamp), emoji: '👍' });
        await settle();
        expect(p.transport.calls('message', 'react')).toEqual([{ acc: ACC, chat: PAVEL, id: mockId(m.timestamp), emoji: '👍' }]);
        await p.done();
    });

    it('saves a file a row asks to save, and asks Open or Save for one it cannot show', async () => {
        const p = await chatPage();
        const save = vi.spyOn(p.store, 'saveAttachment').mockResolvedValue('/home/ann/Downloads/a.pdf');
        const toast = vi.spyOn(p.store.ui, 'toast');
        p.fromFeed('save-attachment', { url: 'https://files.example.org/a.pdf', name: 'a.pdf' });
        await settle();
        expect(save).toHaveBeenCalledWith('https://files.example.org/a.pdf', 'a.pdf', '');
        expect(toast).toHaveBeenCalledWith('Saved to /home/ann/Downloads/a.pdf.', 5000);
        const choose = vi.spyOn(p.store.ui, 'choose').mockResolvedValue('alternate' as never);
        p.fromFeed('choose-attachment', { url: 'https://files.example.org/b.odt', name: 'b.odt', mime: 'application/vnd.oasis.opendocument.text' });
        await settle();
        expect(choose).toHaveBeenCalledWith(expect.objectContaining({ title: 'b.odt', confirm: 'Open', alternate: 'Save…' }));
        expect(save).toHaveBeenLastCalledWith('https://files.example.org/b.odt', 'b.odt', 'application/vnd.oasis.opendocument.text');
        await p.done();
    });
});

describe('a Telegram secret chat', () => {
    it('has the secret chat bar and line, and refuses a reaction', async () => {
        const p = await chatPage({ chat: (c) => (c.jid === PAVEL ? { ...c, kind: 'mtproto', mtproto_state: 'ready' } : c) });
        expect(p.root.querySelector('aim-e2e-bar')).not.toBeNull();
        expect(p.root.querySelector('aim-request-bar')).toBeNull();
        expect(p.root.querySelector('header .secret-line')!.textContent!.trim()).toBe('Telegram secret chat');
        const toast = vi.spyOn(p.store.ui, 'toast');
        p.fromFeed('react', { key: mockId(HISTORY[PAVEL]![0]!.timestamp), emoji: '👍' });
        expect(toast).toHaveBeenCalledTimes(1);
        expect(p.transport.calls('message', 'react')).toEqual([]);
        await p.done();
    });
});

describe("a network's own line", () => {
    it('draws a service message as a centred line naming who did it', async () => {
        const p = await chatPage();
        const m = message(PAVEL, { content: { type: 'service', body: 'pinned a message', actor: PAVEL } as never });
        await p.arrive(PAVEL, m);
        const row = p.root.querySelector<HTMLElement & { actor: string; own: boolean }>(`aim-service-row[data-ts="${m.timestamp}"]`)!;
        expect(row).not.toBeNull();
        expect(row.actor).toBe(p.view.chat!.name);
        expect(row.own).toBe(false);
        // Our own, from another device: own, by our name.
        const mine = message(ACC, { content: { type: 'service', body: 'set a timer' } as never, from_jid: `${ACC}/phone` });
        await p.arrive(PAVEL, mine);
        const own = p.root.querySelector<HTMLElement & { actor: string; own: boolean }>(`aim-service-row[data-ts="${mine.timestamp}"]`)!;
        expect(own.own).toBe(true);
        await p.done();
    });

    const said = async (p: Awaited<ReturnType<typeof chatPage>>, jid: string, who: Record<string, unknown>) => {
        const m = message('', { content: { type: 'webxdc_info', app_id: 'a', body: 'Move made', href: '', ...who } as never, from_jid: '' });
        await p.arrive(jid, m);
        return p.root.querySelector(`aim-service-row[data-ts="${m.timestamp}"]`)?.shadowRoot!.querySelector('.what')!.textContent;
    };

    it("leads an app's line with who sent it: the contact by name, us, nobody on a row of before", async () => {
        const p = await chatPage();
        const name = p.view.chat!.name;
        expect(name).toBeTruthy();
        expect(await said(p, PAVEL, { own: false, jid: PAVEL, nick: '', occupant_id: '' })).toBe(`${name}: Move made`);
        expect(await said(p, PAVEL, { own: true, jid: ACC, nick: '', occupant_id: '' })).toBe('You: Move made');
        expect(await said(p, PAVEL, {})).toBe('Move made');
        await p.done();
    });

    it("leads an app's line in a room with the nick, and leaves out one of somebody hidden there", async () => {
        const p = await chatPage({ jid: ROOM });
        expect(await said(p, ROOM, { own: false, jid: '', nick: 'reed', occupant_id: 'occ-reed' })).toBe('reed: Move made');
        expect(await said(p, ROOM, { own: true, jid: '', nick: 'ann', occupant_id: 'occ-ann' })).toBe('You: Move made');
        await hiddenSenders(p.store).hide(ACC, ROOM, { occupantId: 'occ-reed', nick: 'reed' });
        expect(await said(p, ROOM, { own: false, jid: '', nick: 'reed', occupant_id: 'occ-reed' })).toBeUndefined();
        await p.done();
    });
});

describe("a member's Mention", () => {
    it("puts @Nick in the room's field with the caret, and leaves another room's ask alone", async () => {
        const p = await chatPage({ jid: ROOM });
        const composer = p.root.querySelector<AimComposer>('aim-composer')!;
        const mention = vi.spyOn(composer, 'mention');
        // The room's members come from the backend; a loaded machine can be slow to bring them.
        await vi.waitFor(() => expect(composer.mentionSource?.room).toBe(ROOM), { timeout: 5000, interval: 10 });
        mentionAsks(p.store).ask({ acc: ACC, room: 'other@conference.another.im', nick: 'reed' });
        await settle();
        expect(mention).not.toHaveBeenCalled();
        mentionAsks(p.store).ask({ acc: ACC, room: ROOM, nick: 'mira' });
        await settle();
        expect(mention).toHaveBeenCalledWith(expect.objectContaining({ room: ROOM, nick: 'mira' }));
        const area = composer.shadowRoot!.querySelector('textarea')!;
        expect(area.value).toBe('mira: ');
        // The chat's draft has it too, so the pane drawn again (a message in) keeps it in the field.
        p.view.requestUpdate();
        await p.view.updateComplete;
        await composer.updateComplete;
        expect(area.value).toBe('mira: ');
        await p.done();
    });

    it('takes no ask in a one-to-one chat', async () => {
        const p = await chatPage();
        const composer = p.root.querySelector<AimComposer>('aim-composer')!;
        const mention = vi.spyOn(composer, 'mention');
        mentionAsks(p.store).ask({ acc: ACC, room: PAVEL, nick: 'pavel' });
        await settle();
        expect(mention).not.toHaveBeenCalled();
        await p.done();
    });
});

describe('a file dragged onto the page', () => {
    function drag(type: string, types: string[], files: File[] = [], relatedTarget: EventTarget | null = null) {
        const e = new Event(type, { bubbles: true, cancelable: true, composed: true }) as DragEvent;
        Object.defineProperty(e, 'dataTransfer', { value: { types, files } });
        Object.defineProperty(e, 'relatedTarget', { value: relatedTarget });
        return e;
    }

    it('outlines the page while files are over it, and attaches what is dropped to the draft', async () => {
        const p = await chatPage();
        const text = drag('dragover', ['text/plain']);
        p.view.dispatchEvent(text);
        expect(text.defaultPrevented).toBe(false);
        expect(p.view.hasAttribute('dragging')).toBe(false);
        const over = drag('dragover', ['Files']);
        p.view.dispatchEvent(over);
        expect(over.defaultPrevented).toBe(true);
        expect(p.view.hasAttribute('dragging')).toBe(true);
        // Moving between its own children is not leaving.
        p.view.dispatchEvent(drag('dragleave', ['Files'], [], p.view));
        expect(p.view.hasAttribute('dragging')).toBe(true);
        p.view.dispatchEvent(drag('dragleave', ['Files'], [], document.body));
        expect(p.view.hasAttribute('dragging')).toBe(false);
        // An empty drop attaches nothing; a file goes into the draft.
        const empty = drag('drop', ['Files']);
        p.view.dispatchEvent(empty);
        expect(empty.defaultPrevented).toBe(false);
        const file = new File(['%PDF'], 'a.pdf', { type: 'application/pdf' });
        p.view.dispatchEvent(drag('dragover', ['Files']));
        const drop = drag('drop', ['Files'], [file]);
        p.view.dispatchEvent(drop);
        expect(drop.defaultPrevented).toBe(true);
        expect(p.view.hasAttribute('dragging')).toBe(false);
        await settle();
        await p.view.updateComplete;
        expect(drafts(p.store).get(ACC, PAVEL).tray.map((a) => a.name)).toEqual(['a.pdf']);
        await p.done();
    });

    it('drops the outline on a pointer move: the drag ended elsewhere', async () => {
        const p = await chatPage();
        p.view.dispatchEvent(drag('dragover', ['Files']));
        expect(p.view.hasAttribute('dragging')).toBe(true);
        p.view.dispatchEvent(new Event('pointermove'));
        expect(p.view.hasAttribute('dragging')).toBe(false);
        await p.done();
    });
});

describe('the window left and come back to', () => {
    it('puts the caret back where it was in the field, unless something else took the focus', async () => {
        const p = await chatPage();
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const composer = p.root.querySelector<AimComposer>('aim-composer')!;
        vi.spyOn(composer, 'hasCaret', 'get').mockReturnValue(true);
        vi.spyOn(composer, 'caretRange').mockReturnValue([2, 4]);
        const focusAt = vi.spyOn(composer, 'focusAt').mockImplementation(() => {});
        const area = composer.shadowRoot!.querySelector('textarea')!;
        window.dispatchEvent(new Event('blur'));
        // What WebKitGTK leaves on the way back: the page focused, nothing inside it.
        area.blur();
        vi.spyOn(composer, 'hasCaret', 'get').mockReturnValue(false);
        window.dispatchEvent(new Event('focus'));
        vi.runOnlyPendingTimers();
        expect(focusAt).toHaveBeenCalledWith([2, 4]);

        // Another field took the focus meanwhile: left there.
        focusAt.mockClear();
        vi.spyOn(composer, 'hasCaret', 'get').mockReturnValue(true);
        window.dispatchEvent(new Event('blur'));
        vi.spyOn(composer, 'hasCaret', 'get').mockReturnValue(false);
        const other = document.createElement('input');
        document.body.append(other);
        other.focus();
        window.dispatchEvent(new Event('focus'));
        vi.runOnlyPendingTimers();
        expect(focusAt).not.toHaveBeenCalled();
        other.remove();

        // A sheet up over the page keeps it.
        vi.spyOn(composer, 'hasCaret', 'get').mockReturnValue(true);
        window.dispatchEvent(new Event('blur'));
        vi.spyOn(composer, 'hasCaret', 'get').mockReturnValue(false);
        p.store.ui.open('about', {});
        window.dispatchEvent(new Event('focus'));
        vi.runOnlyPendingTimers();
        expect(focusAt).not.toHaveBeenCalled();

        // Left without the caret in the field: nothing to give back.
        p.store.ui.closeAll();
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
        vi.runOnlyPendingTimers();
        expect(focusAt).not.toHaveBeenCalled();
        vi.useRealTimers();
        await p.done();
    });

    it('puts a feed held to the bottom back at the bottom on coming back', async () => {
        const p = await chatPage({ rowPx: 100, viewPx: 300 });
        const s = p.scroller();
        s.scrollTop = 1e9;
        s.dispatchEvent(new Event('scroll'));
        await settle();
        // Rows grew while the page was hidden; the feed did not follow.
        s.scrollTop = 0;
        window.dispatchEvent(new Event('focus'));
        expect(s.scrollTop).toBe(s.scrollHeight - s.clientHeight);
        await p.done();
    });
});

describe("the idle time in the header", () => {
    it('is redrawn as the minutes go by', async () => {
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
        vi.setSystemTime(new Date('2026-10-26T10:00:00Z'));
        const idle = (Date.now() - 5 * 60_000) * 1000;
        const p = await chatPage({ jid: '' });
        const request = p.store.backend.request.bind(p.store.backend);
        vi.spyOn(p.store.backend, 'request').mockImplementation((m, f, a) => {
            if (m === 'presence' && f === 'resources') return Promise.resolve({ phone: { show: 'away', status: '', idle_since: idle } } as never);
            return request(m, f, a);
        });
        await p.open(MIRA);
        await settle();
        await p.view.updateComplete;
        const line = () => p.root.querySelector('header .presence')!.textContent!.replace(/\s+/g, ' ');
        const before = line();
        vi.setSystemTime(new Date('2026-10-26T11:30:00Z'));
        vi.advanceTimersByTime(60_000);
        await p.view.updateComplete;
        expect(line()).not.toBe(before);
        vi.useRealTimers();
        await p.done();
    });
});

describe('the card about plain text, with a browser that keeps nothing', () => {
    it('still shows and closes for the visit', async () => {
        const p = await chatPage();
        vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
            throw new Error('storage is off');
        });
        const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
            throw new Error('storage is off');
        });
        p.store.api.omemoSetEnabled(ACC, PAVEL, false);
        await settle();
        await p.view.updateComplete;
        const card = () => p.root.querySelector<HTMLElement>('.tops > .plain-card');
        expect(card()).not.toBeNull();
        card()!.querySelector<HTMLButtonElement>('.close')!.click();
        await p.view.updateComplete;
        // Nothing was kept, so nothing says it was closed: it stays.
        expect(set).toHaveBeenCalledWith('anotherim.plainNotice.closed', JSON.stringify([`${ACC} ${PAVEL}`]));
        expect(card()).not.toBeNull();
        await p.done();
    });
});
