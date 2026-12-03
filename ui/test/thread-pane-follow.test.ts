// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { keyOf } from '../src/protocol/message-key.js';
import type { Message } from '../src/protocol/model.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { threads } from '../src/state/threads.js';
import { FeedFollow } from '../src/views/feed-follow.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import '../src/views/thread-pane.js';
import { rig, tick, until } from './views2-cov-helpers.js';

/*
 * The owner, 2026-12-03: "the thread needs all the same rules as a normal
 * chat" -- after a send the pane did not go to the new row. The pane's feed
 * now follows the timeline's rules (feed-follow.ts, the timeline's own
 * arrow and counting): held to the newest row, a reply arriving while up
 * in it counted on the arrow and the viewport left alone, our own send
 * taking it down, the "New messages" divider past the chat's read point,
 * an older page landing above keeping the top row in place.
 *
 * happy-dom lays nothing out: the pane's scroller gets a geometry of its
 * own, ROW pixels a row in a viewport of VIEW.
 */

const MIRA = 'mira@example.org';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
const IN_THREAD = HISTORY[MIRA]!.filter((m) => m.thread === 'oid-mallard');
const ROW = 200;
const VIEW = 300;

afterEach(() => {
    document.body.innerHTML = '';
});

Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
        if (!this.matches('[data-key], .newmark') || !this.parentElement) return 0;
        let n = 0;
        for (let e = this.previousElementSibling; e; e = e.previousElementSibling) if (e.matches('[data-key]')) n++;
        return n * ROW;
    },
});

/** A scroller laid out as a browser would: ROW a row, VIEW the viewport, scrollTop clamped. */
function geometry(el: HTMLElement, extra = () => 0) {
    const height = () => el.querySelectorAll('[data-key]').length * ROW + extra();
    let top = Math.max(0, height() - VIEW);
    Object.defineProperty(el, 'scrollHeight', { get: height, configurable: true });
    Object.defineProperty(el, 'clientHeight', { get: () => VIEW, configurable: true });
    Object.defineProperty(el, 'scrollTop', {
        get: () => top,
        set: (v: number) => {
            top = Math.max(0, Math.min(v, height() - VIEW));
        },
        configurable: true,
    });
}

async function paneOn(readTs = 0) {
    const r = await rig();
    if (readTs) r.answer('message', 'own_read', () => ({ timestamp: readTs, unread: 1 }));
    r.store.settings.set(USE_THREADS, '1');
    await r.store.openChat(MIRA);
    const th = threads(r.store);
    await th.open(ROOT);
    await until(() => th.history.state.messages.length === IN_THREAD.length);
    const pane = document.createElement('aim-thread-pane') as AimThreadPane;
    pane.store = r.store;
    document.body.append(pane);
    await pane.updateComplete;
    const el = pane.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    geometry(el);
    el.scrollTop = el.scrollHeight;
    el.dispatchEvent(new Event('scroll'));
    await tick(10);
    await pane.updateComplete;
    const latest = () => pane.shadowRoot!.querySelector<HTMLButtonElement>('.latest');
    const atBottom = () => el.scrollHeight - el.scrollTop - el.clientHeight < 10;
    const up = async () => {
        el.scrollTop = 0;
        // Not so far up the mock is asked for older rows; the event as the browser sends it.
        el.dispatchEvent(new Event('scroll'));
        await tick(5);
        await pane.updateComplete;
    };
    const arrive = async (body: string) => {
        r.backend.notify('mock', 'threadReply', { jid: MIRA, thread: 'oid-mallard', body });
        await until(() => th.history.state.messages.some((m) => m.content?.type === 'text' && m.content.body === body));
        await pane.updateComplete;
        await tick(5);
        await pane.updateComplete;
    };
    return { r, th, pane, el, latest, atBottom, up, arrive };
}

describe("the thread pane's feed follows as the timeline does", () => {
    it('held at the newest row, a reply arriving takes it down, no arrow', async () => {
        const p = await paneOn();
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.arrive('one more');
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.r.stop();
    });

    it('up in the thread: the viewport stays, the reply counts on the arrow, the arrow goes down', async () => {
        const p = await paneOn();
        await p.up();
        expect(p.latest()).not.toBeNull();
        expect(p.latest()!.getAttribute('aria-label')).toBe('Jump to the latest message');
        await p.arrive('while you were up');
        expect(p.el.scrollTop).toBe(0);
        expect(p.latest()!.querySelector('.badge')!.textContent).toBe('1');
        p.latest()!.click();
        await p.pane.updateComplete;
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.r.stop();
    });

    it('our own send goes down to it, wherever the reader was', async () => {
        const p = await paneOn();
        await p.up();
        p.th.setText('mine');
        p.pane.shadowRoot!.querySelector('aim-composer')!.dispatchEvent(new CustomEvent('compose', { detail: { mentions: [] }, bubbles: true, composed: true }));
        await until(() => p.th.history.state.messages.some((m) => m.content?.type === 'text' && m.content.body === 'mine'));
        await p.pane.updateComplete;
        await tick(5);
        expect(p.atBottom()).toBe(true);
        expect(p.latest()).toBeNull();
        await p.r.stop();
    });

    it('the "New messages" divider stands over the first reply past the read point, and the pane opens on it', async () => {
        const theirs = IN_THREAD.find((m) => !m.is_outgoing)!;
        const p = await paneOn(theirs.timestamp - 1);
        await until(() => !!p.pane.shadowRoot!.querySelector('.newmark'));
        const mark = p.pane.shadowRoot!.querySelector('.newmark')!;
        expect(mark.textContent!.trim()).toBe('New messages');
        expect((mark.nextElementSibling as HTMLElement & { message?: Message }).message?.timestamp).toBe(theirs.timestamp);
        await p.r.stop();
    });

    it('in a muted chat the arrow\'s count is grey', async () => {
        const p = await paneOn();
        const chat = p.r.store.state.chats.find((c) => c.jid === MIRA)!;
        chat.muted = 1;
        await p.up();
        await p.arrive('quietly');
        expect(p.latest()!.querySelector('.badge')!.classList.contains('badge--muted')).toBe(true);
        await p.r.stop();
    });
});

describe('FeedFollow', () => {
    it('keeps the row at the top where it was when an older page lands above', () => {
        const host = { addController() {}, removeController() {}, requestUpdate() {}, updateComplete: Promise.resolve(true) };
        const el = document.createElement('div');
        document.body.append(el);
        const row = (ts: number) => ({ timestamp: ts, is_outgoing: false, id: `m${ts}` }) as unknown as Message;
        let rows: Message[] = [10, 11, 12, 13].map(row);
        const draw = () => {
            el.innerHTML = rows.map((m) => `<div data-key="${keyOf(m)}" data-ts="${m.timestamp}"></div>`).join('');
        };
        draw();
        geometry(el);
        const f = new FeedFollow(host, { scroller: () => el, rows: () => rows, atTail: () => true, loadOlder: () => {} });
        f.hostUpdate();
        f.hostUpdated();
        // Up by hand: row 11 at the top, 50 px into it.
        el.scrollTop = 250;
        f.onScroll();
        f.hostUpdate();
        rows = [7, 8, 9, ...[10, 11, 12, 13]].map((x) => (typeof x === 'number' ? row(x) : x));
        draw();
        f.hostUpdated();
        // Three rows came in above: the same row, the same 50 px into it.
        expect(el.scrollTop).toBe(250 + 3 * ROW);
        expect(f.unseen).toBe(0);
    });
});
