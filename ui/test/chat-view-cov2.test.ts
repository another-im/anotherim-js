// @vitest-environment happy-dom
import { keyOf, replyArgs } from '../src/protocol/message-key.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import { HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import { drafts } from '../src/state/drafts.js';
import { selection } from '../src/state/selection.js';
import { threads } from '../src/state/threads.js';
import type { AimComposer } from '../src/views/composer.js';
import { ACC, MIRA, PAVEL, ROOM, chatPage, message, quietNetwork, settle } from './views1-cov-chat-helpers.js';

/*
 * The open chat page (views/chat-view.ts), continued: the selection bar's
 * last verbs, a forward's way back to its original, the arrow and a send
 * off the newest page, Ctrl+Up at the oldest row held, the caption
 * banner, the sticker picker, the thread pane's files, and the "New
 * messages" divider placed by libtacky's read point.
 */

let loud: () => void = () => {};
beforeEach(() => {
    // Pictures and stickers are fetched by the page: nothing leaves the test.
    loud = quietNetwork();
});

afterEach(() => {
    loud();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

const button = (root: ShadowRoot, title: string) => root.querySelector<HTMLButtonElement>(`header button[title="${title}"]`);

describe('the selection bar', () => {
    it('sends a message the encryption refused in the clear, picked alone, once asked: from the feed\'s menu, not the bar', async () => {
        const p = await chatPage();
        const m = message(ACC, { id: 'r-refused', is_outgoing: true, server_status: 'failed', encryption: 'omemo', fail_reason: 'encrypt' });
        await p.arrive(PAVEL, m);
        const pick = async () => {
            selection(p.store).toggle(p.view.messages.find((x) => x.timestamp === m.timestamp)!);
            await p.view.updateComplete;
            // The bar keeps to Forward, Copy and Delete (the owner, 2026-12-07).
            expect(button(p.root, 'Send without encryption…')).toBeNull();
            const e = new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true, clientX: 70, clientY: 80 });
            e.preventDefault();
            p.root.querySelector('.scroll')!.dispatchEvent(e);
            p.store.ui.state.menu!.items.find((i) => i.label === 'Send without encryption…')!.run();
        };
        // No: nothing goes out.
        await pick();
        let d = p.store.ui.state.dialog;
        expect(d).toMatchObject({ type: 'confirm', title: 'Send without encryption?', danger: true });
        d!.resolve(false as never);
        await settle();
        expect(p.transport.calls('message', 'resend')).toEqual([]);
        // Yes: in the clear.
        await pick();
        d = p.store.ui.state.dialog;
        d!.resolve(true as never);
        await settle();
        expect(p.transport.calls('message', 'resend').at(-1)).toEqual({ acc: ACC, chat: PAVEL, id: 'r-refused', plaintext: 1 });
        await p.done();
    });

    it('forwards what is picked, oldest first, and clears the pick', async () => {
        const p = await chatPage();
        const [a, b] = HISTORY[PAVEL]!.filter((m) => !m.retracted && m.content?.type === 'text');
        selection(p.store).toggle(b!);
        selection(p.store).toggle(a!);
        await p.view.updateComplete;
        button(p.root, 'Forward…')!.click();
        const sheet = p.store.ui.state.sheets.at(-1)!;
        expect(sheet.kind).toBe('forward');
        // Picked by their ids, oldest first.
        const keys = [a!, b!].sort((x, y) => x.timestamp - y.timestamp).map((m) => m.id!);
        expect(sheet.props).toMatchObject({ acc: ACC, chat: PAVEL, messageKey: keys[0], keys });
        expect(selection(p.store).count).toBe(0);
        await p.done();
    });
});

describe("a forward's way back", () => {
    it('opens the chat the original is in and lands on it; in this chat it only lands', async () => {
        const p = await chatPage();
        const goto = vi.spyOn(p.store.history, 'gotoTimestamp');
        p.fromFeed('goto-forwarded', { chat: PAVEL, ts: 123 });
        await settle();
        expect(p.store.state.openChat).toBe(PAVEL);
        expect(goto).toHaveBeenLastCalledWith(123, 'local');
        p.fromFeed('goto-forwarded', { chat: MIRA, ts: 456 });
        await settle(40);
        expect(p.store.state.openChat).toBe(MIRA);
        expect(goto).toHaveBeenLastCalledWith(456, 'local');
        await p.done();
    });
});

