import { xmlConsoleDock } from '../src/state/xml-console-dock.js';
import { LitElement } from 'lit';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import type { Transport } from '../src/protocol/transport.js';
import { vi } from 'vitest';
import { bootLanded } from './timing.js';
import { STEADY_MS, frameTimer, microtask, setBatchSchedule } from '../src/state/batch.js';
import { accountAppearance } from '../src/state/account-appearance.js';
import { Store } from '../src/state/store.js';
import { Notifications, type Notifier } from '../src/state/notifications.js';
import { AimAppShell } from '../src/views/app-shell.js';

/**
 * A catch-up replayed through the whole page: the shell booted over the
 * mock backend as boot.test.ts boots it, a chat open, optionally the XML
 * console's sheet open, and then `n` incoming stanzas' worth of the events
 * libtacky sends for them -- each frame in a task of its own, as the Tauri
 * shell's `emit_to` per frame hands them over (or `perTask` frames per task,
 * as a shell that sends them in batches does).
 *
 * Counted: every lit element's `update` by tag, the store's publishes, the
 * requests the page sends meanwhile, the notices it puts up. Shared by
 * catchup-replay.test.ts and its benchmark.
 */

/** Wraps the mock so a test can put frames into the page's stream. */
export class TapTransport implements Transport {
    readonly inner = new MockTransport({ autoScript: false });
    sent: OutboundFrame[] = [];
    /** The tokens of the requests sent and not answered yet. */
    readonly open = new Set<number>();
    /** When the page last sent a frame (performance.now()). */
    lastSent = 0;
    #onFrame: ((f: InboundFrame) => void) | null = null;
    async start(onFrame: (f: InboundFrame) => void): Promise<void> {
        const tap = (f: InboundFrame) => {
            if (f[0] === 'result' || f[0] === 'error') this.open.delete(f[1]);
            onFrame(f);
        };
        this.#onFrame = tap;
        await this.inner.start(tap);
    }
    send(frame: OutboundFrame): void {
        this.sent.push(frame);
        if (frame.length === 4) this.open.add(frame[3]);
        this.lastSent = performance.now();
        this.inner.send(frame);
    }
    async stop(): Promise<void> {
        await this.inner.stop();
        this.#onFrame = null;
    }
    deliver(frame: InboundFrame): void {
        this.#onFrame?.(frame);
    }
}

export interface ReplayOptions {
    /** Incoming stanzas. */
    n: number;
    /** The XML console up for the account (state/xml-console-dock.ts). */
    console?: boolean;
    /** Frames handed over per task (1: one per task, as `emit_to` per frame does). */
    perTask?: number;
    /** Distinct chats the messages land in, besides the open one. */
    chats?: number;
    /**
     * Each stanza's frames in a task of their own and every batch run at
     * the end of its task: a catch-up arriving slower than one stanza a
     * frame, as on the phone (4,242 in five minutes), where the page's
     * 16 ms batches each hold one stanza. `perTask` is then ignored.
     */
    trickle?: boolean;
    /**
     * Each stanza's frames in a task of their own, `paceMs` apart on a fake
     * clock, with the production schedule (state/batch.ts): the phone's
     * catch-up, 4,242 stanzas in five minutes, is 70 ms a stanza. The time
     * reported is then the page's own work, the clock's waits left out.
     */
    paceMs?: number;
    /** Chats in the list the catch-up does not touch, last active a year or more ago. */
    oldChats?: number;
}

export interface ReplayResult {
    frames: number;
    messages: number;
    ms: number;
    /** The process's CPU time over the replay (user and system), the waits left out. */
    cpuMs: number;
    updates: Record<string, number>;
    publishes: number;
    requests: Record<string, number>;
    notices: number;
}

const OPEN = 'pavel@another.im';

/** A stanza as the console shows one, near the user's 14.7 MB / 4,242 = 3.5 KB. */
function stanzaXml(i: number, jid: string): string {
    const pad = 'x'.repeat(3200);
    return `<message xmlns="jabber:client" from="${jid}/phone" to="${ACCOUNT}/tacky.1" id="m${i}" type="chat"><body>${pad}</body><request xmlns="urn:xmpp:receipts"/><markable xmlns="urn:xmpp:chat-markers:0"/></message>`;
}

