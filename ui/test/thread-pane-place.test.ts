// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { LitElement } from 'lit';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import type { Message } from '../src/protocol/model.js';
import { USE_THREADS } from '../src/state/preferences.js';
import { threads } from '../src/state/threads.js';
import type { AimThreadPane } from '../src/views/thread-pane.js';
import '../src/views/thread-pane.js';
import { rig, tick, until } from './views2-cov-helpers.js';

/*
 * Where the thread pane puts its feed: on the "New messages" divider when
 * more is new than the viewport holds (#207), and on the message a reply's
 * quote names when it is tapped (#205), held in the window or read from
 * the archive.
 *
 * happy-dom lays nothing out. The pane's scroller gets a geometry of its
 * own -- ROW pixels a row in a viewport of VIEW -- in which a row has its
 * height only once it has drawn itself, as in a browser: an empty
 * `aim-message-row` before its first update is no height at all.
 */

const MIRA = 'mira@example.org';
const ROOT = HISTORY[MIRA]!.find((m) => m.own_id === 'oid-mallard')!;
const TEMPLATE = HISTORY[MIRA]!.find((m) => m.thread === 'oid-mallard' && !m.is_outgoing)!;
const ROW = 200;
const VIEW = 300;
const T0 = ROOT.timestamp + 1000;

/** Twelve replies in the thread, the newest answering the second. */
const ROWS: Message[] = Array.from({ length: 12 }, (_, i) => ({
    ...TEMPLATE,
    id: `t-${i}`,
    timestamp: T0 + i * 1000,
    own_id: `oid-t-${i}`,
    origin_id: `oid-t-${i}`,
    server_id: '',
    content: { type: 'text', body: `reply ${i}` },
    ...(i === 11 ? { reply_id: 'oid-t-1', reply_to_ts: T0 + 1000, reply_body: 'reply 1' } : {}),
})) as Message[];

afterEach(() => {
    document.body.innerHTML = '';
});

const drawn = (e: Element) => e.matches('[data-key]') && (e as LitElement).hasUpdated;
const isFeed = (e: Element) => e.classList.contains('scroll');
const tops = new WeakMap<Element, number>();
const contentOf = (el: Element) => [...el.children].filter(drawn).length * ROW;

Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
    configurable: true,
    get(this: HTMLElement) {
        if (!this.matches('[data-key], .newmark') || !this.parentElement) return 0;
        let n = 0;
        for (let e = this.previousElementSibling; e; e = e.previousElementSibling) if (drawn(e)) n++;
        return n * ROW;
    },
});
Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
    configurable: true,
    get(this: HTMLElement) {
        return isFeed(this) ? Math.max(VIEW, contentOf(this)) : 0;
    },
});
Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
        return isFeed(this) ? VIEW : 0;
    },
});
Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) {
        return isFeed(this) ? (tops.get(this) ?? 0) : 0;
    },
    set(this: HTMLElement, v: number) {
        if (isFeed(this)) tops.set(this, Math.max(0, Math.min(v, this.scrollHeight - VIEW)));
    },
});
/** Centred in its feed, as `scrollIntoView({ block: 'center' })` does. */
HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
    const feed = this.parentElement;
    if (feed && isFeed(feed)) feed.scrollTop = this.offsetTop - (VIEW - ROW) / 2;
};

/**
 * The pane on the page first, then the thread opened in it, as the app
 * does: the rows arrive into a pane already drawn. `window` is what the
 * thread's newest page holds; `readTs` the chat's read point.
 */