describe('off the newest page', () => {
    /** The room opened, then a jump far back: the window no longer holds the newest row. */
    async function farBack() {
        const p = await chatPage({ jid: ROOM, rowPx: 50, viewPx: 300 });
        // An archive of its own (the server's): the slice around the hit, not reaching the newest row.
        const oldest = Math.min(...p.view.messages.map((m) => m.timestamp));
        const slice = [5, 4, 3, 2, 1].map((k) => ({ ...message(`${ROOM}/reed`), timestamp: oldest - k * 60_000_000 }));
        vi.spyOn(p.store.api, 'messageGoto').mockResolvedValue({ anchor: slice[0]!.timestamp, messages: slice } as never);
        p.store.history.gotoTimestamp(slice[0]!.timestamp, 'remote');
        await settle(40);
        await p.view.updateComplete;
        expect(p.store.history.state.atTail).toBe(false);
        return p;
    }

    it('the arrow brings the newest page back', async () => {
        const p = await farBack();
        const reset = vi.spyOn(p.store.history, 'resetToBottom');
        const latest = p.root.querySelector<HTMLButtonElement>('button.latest')!;
        expect(latest.getAttribute('aria-label')).toBe('Jump to the latest message');
        latest.click();
        expect(reset).toHaveBeenCalledTimes(1);
        await p.done();
    });

    it('a message sent from here brings the newest page back too', async () => {
        const p = await farBack();
        const reset = vi.spyOn(p.store.history, 'resetToBottom');
        p.store.send('back to the present');
        await settle();
        expect(reset).toHaveBeenCalled();
        await p.done();
    });
});

describe('Ctrl+Up for a reply', () => {
    const step = (composer: AimComposer, older: boolean) => {
        const e = new CustomEvent('reply-step', { detail: { older }, bubbles: true, composed: true, cancelable: true });
        composer.dispatchEvent(e);
        return e;
    };

    it('asks for the older page at the oldest row held, and scrolls a row off screen into view', async () => {
        const p = await chatPage({ jid: '', rowPx: 50, viewPx: 300 });
        // The first page lands; an older one is still on its way, so the archive is not known to be dry.
        const history = p.store.api.messageHistory.bind(p.store.api);
        vi.spyOn(p.store.api, 'messageHistory').mockImplementation((acc, chat, opts) =>
            opts?.before ? new Promise(() => {}) : history(acc, chat, opts),
        );
        await p.open(ROOM);
        expect(p.store.history.state.olderExhausted).toBe(false);
        const composer = p.root.querySelector<AimComposer>('aim-composer')!;
        const older = vi.spyOn(p.store.history, 'loadOlder');
        const first = p.view.messages.find((m) => !m.retracted && m.content?.type === 'text')!;
        drafts(p.store).replyTo(ACC, ROOM, first);
        await p.view.updateComplete;
        expect(step(composer, true).defaultPrevented).toBe(true);
        expect(older).toHaveBeenCalledTimes(1);
        expect(drafts(p.store).get(ACC, ROOM).reply?.key).toBe(keyOf(first));

        // From the newest, one older: the row is brought into view, which moves the feed.
        drafts(p.store).cancelReply(ACC, ROOM);
        const was = HTMLElement.prototype.scrollIntoView;
        const into: string[] = [];
        HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
            into.push(this.dataset.key ?? '');
            p.scroller().scrollTop = 0;
        };
        // Held at the bottom first.
        p.scroller().scrollTop = 1e9;
        p.scroller().dispatchEvent(new Event('scroll'));
        await settle();
        expect(p.scrollTop()).toBeGreaterThan(0);
        try {
            step(composer, true);
            step(composer, true);
            await settle();
            await p.view.updateComplete;
            await settle();
            const picked = drafts(p.store).get(ACC, ROOM).reply!.key;
            expect(into).toContain(picked);
            expect(p.scrollTop()).toBe(0);
            // Let go of the bottom: the arrow is up.
            expect(p.root.querySelector('button.latest')).not.toBeNull();
        } finally {
            HTMLElement.prototype.scrollIntoView = was;
        }
        await p.done();
    });
});