/**
 * The frames for `n` stanzas: each a console line (when on) and then, two
 * in three, a message -- `message <New>`, `message <Tail>`, `chatlist
 * <Item>` with the count and preview moved -- and one in three a receipt,
 * `message <Status>` on one of ours. One message in `chats + 1` is the open
 * chat's.
 */
export function catchupFrames(opts: ReplayOptions): { frames: InboundFrame[]; stanzas: InboundFrame[][]; messages: number } {
    const chats = opts.chats ?? 40;
    const frames: InboundFrame[] = [];
    const unread = new Map<string, number>();
    const base = Date.now() * 1000 - opts.n * 1_000_000;
    const stanzas: InboundFrame[][] = [];
    let messages = 0;
    for (let i = 0; i < opts.n; i++) {
        stanzas.push([]);
        const start = frames.length;
        const close = () => stanzas[stanzas.length - 1]!.push(...frames.slice(start));
        const k = i % (chats + 1);
        const jid = k === 0 ? OPEN : `peer${k}@example.org`;
        const ts = base + i * 1_000_000;
        if (opts.console) {
            const xml = stanzaXml(i, jid);
            frames.push(['event', 'account', 'XmlConsole', { acc: ACCOUNT, dir: 'in', xml, bytes: xml.length, ts: Math.round(ts / 1000) }]);
        }
        if (i % 3 === 2) {
            frames.push(['event', 'message', 'Status', { acc: ACCOUNT, jid, timestamp: ts - 5_000_000, remote_status: 'received' }]);
            close();
            continue;
        }
        messages++;
        const message = {
            timestamp: ts,
            is_outgoing: false,
            nick: jid.split('@')[0]!,
            from_jid: jid,
            server_status: '',
            remote_status: '',
            encryption: 'none',
            content: { type: 'text', text: `catch-up message ${i}` },
        } as unknown as JsonValue;
        const count = (unread.get(jid) ?? 0) + 1;
        unread.set(jid, count);
        frames.push(['event', 'message', 'New', { acc: ACCOUNT, jid, message }]);
        frames.push(['event', 'message', 'Tail', { acc: ACCOUNT, jid, timestamp: ts }]);
        frames.push([
            'event',
            'chatlist',
            'Item',
            {
                acc: ACCOUNT,
                item: {
                    jid,
                    name: jid.split('@')[0]!,
                    groupchat: false,
                    autojoin: false,
                    approved: true,
                    groups: [],
                    last_activity: ts,
                    last_message: message,
                    unread: jid === OPEN ? 0 : count,
                    unread_mentions: 0,
                } as unknown as JsonValue,
            },
        ]);
        close();
    }
    return { frames, stanzas, messages };
}

const nextTask = () => new Promise<void>((r) => setImmediate(r));

/** How long the page sends nothing, every request answered, before the boot counts as over. */
const BOOT_QUIET_MS = 300;