async function paneOn(o: { readTs: number; window?: Message[] }) {
    const r = await rig();
    r.answer('message', 'own_read', () => ({ timestamp: o.readTs, unread: 1 }));
    r.store.settings.set(USE_THREADS, '1');
    await r.store.openChat(MIRA);
    const newest = o.window ?? ROWS;
    r.answer('message', 'history', (a) => {
        if (a.thread !== 'oid-mallard') return [];
        if (a.before) return ROWS.filter((m) => m.timestamp < Number(a.before));
        if (a.after) return ROWS.filter((m) => m.timestamp > Number(a.after));
        return newest;
    });
    r.answer('message', 'goto_reply', () => ({ anchor: T0 + 1000, messages: ROWS.slice(0, 6) }));
    const pane = document.createElement('aim-thread-pane') as AimThreadPane;
    pane.store = r.store;
    document.body.append(pane);
    await pane.updateComplete;
    const th = threads(r.store);
    await th.open(ROOT);
    await until(() => th.history.state.messages.length === newest.length);
    const el = () => pane.shadowRoot!.querySelector<HTMLElement>('.scroll')!;
    const settle = async () => {
        for (let i = 0; i < 5; i++) {
            await pane.updateComplete;
            await tick(5);
        }
    };
    await settle();
    /** A redraw for anything (a receipt, a presence): what was placed stays. */
    const redraw = async () => {
        pane.requestUpdate();
        await settle();
    };
    const row = (key: string) => el().querySelector<HTMLElement>(`[data-key="${key}"]`);
    const inView = (key: string) => {
        const top = row(key)!.offsetTop;
        return top >= el().scrollTop && top + ROW <= el().scrollTop + VIEW;
    };
    const atBottom = () => el().scrollHeight - el().scrollTop - el().clientHeight < 10;
    return { r, th, pane, el, settle, redraw, row, inView, atBottom };
}

describe('a thread opens at its first unread reply (#207)', () => {
    it('more new than the viewport holds: the divider near the top, the first unread under it', async () => {
        const p = await paneOn({ readTs: ROWS[2]!.timestamp });
        await until(() => !!p.el().querySelector('.newmark'));
        await p.settle();
        const mark = p.el().querySelector<HTMLElement>('.newmark')!;
        expect((mark.nextElementSibling as HTMLElement).dataset.key).toBe('t-3');
        expect(p.el().scrollTop).toBe(mark.offsetTop - 8);
        expect(p.atBottom()).toBe(false);
        await p.redraw();
        expect(p.el().scrollTop).toBe(mark.offsetTop - 8);
        await p.r.stop();
    });

    it('all of the new in view: at the newest row, as ever (#208)', async () => {
        const p = await paneOn({ readTs: ROWS[10]!.timestamp });
        await until(() => !!p.el().querySelector('.newmark'));
        await p.redraw();
        expect(p.atBottom()).toBe(true);
        await p.r.stop();
    });
});

describe("a reply's quote tapped in the thread goes to what it answers (#205)", () => {
    it('a message held in the window, off screen: scrolled to and lit', async () => {
        const p = await paneOn({ readTs: ROWS[11]!.timestamp });
        await p.redraw();
        expect(p.atBottom()).toBe(true);
        expect(p.inView('t-1')).toBe(false);
        p.el().dispatchEvent(new CustomEvent('goto-reply', { detail: { key: 't-11' }, bubbles: true, composed: true }));
        await until(() => p.th.history.state.highlight === 't-1');
        await p.settle();
        expect(p.inView('t-1')).toBe(true);
        expect(p.row('t-1')!.hasAttribute('highlighted')).toBe(true);
        // Not taken back down by the next redraw.
        await p.redraw();
        expect(p.inView('t-1')).toBe(true);
        await p.r.stop();
    });

    it('a message read from the archive: the window around it, scrolled to; the arrow reads the newest again', async () => {
        const p = await paneOn({ readTs: ROWS[11]!.timestamp, window: ROWS.slice(6) });
        await p.redraw();
        expect(p.row('t-1')).toBeNull();
        p.el().dispatchEvent(new CustomEvent('goto-reply', { detail: { key: 't-11' }, bubbles: true, composed: true }));
        await until(() => !!p.row('t-1'));
        await p.settle();
        expect(p.th.history.state.atTail).toBe(false);
        expect(p.inView('t-1')).toBe(true);
        await p.redraw();
        expect(p.inView('t-1')).toBe(true);
        const arrow = p.pane.shadowRoot!.querySelector<HTMLButtonElement>('.latest')!;
        expect(arrow).not.toBeNull();
        arrow.click();
        await until(() => !!p.row('t-11'));
        await p.settle();
        await p.redraw();
        expect(p.th.history.state.atTail).toBe(true);
        expect(p.atBottom()).toBe(true);
        await p.r.stop();
    });
});