describe('the caption banner', () => {
    it('says Editing caption for a file with one, and Adding a caption for one without', async () => {
        const p = await chatPage();
        const file = (caption: string): Message =>
            message(ACC, {
                is_outgoing: true,
                server_status: '',
                content: { type: 'media', caption, attachments: [attachment({ type: 'image', name: 'a.png', mime: 'image/png', url: 'https://f.example/a.png' })] },
            });
        const withWords = file('the pond');
        const bare = file('');
        await p.arrive(PAVEL, withWords);
        await p.arrive(PAVEL, bare);
        const composer = p.root.querySelector<AimComposer & { banner: { title: string } | null }>('aim-composer')!;
        drafts(p.store).edit(ACC, PAVEL, p.view.messages.find((m) => m.timestamp === withWords.timestamp)!);
        await p.view.updateComplete;
        expect(composer.banner!.title).toBe('Editing caption');
        drafts(p.store).cancelEdit(ACC, PAVEL);
        drafts(p.store).edit(ACC, PAVEL, p.view.messages.find((m) => m.timestamp === bare.timestamp)!);
        await p.view.updateComplete;
        expect(composer.banner!.title).toBe('Adding a caption');
        await p.done();
    });
});

describe('the Media button', () => {
    it('opens the Media sheet over the field on a wide window, closes it again, and on a press outside', async () => {
        const p = await chatPage();
        const composer = p.root.querySelector<AimComposer>('aim-composer')!;
        const picker = () => composer.querySelector('aim-media-sheet');
        composer.dispatchEvent(new CustomEvent('media', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        expect(picker()).not.toBeNull();
        // The same button again puts it away.
        composer.dispatchEvent(new CustomEvent('media', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        expect(picker()).toBeNull();
        composer.dispatchEvent(new CustomEvent('media', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        await settle();
        // A press on the picker keeps it; a press with a menu up keeps it; one elsewhere closes it.
        picker()!.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        expect(picker()).not.toBeNull();
        p.store.ui.menu({ x: 0, y: 0, items: [{ label: 'x', run: () => {} }] });
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        expect(picker()).not.toBeNull();
        p.store.ui.closeMenu();
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        expect(picker()).toBeNull();
        // Its own dismiss closes it too.
        composer.dispatchEvent(new CustomEvent('media', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        picker()!.dispatchEvent(new CustomEvent('dismiss'));
        await p.view.updateComplete;
        expect(picker()).toBeNull();
        await p.done();
    });

    it('opens the media sheet on a phone', async () => {
        const p = await chatPage();
        vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
        const composer = p.root.querySelector<AimComposer>('aim-composer')!;
        composer.dispatchEvent(new CustomEvent('media', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        expect(composer.querySelector('aim-media-sheet')).toBeNull();
        expect(p.store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'media', props: { acc: ACC, jid: PAVEL } });
        await p.done();
    });

    it('in a room, sends a tapped sticker as the reply waiting over the composer and draws the answer with its quote (the user, 2026-11-18)', async () => {
        const p = await chatPage({ jid: ROOM });
        const target = p.view.messages.find((m) => !m.is_outgoing && !m.retracted && m.content?.type === 'text' && m.server_id === 'sid-tcl9')!;
        drafts(p.store).replyTo(ACC, ROOM, target);
        const composer = p.root.querySelector<AimComposer>('aim-composer')!;
        // 0.9: the sticker picker is the Media sheet's Stickers tab.
        composer.dispatchEvent(new CustomEvent('media', { bubbles: true, composed: true }));
        await p.view.updateComplete;
        await settle(50);
        const sheet = composer.querySelector('aim-media-sheet')! as HTMLElement & { updateComplete: Promise<unknown> };
        await sheet.updateComplete;
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('.bar [role="tab"][data-tab="stickers"]')!.click();
        await sheet.updateComplete;
        await settle(50);
        const picker = sheet.shadowRoot!.querySelector('aim-sticker-picker')!;
        await (picker as unknown as { updateComplete: Promise<unknown> }).updateComplete;
        picker.shadowRoot!.querySelector<HTMLButtonElement>('.grid button')!.click();
        await settle(50);
        const sent = p.transport.calls('stickers', 'send').at(-1)!;
        expect(sent).toMatchObject({ acc: ACC, jid: ROOM, ...replyArgs(keyOf(target)) });
        expect(drafts(p.store).get(ACC, ROOM).reply).toBeNull();
        // The row libtacky stores for it in the room (its reply resolved by
        // the room's stanza-id) draws the quote above the picture.
        const row = message(`${ROOM}/ann`, {
            is_outgoing: true,
            nick: 'ann',
            sticker: true,
            sticker_pack: 'mine',
            reply_to_ts: target.timestamp,
            reply_to_id: keyOf(target),
            reply_id: 'sid-tcl9',
            reply_to: `${ROOM}/reed`,
            reply_author_jid: `${ROOM}/reed`,
            reply_body: 'Anyone got Tcl 9 running under Emscripten yet?',
            content: { type: 'media', caption: 'lily', attachments: [attachment({ url: 'https://f.example/lily.png', type: 'image', name: 'sticker.png', mime: 'image/png', width: 96, height: 96 })] },
        });
        await p.arrive(ROOM, row);
        const drawn = p.rowOf(row.timestamp).shadowRoot!;
        expect(drawn.querySelector('.bubble--sticker')).not.toBeNull();
        expect(drawn.querySelector('.bubble--sticker .quote .what')!.textContent).toBe('Anyone got Tcl 9 running under Emscripten yet?');
        await p.done();
    });
});

describe("the thread pane's files", () => {
    it('saves a file the pane asks to save, and asks Open or Save for one it cannot show', async () => {
        const p = await chatPage({ jid: ROOM });
        const root = HISTORY[ROOM]!.find((m) => m.server_id === 'sid-tcl9')!;
        await threads(p.store).open(root);
        await settle();
        await p.view.updateComplete;
        const pane = p.root.querySelector('aim-thread-pane')!;
        expect(pane).not.toBeNull();
        const save = vi.spyOn(p.store, 'saveAttachment').mockResolvedValue('');
        pane.dispatchEvent(new CustomEvent('save-attachment', { detail: { url: 'https://f.example/a.pdf', name: 'a.pdf' } }));
        await settle();
        expect(save).toHaveBeenCalledWith('https://f.example/a.pdf', 'a.pdf', '');
        const choose = vi.spyOn(p.store.ui, 'choose').mockResolvedValue('cancel' as never);
        pane.dispatchEvent(new CustomEvent('choose-attachment', { detail: { url: 'https://f.example/b.odt', name: 'b.odt', mime: '' } }));
        await settle();
        expect(choose).toHaveBeenCalledWith(expect.objectContaining({ title: 'b.odt' }));
        expect(save).toHaveBeenCalledTimes(1);
        await p.done();
    });
});

describe('the "New messages" divider by the read point', () => {
    const sorted = () => [...HISTORY[ROOM]!].sort((a, b) => a.timestamp - b.timestamp);

    async function opened(readPoint: number, unread: number) {
        const p = await chatPage({ jid: '', readPoint, rowPx: 200, viewPx: 300 });
        const chat = p.store.state.chats.find((c) => c.jid === ROOM)!;
        p.transport.event('chatlist', 'Item', { acc: ACC, item: { ...chat, unread } as unknown as JsonValue });
        await settle();
        return p;
    }

    it('pages back until the window reaches a read point older than its first page', async () => {
        const all = sorted().filter((m) => !m.is_outgoing && m.content?.type !== 'call' && !m.unreadable && !m.retracted);
        const read = all[10]!.timestamp;
        const p = await opened(read, all.length - 11);
        const older = vi.spyOn(p.store.history, 'loadOlder');
        await p.open(ROOM);
        await settle(60);
        await p.view.updateComplete;
        expect(older).toHaveBeenCalled();
        expect(p.view.messages[0]!.timestamp).toBeLessThanOrEqual(read);
        const mark = p.root.querySelector<HTMLElement>('.newmark')!;
        expect(Number((mark.nextElementSibling as HTMLElement).dataset.ts)).toBe(all[11]!.timestamp);
        await p.done();
    });

    it('draws none when nothing counted is past the read point', async () => {
        const newest = sorted().at(-1)!.timestamp;
        const p = await opened(newest, 2);
        await p.open(ROOM);
        await settle(40);
        await p.view.updateComplete;
        expect(p.root.querySelector('.newmark')).toBeNull();
        await p.done();
    });
});

describe('our own row, sent to a device nobody decided about', () => {
    /** The trust lists libtacky answers: `theirs` for the chat, only trusted keys of our own. */
    async function withLists(jid: string, theirs: (jid: string) => unknown[] | null) {
        const p = await chatPage({ jid: '' });
        const list = p.store.api.omemoTrustList.bind(p.store.api);
        vi.spyOn(p.store.api, 'omemoTrustList').mockImplementation(async (acc, j) => {
            const mine = theirs(j);
            if (mine) return mine as never;
            if (j === ACC) return (await list(acc, j)).filter((d) => d.trust === 'trusted' || !d.active);
            return list(acc, j);
        });
        await p.open(jid);
        await settle(40);
        await p.view.updateComplete;
        const own = p.view.messages.find((m) => m.is_outgoing && m.encryption === 'omemo')!;
        return { p, row: p.rowOf(own.timestamp) as HTMLElement & { weakDevices: string } };
    }
    const gajim = (jid?: string) => ({ device: 4242, active: true, trust: 'undecided', fingerprint: '05' + 'ab'.repeat(32), label: 'Gajim', last_active: 0, profiles: ['v2'], ...(jid ? { jid } : {}) });

    it("names a contact's device by its own name", async () => {
        const { p, row } = await withLists(PAVEL, (j) => (j === PAVEL ? [gajim()] : null));
        expect(row.weakDevices).toBe('Gajim');
        await p.done();
    });

    it("names a room member's device after the member", async () => {
        const { p, row } = await withLists(ROOM, (j) => (j === ROOM ? [gajim('reed@example.net')] : null));
        expect(row.weakDevices).toMatch(/^.+: Gajim$/);
        expect(row.weakDevices).not.toContain('(you)');
        await p.done();
    });
});

describe('the "@" of a room\'s unread mentions (the user, 2026-11-30)', () => {
    it('stands over the feed with how many, goes to them one by one, and its menu marks them read', async () => {
        // The counts go on the store's chat entry, so the page's redraws from the store keep them.
        let counts = {};
        const p = await chatPage({ jid: ROOM, chat: (c) => ({ ...c, ...counts }) });
        expect(p.root.querySelector('button.mentions')).toBeNull();
        counts = { unread: 3, unread_mentions: 2 };
        p.view.chat = { ...p.view.chat!, ...counts };
        await p.view.updateComplete;
        const at = p.root.querySelector<HTMLButtonElement>('button.mentions')!;
        expect(at.querySelector('.badge')!.textContent).toBe('2');
        const rows = [10, 20, 30].map((ts, i) => ({ ...message(`${ROOM}/reed`), id: `u${ts}`, timestamp: ts, mentions_me: i !== 1 }));
        vi.spyOn(p.store.api, 'messageGoto').mockResolvedValue({ anchor: 0, messages: rows } as never);
        const goto = vi.spyOn(p.store.history, 'gotoTimestamp').mockImplementation(() => undefined);
        at.click();
        await vi.waitFor(() => expect(goto).toHaveBeenLastCalledWith(10));
        at.click();
        await vi.waitFor(() => expect(goto).toHaveBeenLastCalledWith(30));
        const read = vi.spyOn(p.store.api, 'chatMarkRead').mockImplementation(() => undefined);
        // The page draws its chat from the store again meanwhile: the counts said once more.
        p.view.chat = { ...p.view.chat!, unread: 3, unread_mentions: 2 };
        await p.view.updateComplete;
        p.root.querySelector<HTMLButtonElement>('button.mentions')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
        const item = p.store.ui.state.menu!.items.find((i) => i.label === 'Mark all mentions as read')!;
        item.run!();
        await vi.waitFor(() => expect(read).toHaveBeenCalledWith(ACC, ROOM, 'u30'));
        await p.done();
    });
});