/** Boot, open the chat (and the console), replay, count. */
export async function replay(opts: ReplayOptions): Promise<ReplayResult> {
    // Batches take their schedule when they are made, so before the store.
    const schedule = opts.trickle ? setBatchSchedule(microtask) : opts.paceMs ? setBatchSchedule(frameTimer) : null;
    const transport = new TapTransport();
    const backend = new Backend(transport, { timeoutMs: 5000 });
    const store = new Store(backend);
    const landed = bootLanded(backend, ACCOUNT);
    // Its look at our public appearance comes ten seconds after a connect: into the replay, on a slow machine. Now, with the rest of the boot.
    accountAppearance(store).setSettle(0);
    let notices = 0;
    const notifier: Notifier = {
        ready: () => true,
        show: () => void notices++,
        withdraw: () => {},
    };
    store.feature('notifications', (s) => new Notifications(s, notifier, () => false));
    const shell = new AimAppShell();
    shell.store = store;
    document.body.replaceChildren(shell);
    await shell.updateComplete;
    await backend.start();
    await store.begin();
    await store.openChat(OPEN, ACCOUNT);
    for (let i = 0; i < 20; i++) await nextTask();
    // happy-dom lays nothing out: every scroll position reads 0, the top,
    // and the chat view would page back for older rows on each update. On
    // a phone the open chat sits at its newest rows.
    store.history.loadOlder = () => {};
    // The rest of a real list: chats nobody wrote in for a while.
    const year = 366 * 86_400_000_000;
    for (let k = 0; k < (opts.oldChats ?? 60); k++) {
        const stamp = Date.now() * 1000 - year - k * 86_400_000_000;
        transport.deliver(['event', 'chatlist', 'Item', { acc: ACCOUNT, item: { jid: `old${k}@example.org`, name: `old ${k}`, groupchat: false, autojoin: false, approved: true, groups: [], last_activity: stamp, unread: 0, unread_mentions: 0 } as unknown as JsonValue }]);
    }
    if (opts.console) xmlConsoleDock(store).open(ACCOUNT);
    for (let i = 0; i < 20; i++) await nextTask();
    await new Promise((r) => setTimeout(r, 50));
    // The boot's own work over before anything is counted: the mock's
    // `connected` and staged knocks landed (timing.ts bootLanded) and what
    // they set going -- the one-off appearance move's settings and styles
    // reads, the vCard fetches -- answered, the page then quiet a while. A
    // machine loaded several times over (or V8's coverage) runs that chain
    // late, into the replay, where its requests were counted as asked per
    // message (R1's cov-ui, 2026-11-27: setting.get, chats.styles,
    // profilestyle.refresh/get).
    await vi.waitFor(
        () => {
            if (!landed() || transport.open.size || performance.now() - transport.lastSent < BOOT_QUIET_MS) throw new Error('the boot is still busy');
        },
        { timeout: 30_000, interval: 10 },
    );

    const { frames, stanzas, messages } = catchupFrames(opts);

    const updates: Record<string, number> = {};
    const proto = LitElement.prototype as unknown as { update(c: unknown): void };
    const update = proto.update;
    proto.update = function (this: LitElement, c: unknown) {
        updates[this.localName] = (updates[this.localName] ?? 0) + 1;
        update.call(this, c);
    };
    let publishes = 0;
    const off = store.subscribe(() => void publishes++);
    transport.sent = [];
    const perTask = Math.max(1, opts.perTask ?? 1);
    const t0 = performance.now();
    const cpu0 = process.cpuUsage();
    try {
        if (opts.paceMs) {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
            try {
                for (const group of stanzas) {
                    for (const f of group) transport.deliver(f);
                    await vi.advanceTimersByTimeAsync(opts.paceMs);
                }
                await vi.advanceTimersByTimeAsync(1000);
            } finally {
                vi.useRealTimers();
            }
        } else if (opts.trickle) {
            for (const group of stanzas) {
                for (const f of group) transport.deliver(f);
                await nextTask();
            }
        } else {
            for (let i = 0; i < frames.length; i += perTask) {
                for (const f of frames.slice(i, i + perTask)) transport.deliver(f);
                await nextTask();
            }
        }
        // Whatever was still gathering lands (a steady stream's batches
        // run at most every STEADY_MS).
        await new Promise((r) => setTimeout(r, STEADY_MS + 50));
        await nextTask();
    } finally {
        proto.update = update;
        off();
    }
    const ms = performance.now() - t0;
    const cpu = process.cpuUsage(cpu0);
    const cpuMs = (cpu.user + cpu.system) / 1000;
    const requests: Record<string, number> = {};
    for (const f of transport.sent) requests[`${f[0]}.${f[1]}`] = (requests[`${f[0]}.${f[1]}`] ?? 0) + 1;
    await backend.stop();
    document.body.replaceChildren();
    if (schedule) setBatchSchedule(schedule);
    return { frames: frames.length, messages, ms, cpuMs, updates, publishes, requests, notices };
}
