// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT_MAX, askWithoutCloud, CHAT_MAX, DRAFT_FILES, fetchDraftFile, GONE_AFTER, LEAVE_MS, readEntry, tookOut, UP_MAX } from '../src/state/draft-files.js';
import { chatActions } from '../src/state/chat-actions.js';
import { drafts, type QueuedFile } from '../src/state/drafts.js';
import { Store } from '../src/state/store.js';
import { aesgcmUrl, encryptMedia } from '../src/protocol/media.js';
import { sha256Base64 } from '../src/state/uploads.js';
import * as thumbs from '../src/protocol/thumbs.js';
import { syncStore } from '../src/state/sync.js';
import { heldFile } from '../src/state/held-file.js';
import { outbox } from '../src/state/outbox.js';
import { keyOf } from '../src/protocol/message-key.js';
import { tapTray } from '../src/views/file-tap.js';
import type { AimComposer } from '../src/views/composer.js';
import '../src/views/composer.js';

/*
 * A draft's files on all of the account's devices (state/draft-files.ts):
 * two stores, each over a mock backend of its own, whose sync stores tell
 * each other what they write, and one server between them.
 */

const ANN = 'ann@another.im';
/** Under OMEMO, and not. */
const PAVEL = 'pavel@another.im';
const REED = 'reed@example.net';

/** What lies on the server, by its path; and what was asked of it. */
const server = new Map<string, Uint8Array>();
let gets: string[] = [];
let puts = 0;
let getting = 0;
/** The most downloads at one time. */
let together = 0;
/** Keeps a download waiting. */
let holdGet: Promise<void> | null = null;
let down = false;
let status = 0;
/** The page's own PUTs: what was put where, and how; `hold` keeps them waiting, `refuse` fails them. */
let bodies: Array<{ url: string; bytes: Uint8Array; headers: Record<string, string> }> = [];
let hold: Promise<void> | null = null;
/** The same for one PUT, told by how many bytes it has and how many of that size came before it. */
let holdOne: ((bytes: number, before: number) => Promise<void> | null) | null = null;
let refuse: Error | null = null;
/** Every link an entry of a file of here was written with, every link a message was sent with, every upload the server was asked to delete: over a whole test, whatever it does. */
const written = new Set<string>();
const sent = new Set<string>();
let deleted: string[] = [];
let seq = 0;
/** The test that runs, and the last upload of the one before: a PUT of a page that was stopped lands nowhere. */
let round = 0;
let before = 0;
const pathOf = (url: string) => url.replace(/^[a-z]+:\/\//, '').replace(/#.*$/, '');
vi.mock('../src/protocol/thumbs.js', { spy: true });
vi.mock('../src/protocol/http.js', async (orig) => {
    const m = await orig<typeof import('../src/protocol/http.js')>();
    return {
        ...m,
        httpPut: vi.fn(async (url: string, body: ArrayBuffer | Blob, o: { headers?: Record<string, string>; signal?: AbortSignal } = {}) => {
            const mine = round;
            if (Number(/\/(\d+)$/.exec(url)?.[1] ?? Infinity) <= before) throw new Error('of the test before');
            puts++;
            const bytes = new Uint8Array(body instanceof Blob ? await body.arrayBuffer() : body);
            if (mine !== round) throw new Error('of the test before');
            bodies.push({ url, bytes, headers: o.headers ?? {} });
            const cut = new Promise<never>((_, no) => o.signal?.addEventListener('abort', () => no(new DOMException('cancelled', 'AbortError'))));
            cut.catch(() => undefined);
            const one = holdOne?.(bytes.length, bodies.filter((b) => b.bytes.length === bytes.length).length - 1);
            if (one) await Promise.race([one, cut]);
            if (hold) await Promise.race([hold, cut]);
            if (refuse) throw refuse;
            if (mine === round) server.set(pathOf(url), bytes);
        }),
        httpGet: vi.fn(async (url: string, o: { onProgress?: (p: { loaded: number; total: number }) => void; signal?: AbortSignal } = {}) => {
            gets.push(url);
            together = Math.max(together, ++getting);
            await new Promise((r) => setTimeout(r, 5));
            getting--;
            if (holdGet) await holdGet;
            if (down) throw new m.HttpError(0, 'no answer');
            if (status) throw new m.HttpError(status, 'no');
            const bytes = server.get(pathOf(url));
            if (!bytes) throw new m.HttpError(404, 'the server answered 404');
            o.onProgress?.({ loaded: Math.min(bytes.length, 64), total: bytes.length });
            if (o.signal?.aborted) throw new DOMException('cancelled', 'AbortError');
            return bytes.slice().buffer;
        }),
    };
});

type Device = Awaited<ReturnType<typeof device>>;
const running: Backend[] = [];
/** The devices' slots: a stopped one's are not counted, nor what its page still puts up or writes (its listeners and its last upload outlive the test). */
const gates: Array<{ stopped?: boolean }> = [];

async function device(transport = new MockTransport({ autoScript: false }), chat = PAVEL) {
    const backend = new Backend(transport, { timeoutMs: 4000 });
    running.push(backend);
    await backend.start();
    const uploads: Array<Record<string, unknown>> = [];
    const cancelled: unknown[] = [];
    /** Holds the slot while set. */
    const gate: { until: Promise<void> | null; stopped?: boolean } = { until: null };
    gates.push(gate);
    const request = backend.request.bind(backend);
    const note = (m: string, n: string, a: Record<string, unknown> = {}) => {
        if (gate.stopped) return;
        if (m === 'message' && n === 'send_file' && a.url) sent.add(pathOf(String(a.url)));
        if (m === 'message' && n === 'send_album') for (const f of a.files as Array<{ url?: string }>) if (f.url) sent.add(pathOf(f.url));
        const e = m === 'sync' && n === 'set' && String(a.key).startsWith(DRAFT_FILES) ? readEntry(String(a.value)) : null;
        // 0.11-rc2's, told on, are not ours.
        if (e?.url && !e.link) written.add(pathOf(e.url));
    };
    backend.request = (async (m: string, n: string, a: Record<string, unknown> = {}) => {
        note(m, n, a);
        if (m === 'file' && n === 'cancel') cancelled.push(a.id);
        // The mock names an upload by its file alone: two of one name are two here, as on a server.
        if (m === 'message' && n === 'upload_slot') {
            const s = (await request(m, n, a as never)) as { put_url: string; get_url: string };
            const at = `/${++seq}`;
            return { ...s, put_url: s.put_url + at, get_url: s.get_url + at };
        }
        if (m === 'file' && n === 'delete_upload' && !gate.stopped) {
            expect(String(a.url)).not.toContain('#');
            deleted.push(pathOf(String(a.url)));
            server.delete(pathOf(String(a.url)));
        }
        // The page's way (a browser): a slot, then its own PUT.
        if (m === 'file' && n === 'slot' && !gate.stopped) {
            uploads.push(a);
            if (gate.until) await gate.until;
            // Numbered as the chat's, so a PUT of a stopped page's is told by it.
            const s = (await request(m, n, a as never)) as { put_url: string; get_url: string };
            const at = `/${++seq}`;
            return { ...s, put_url: s.put_url + at, get_url: s.get_url + at };
        }
        // The shells': libtacky seals and puts up a path.
        if (m === 'file' && n === 'upload' && transport.hostUploads) {
            uploads.push(a);
            return `aesgcm://up.example/${++seq}#${'ab'.repeat(44)}`;
        }
        return request(m, n, a as never);
    }) as typeof backend.request;
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
        note(m, n, a as never);
        if (m === 'file' && n === 'cancel') cancelled.push(a?.id);
        notify(m, n, a);
    };
    const store = new Store(backend);
    await store.begin();
    const d = drafts(store);
    await store.openChat(chat);
    await vi.waitFor(() => expect([syncStore(store).synced(ANN), store.state.connState[ANN]]).toEqual([true, 'connected']), { timeout: 6000 });
    const tray = (jid = chat) => d.get(ANN, jid).tray;
    const entries = () => syncStore(store).entries(ANN, DRAFT_FILES);
    const entry = (i = 0) => readEntry(entries()[i]?.[1].value ?? '');
    return { transport, backend, store, d, uploads, cancelled, gate, tray, entries, entry };
}

/** What one device writes, the other hears. */
async function two(chat = PAVEL, late: { fromB?: Array<() => void> | null } = {}): Promise<[Device, Device]> {
    const a = await device(undefined, chat);
    const b = await device(undefined, chat);
    for (const [from, to] of [
        [a, b],
        [b, a],
    ] as const) {
        from.backend.on('sync', 'Changed', (e) => {
            if (e.remote || !String(e.key).startsWith(DRAFT_FILES)) return;
            const tell = () => to.backend.notify('mock', 'syncRemote', { acc: ANN, key: e.key, value: e.deleted ? null : e.value } as never);
            from === b && late.fromB ? late.fromB.push(tell) : tell();
        });
    }
    return [a, b];
}

/** The draft left for another chat, till its files are up, and the chat opened again. */
async function leave(x: Device, jid = PAVEL) {
    await x.store.openChat(jid === REED ? PAVEL : REED);
    await until(() => {
        const all = x.entries().filter(([k]) => k.includes(jid));
        expect([all.length > 0, ...all.map(([, v]) => !!readEntry(v.value)?.url)]).not.toContain(false);
    });
    await x.store.openChat(jid);
}

const until = (fn: () => void) => vi.waitFor(fn, { timeout: 6000, interval: 10 });
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const file = (name = 'trip.pdf', text = 'the trip') => new File([text], name, { type: 'application/pdf' });
const states = (t: readonly QueuedFile[]) => t.map((q) => `${q.name}:${q.cloud ?? 'here'}`);

/** Nothing on the server, nothing counted: what a test begins with. */
function afresh(): void {
    round++;
    before = seq;
    server.clear();
    for (const x of [written, sent]) x.clear();
    deleted = [];
    gets = [];
    puts = 0;
    bodies = [];
    hold = holdOne = null;
    refuse = null;
    down = false;
    holdGet = null;
    status = 0;
    together = 0;
}
/** Every page of the test ends, whatever it was doing. */
async function stopPages(): Promise<void> {
    for (const g of gates.splice(0)) g.stopped = true;
    for (const b of running.splice(0)) await b.stop();
}
beforeEach(afresh);
afterEach(async () => {
    // Above all, whatever a test did: no message was sent with an entry's link, and nothing that was sent was taken off the server.
    expect([...sent].filter((x) => written.has(x))).toEqual([]);
    expect(deleted.filter((x) => sent.has(x))).toEqual([]);
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    await stopPages();
});

describe('a page a test stopped', () => {
    it.each(['sealing', 'putting'])('counts nowhere with an upload under way (%s): the next test has its own alone', async (at) => {
        // Fifty files begin to go up in one test below; on a busy machine the one under way ended in the next test that had a page.
        let go!: () => void;
        const wait = new Promise<void>((ok) => (go = ok));
        const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
        const sealing = vi.spyOn(crypto.subtle, 'encrypt').mockImplementation(async (...x) => (at === 'sealing' && (await wait), encrypt(...x)));
        const a = await device(undefined, REED);
        if (at === 'putting') holdOne = () => wait;
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await a.store.openChat(PAVEL);
        await until(() => expect(at === 'sealing' ? sealing.mock.calls.length : puts).toBe(1));
        await stopPages();
        afresh();
        go();
        await settle();
        expect({ puts, bodies, written: [...written], server: [...server.keys()] }).toEqual({ puts: 0, bodies: [], written: [], server: [] });
    });
});

describe('one attaches, the other sees', () => {
    it('in an encrypted chat: known at once, up once the draft is left, as a copy of its own, fetched on a tap alone', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(puts).toBe(1));
        await settle();
        // The tray's own upload is this device's and its message's.
        expect(states(b.tray())).toEqual(['trip.pdf:away']);
        expect(a.entry()!.url).toBe('');
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        expect(puts).toBe(2);
        expect(a.uploads).toHaveLength(1);
        expect(a.entry()).toMatchObject({ name: 'trip.pdf', size: 8, type: 'application/pdf', link: false });
        expect(pathOf(a.entry()!.url)).toBe(pathOf(bodies[1]!.url));
        expect(gets).toEqual([]);
        const id = b.tray()[0]!.id;
        expect(await (await b.d.files!.fetch(id)).text()).toBe('the trip');
        // The second time it is here.
        await b.d.files!.fetch(id);
        expect(gets).toHaveLength(1);
        expect(gets[0]).toMatch(/^https:/);
        expect(gets[0]).not.toContain('#');
    });

    it('in a chat in the clear: up only once the draft is left, sealed all the same', async () => {
        const [a, b] = await two(REED);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await settle();
        expect(a.uploads).toEqual([]);
        await a.store.openChat(PAVEL);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        expect(a.uploads).toHaveLength(1);
        // The slot is for the sealed bytes, under a name that says nothing, with nobody named.
        expect(a.uploads[0]).toEqual({ acc: ANN, name: expect.stringMatching(/^[0-9a-f]{16}$/), size: 24, mime: 'application/octet-stream' });
        expect(a.entry()!.link).toBe(false);
        expect(await (await b.d.files!.fetch(b.tray()[0]!.id)).text()).toBe('the trip');
        // Left once more: not again.
        await a.store.openChat(REED);
        await a.store.openChat(PAVEL);
        await settle();
        expect(a.uploads).toHaveLength(1);
    });

    it('or half a minute without a send; a Send breaks it off', async () => {
        const a = await device(undefined, REED);
        vi.useFakeTimers({ shouldAdvanceTime: true });
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await settle();
        await vi.advanceTimersByTimeAsync(LEAVE_MS - 5000);
        expect(a.uploads).toEqual([]);
        let go!: () => void;
        a.gate.until = new Promise((r) => (go = r));
        await vi.advanceTimersByTimeAsync(6000);
        await until(() => expect(a.uploads).toHaveLength(1));
        a.d.send(ANN, REED);
        go();
        await until(() => expect(a.entries()).toEqual([]));
        await settle();
        expect(a.entries()).toEqual([]);
        // The slot came after the Send: nothing was put into it.
        expect(bodies.map((x) => x.url)).not.toContainEqual(expect.stringContaining(String(a.uploads[0]!.name)));
    });

    it('a file attached on each: both show on both', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file('one.pdf')]);
        b.d.attach(ANN, PAVEL, [file('two.pdf')]);
        await until(() => expect([a.entries(), b.entries()].map((e) => e.length)).toEqual([2, 2]));
        await Promise.all([a, b].map((x) => x.store.openChat(REED)));
        await until(() => expect(states(a.tray())).toEqual(['one.pdf:here', 'two.pdf:up']));
        await until(() => expect(states(b.tray())).toEqual(['two.pdf:here', 'one.pdf:up']));
    });

    it('a page that starts shows what is there; its own file that never went up has to be attached again', async () => {
        const a = await device();
        a.d.attach(ANN, PAVEL, [file('up.pdf')]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await a.store.openChat(REED);
        await until(() => expect(a.entry()?.url).toBeTruthy());
        a.d.attach(ANN, REED, [file('here.pdf')]);
        await until(() => expect(a.entries()).toHaveLength(2));
        await a.backend.stop();
        const again = await device(a.transport);
        await until(() => expect(states(again.tray(PAVEL))).toEqual(['up.pdf:up']));
        await until(() => expect(states(again.tray(REED))).toEqual(['here.pdf:lost']));
    });
});

describe('what leaves the draft', () => {
    it('taken out before it went up: nothing on the server, and gone on the other', async () => {
        const [a, b] = await two();
        a.transport.stageWaitMs = 300;
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(b.tray()).toHaveLength(1));
        a.d.unattach(ANN, PAVEL, a.tray()[0]!.id);
        await until(() => expect(b.tray()).toEqual([]));
        await settle(400);
        expect(puts).toBe(0);
        expect(a.entries()).toEqual([]);
    });

    it('taken out on the other device: gone here too, the words stay', async () => {
        const [a, b] = await two();
        a.d.setText(ANN, PAVEL, 'look');
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        b.d.unattach(ANN, PAVEL, b.tray()[0]!.id);
        await until(() => expect(a.tray()).toEqual([]));
        expect(a.d.get(ANN, PAVEL).text).toBe('look');
    });

    it('sent here: gone there, and does not come back here', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        a.d.send(ANN, PAVEL);
        await until(() => expect(b.tray()).toEqual([]));
        await until(() => expect(a.entries()).toEqual([]));
        await settle();
        expect(a.tray()).toEqual([]);
        // What the message points to is there, and the draft's copy is not.
        expect([...server.keys()]).toEqual([...sent]);
        expect(deleted).toEqual([...written]);
    });

    it('the chat removed by the person: its files go, on both', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        chatActions(b.store).removeContactAndClose(ANN, PAVEL);
        await until(() => expect(a.tray()).toEqual([]));
        expect(b.entries()).toEqual([]);
    });

    it('Esc empties the tray of the files of here alone', async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        const q = (id: string, cloud?: 'up' | 'away') => ({ id, file: file(), name: id, size: 8, mime: 'application/pdf', preview: '', ...(cloud ? { cloud } : {}) });
        el.tray = [q('mine'), q('theirs', 'up')];
        document.body.appendChild(el);
        await el.updateComplete;
        const out: string[] = [];
        el.addEventListener('unattach', (e) => out.push((e as CustomEvent<{ id: string }>).detail.id));
        const area = el.shadowRoot!.querySelector('textarea')!;
        area.focus();
        area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true }));
        expect(out).toEqual(['mine']);
        // None of here: Esc is not the tray's, and the microphone stays.
        el.tray = [q('theirs', 'away')];
        el.voice = true;
        await el.updateComplete;
        const e = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, composed: true });
        area.dispatchEvent(e);
        expect(e.defaultPrevented).toBe(false);
        expect(out).toEqual(['mine']);
        expect(el.shadowRoot!.querySelector('.mic')).not.toBeNull();
    });
});

/*
 * The rule: a file a person attached on this device leaves it only by a
 * person's act, here or on another device, never because something of ours
 * was tidied.
 */
describe('a file attached here stays, whatever is tidied', () => {
    const NEW = 'pavel2@another.im';

    it.each(['here first', 'there first'])('the draft moves to another JID (%s)', async (order) => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const [one, other] = order === 'here first' ? [a, b] : [b, a];
        one.transport.emitForTest('chatlist', 'Moved', { acc: ANN, from: PAVEL, to: NEW });
        await settle();
        expect(states(a.tray(order === 'here first' ? NEW : PAVEL))).toEqual(['trip.pdf:here']);
        other.transport.emitForTest('chatlist', 'Moved', { acc: ANN, from: PAVEL, to: NEW });
        await settle();
        expect(states(a.tray(NEW))).toEqual(['trip.pdf:here']);
        expect(states(b.tray(NEW))).toEqual(['trip.pdf:up']);
        expect([a.tray(), b.tray()]).toEqual([[], []]);
        expect(a.entries().map(([k]) => k)).toEqual([expect.stringContaining(NEW)]);
        expect(b.entries()).toHaveLength(1);
        // And a person's act there still takes it.
        b.d.unattach(ANN, NEW, b.tray(NEW)[0]!.id);
        await until(() => expect(a.tray(NEW)).toEqual([]));
    });

    it('it moves to a chat that has a draft of its own', async () => {
        const a = await device();
        a.d.attach(ANN, PAVEL, [file()]);
        a.d.setText(ANN, NEW, 'words there');
        a.transport.emitForTest('chatlist', 'Moved', { acc: ANN, from: PAVEL, to: NEW });
        await settle();
        expect(states(a.tray(NEW))).toEqual(['trip.pdf:here']);
        expect(a.d.get(ANN, NEW).text).toBe('words there');
    });

    it('the chat\u2019s row goes (<Remove>: a kick, a stream lost, a contact removed elsewhere)', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        for (const x of [a, b]) x.transport.emitForTest('chatlist', 'Remove', { acc: ANN, jid: PAVEL });
        await settle();
        expect(states(a.tray())).toEqual(['trip.pdf:here']);
        expect(states(b.tray())).toEqual(['trip.pdf:up']);
        expect(a.entries()).toHaveLength(1);
    });

    it('the store read anew has its entry no more', async () => {
        const a = await device();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await leave(a);
        const { request } = a.backend;
        a.backend.request = ((m: string, n: string, x: never) => (m === 'sync' && n === 'list' ? Promise.resolve({ entries: [], more: false, last: '' }) : request(m, n, x))) as typeof a.backend.request;
        const [key, was] = a.entries()[0]!;
        await syncStore(a.store).load(ANN, true);
        expect(a.entries()).toEqual([]);
        await settle();
        expect(states(a.tray())).toEqual(['trip.pdf:here']);
        // And told once more, by whatever comes after that read: it is the file of here, not a second one.
        a.backend.request = request;
        a.backend.notify('mock', 'syncRemote', { acc: ANN, key, value: was.value } as never);
        await until(() => expect(a.entries()).toHaveLength(1));
        await settle();
        expect(states(a.tray())).toEqual(['trip.pdf:here']);
    });

    it('the messages are locked: hiding the window begins nothing, and nothing is thrown', async () => {
        const a = await device(undefined, REED);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        a.gate.stopped = true;
        await a.backend.stop();
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
        await settle();
        expect(server.size).toBe(0);
        a.d.attach(ANN, REED, [file('two.pdf')]);
        await settle();
        expect(states(a.tray())).toEqual(['trip.pdf:here', 'two.pdf:here']);
    });
});

describe('how a draft\u2019s file goes up from a browser', () => {
    /** The file on its way for the draft: attached in a chat in the clear, and the chat left. */
    async function leave(a: Device, f = file('Letter to Reed.pdf', 'the very secret words of the letter')) {
        a.d.attach(ANN, REED, [f]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await a.store.openChat(PAVEL);
        return f;
    }

    it('no byte of it unsealed, and neither its name nor anybody\u2019s in what is asked or put', async () => {
        const a = await device(undefined, REED);
        const slots = vi.spyOn(a.store.api, 'messageUploadSlot');
        const f = await leave(a);
        await until(() => expect(a.entry()?.url).toBeTruthy());
        expect(slots).not.toHaveBeenCalled();
        expect(bodies).toHaveLength(1);
        const [{ url, bytes, headers }] = bodies as [(typeof bodies)[0]];
        const plain = new Uint8Array(await f.arrayBuffer());
        expect(bytes).toHaveLength(plain.length + 16);
        expect(new TextDecoder('latin1').decode(bytes)).not.toMatch(/secret|words|letter/);
        // Nowhere in it does as much as four bytes of the file stand in a row.
        const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
        for (let i = 0; i + 4 <= plain.length; i++) expect(hex(bytes)).not.toContain(hex(plain.slice(i, i + 4)));
        expect(JSON.stringify([a.uploads, url, headers])).not.toMatch(/letter|reed|pdf|aesgcm|#/i);
        expect(headers['Content-Type']).toBe('application/octet-stream');
        // Opened with the entry's link, it is the file.
        const got = await fetchDraftFile(ANN, a.entry()!);
        expect(await got.text()).toBe('the very secret words of the letter');
    });

    it('never a slot of the chat\u2019s, nor the file as it is, whatever the slot says', async () => {
        const a = await device(undefined, REED);
        const real = a.store.api.wire.file.slot.bind(a.store.api.wire.file);
        vi.spyOn(a.store.api.wire.file, 'slot').mockImplementation(async (x) => ({ ...((await real(x)) as object), encrypt: false, content_type: 'application/pdf' }) as never);
        await leave(a);
        await until(() => expect(bodies).toHaveLength(1));
        expect(new TextDecoder('latin1').decode(bodies[0]!.bytes)).not.toContain('secret');
        expect(bodies[0]!.headers['Content-Type']).toBe('application/octet-stream');
    });

    it('the connection cut on the way: said in the log, and up the next time the draft is left', async () => {
        const a = await device(undefined, REED);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        refuse = new Error('the request failed');
        await leave(a);
        await until(() => expect(warn.mock.calls.flat().join(' ')).toContain('not put up: the request failed'));
        expect(a.entry()!.url).toBe('');
        refuse = null;
        await a.store.openChat(REED);
        await a.store.openChat(PAVEL);
        await until(() => expect(a.entry()!.url).toBeTruthy());
        expect(bodies).toHaveLength(2);
        expect(states(a.tray())).toEqual(['Letter to Reed.pdf:here']);
    });

    it('signed out in the middle: broken off, nothing written, nothing thrown', async () => {
        const a = await device(undefined, REED);
        hold = new Promise(() => {});
        await leave(a);
        await until(() => expect(bodies).toHaveLength(1));
        const writes = vi.spyOn(syncStore(a.store), 'put');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        a.transport.emitForTest('account', 'Removed', { acc: ANN });
        await settle();
        expect(server.size).toBe(0);
        expect(writes).not.toHaveBeenCalled();
        expect(warn.mock.calls.flat().join(' ')).not.toContain('not put up');
    });

    it('the shells go on by a path, sealed by libtacky, no name told', async () => {
        const a = await device(new MockTransport({ autoScript: false, hostUploads: true }), REED);
        await leave(a);
        await until(() => expect(a.entry()?.url).toMatch(/^aesgcm:/));
        expect(a.uploads).toHaveLength(1);
        expect(a.uploads[0]).toMatchObject({ acc: ANN, encrypt: true, hide: '1' });
        expect(Object.keys(a.uploads[0]!).sort()).toEqual(['acc', 'encrypt', 'hide', 'id', 'path']);
        expect(String(a.uploads[0]!.path)).not.toContain('Letter');
        expect(bodies).toEqual([]);
    });

    it('the mock\u2019s worker moves no file itself, as the real one does not', async () => {
        const a = await device();
        await expect(a.store.api.wire.file.upload({ acc: ANN, id: '-1', data: 'AAAA', encrypt: true })).rejects.toThrow('no transfer backend');
    });
});

describe('what a draft\u2019s upload costs', () => {
    it('several files left at once go up one at a time; one refused is tried twice', async () => {
        const a = await device(undefined, REED);
        let go!: () => void;
        a.gate.until = new Promise((r) => (go = r));
        a.d.attach(ANN, REED, [file('1.pdf'), file('2.pdf'), file('3.pdf')]);
        await until(() => expect(a.entries()).toHaveLength(3));
        await a.store.openChat(PAVEL);
        await until(() => expect(a.uploads).toHaveLength(1));
        await settle();
        expect(a.uploads).toHaveLength(1);
        a.gate.until = null;
        go();
        await until(() => expect(a.uploads).toHaveLength(3));
        await until(() => expect(a.entries().every(([, v]) => !!readEntry(v.value)!.url)).toBe(true));
        const refused = vi.spyOn(a.store.api.wire.file, 'slot').mockRejectedValue(new Error('slot refused: resource-constraint'));
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        await a.store.openChat(REED);
        a.d.attach(ANN, REED, [file('4.pdf')]);
        await until(() => expect(a.entries()).toHaveLength(4));
        for (let i = 0; i < 4; i++) {
            await a.store.openChat(PAVEL);
            await settle(60);
            await a.store.openChat(REED);
        }
        expect(refused).toHaveBeenCalledTimes(2);
        // Not swallowed: the log says why, and nothing of the file or the chat.
        const said = warn.mock.calls.map((x) => x.join(' ')).filter((x) => x.includes('not put up'));
        expect(said).toHaveLength(2);
        expect(said[0]).toContain('slot refused: resource-constraint');
        expect(said.join()).not.toMatch(/4\.pdf|reed|aesgcm|https/);
    });

    it('ten pictures picked together: one picture is made', async () => {
        const made = vi.spyOn(thumbs, 'wireThumbnail').mockResolvedValue({ dataUrl: 'data:image/webp;base64,AAAA', width: 1, height: 1, png: '' } as never);
        const a = await device();
        a.transport.stageWaitMs = 60_000;
        a.d.attach(ANN, PAVEL, Array.from({ length: 10 }, (_, i) => new File([`${i}`], `${i}.png`, { type: 'image/png' })));
        await until(() => expect(a.entries()).toHaveLength(10));
        await settle();
        expect(made).toHaveBeenCalledTimes(1);
        expect(a.entries().filter(([, v]) => readEntry(v.value)!.thumb)).toHaveLength(1);
    });
});

describe('a file that cannot be had', () => {
    it('a dead link is said, and the device that has the file puts it up again', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        server.clear();
        await expect(b.d.files!.fetch(b.tray()[0]!.id)).rejects.toMatchObject({ why: 'gone' });
        expect(states(b.tray())).toEqual(['trip.pdf:gone']);
        await until(() => expect(a.uploads).toHaveLength(2));
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        expect(await (await b.d.files!.fetch(b.tray()[0]!.id)).text()).toBe('the trip');
    });

    it('nobody has it any more: said on the tile and on a tap', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        await a.backend.stop();
        server.clear();
        const toast = vi.spyOn(b.store.ui, 'toast');
        tapTray(b.store, b.tray(), b.tray()[0]!.id, ANN);
        await until(() => expect(toast).toHaveBeenCalled());
        expect(toast.mock.calls[0]![0]).toBe('trip.pdf is no longer on the server.');
        expect(states(b.tray())).toEqual(['trip.pdf:gone']);
    });

    it('a server that answers with something else, or with more, is not believed; no answer is not a no', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        await leave(a);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        await a.backend.stop();
        const at = pathOf(b.entry()!.url);
        const good = server.get(at)!;
        const [key, was] = b.entries()[0]!;
        const id = b.tray()[0]!.id;
        down = true;
        await expect(b.d.files!.fetch(id)).rejects.toMatchObject({ why: 'now' });
        expect(states(b.tray())).toEqual(['trip.pdf:up']);
        down = false;
        for (const bad of [new Uint8Array(good.length), new Uint8Array(good.length + 1), new Uint8Array(5_000_000)]) {
            server.set(at, bad);
            await expect(b.d.files!.fetch(id)).rejects.toMatchObject({ why: 'now' });
        }
        status = 403;
        await expect(b.d.files!.fetch(id)).rejects.toMatchObject({ why: 'now' });
        status = 0;
        // The link is kept for every device: once the server is itself again, the file is had.
        expect(b.entries()).toEqual([[key, was]]);
        server.set(at, good);
        expect(await (await b.d.files!.fetch(id)).text()).toBe('the trip');
    });

    it('Send says so first: without it, or not at all; it stays in the draft', async () => {
        const [a, b] = await two(REED);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        const toast = vi.spyOn(b.store.ui, 'toast');
        tapTray(b.store, b.tray(), b.tray()[0]!.id, ANN);
        expect(toast.mock.calls[0]![0]).toBe('trip.pdf is on another device.');
        // Alone, there is nothing to send.
        toast.mockClear();
        expect(await askWithoutCloud(b.store, b.d, ANN, REED)).toBe(false);
        expect(toast.mock.calls[0]![0]).toBe('trip.pdf is on another device.');
        b.d.setText(ANN, REED, 'look');
        const ask = vi.spyOn(b.store.ui, 'confirm').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
        expect(await askWithoutCloud(b.store, b.d, ANN, REED)).toBe(false);
        expect(await askWithoutCloud(b.store, b.d, ANN, REED)).toBe(true);
        // A second Enter does not answer it.
        expect(ask.mock.calls[0]![0]).toMatchObject({ title: 'Send without the file?', text: 'trip.pdf is on another device.', safeFocus: true });
        const said = vi.spyOn(b.store, 'send').mockImplementation(() => undefined);
        const sent = vi.spyOn(b.store, 'sendFile');
        b.d.send(ANN, REED);
        expect(said.mock.calls.map((c) => c[0])).toEqual(['look']);
        expect(sent).not.toHaveBeenCalled();
        expect(states(b.tray())).toEqual(['trip.pdf:away']);
        expect(states(a.tray())).toEqual(['trip.pdf:here']);
    });
});

describe('what is not kept', () => {
    it('no entry and no upload where the account\u2019s store is this device\u2019s alone, or not read', async () => {
        const a = await device(undefined, REED);
        const request = a.backend.request;
        a.backend.request = ((m: string, n: string, x: never) => (m === 'sync' && n === 'status' ? Promise.resolve({ state: 'local' }) : request(m, n, x))) as typeof a.backend.request;
        a.d.attach(ANN, REED, [file()]);
        await settle();
        await a.store.openChat(PAVEL);
        await settle();
        expect(a.entries()).toEqual([]);
        expect(a.uploads).toEqual([]);
        expect(states(a.tray())).toEqual(['trip.pdf:here']);
        a.backend.request = request;
        vi.spyOn(syncStore(a.store), 'loaded').mockReturnValue(false);
        a.d.attach(ANN, PAVEL, [file()]);
        await settle();
        expect(a.entries()).toEqual([]);
    });

    it('no secret chat\u2019s, and none is shown there', async () => {
        const a = await device();
        const secret = a.store.state.chats.find((c) => c.kind === 'secret' || c.kind === 'mtproto')!;
        a.d.attach(ANN, secret.jid, [file()]);
        await settle();
        expect(a.entries()).toEqual([]);
        a.backend.notify('mock', 'syncRemote', { acc: ANN, key: `${DRAFT_FILES}${secret.jid}/0123456789abcdef`, value: JSON.stringify({ name: 'x', size: 1 }) } as never);
        await settle();
        expect(a.tray(secret.jid)).toHaveLength(1);
    });

    it(`more than ${CHAT_MAX} of a draft or ${ACCOUNT_MAX} of an account: shown here, no entry, no word`, async () => {
        const a = await device();
        const toast = vi.spyOn(a.store.ui, 'toast');
        a.d.attach(ANN, PAVEL, Array.from({ length: CHAT_MAX + 2 }, (_, i) => file(`${i}.pdf`)));
        await until(() => expect(a.entries()).toHaveLength(CHAT_MAX));
        const others = a.store.state.chats.filter((c) => c.jid !== PAVEL && c.kind !== 'secret' && c.kind !== 'mtproto' && !c.self).slice(0, 5);
        expect(others).toHaveLength(5);
        for (const c of others) a.d.attach(ANN, c.jid, Array.from({ length: CHAT_MAX }, (_, n) => file(`${n}.pdf`)));
        await until(() => expect(a.entries()).toHaveLength(ACCOUNT_MAX));
        await settle();
        expect(a.entries()).toHaveLength(ACCOUNT_MAX);
        // One of a chat that is not on the list any more takes nobody's place.
        const { chats } = a.store.state;
        Object.assign(a.store.state, { chats: chats.filter((c) => c.jid !== others[0]!.jid) });
        a.d.attach(ANN, 'new@example.net', [file('more.pdf')]);
        await until(() => expect(a.entries()).toHaveLength(ACCOUNT_MAX + 1));
        Object.assign(a.store.state, { chats });
        expect(a.tray()).toHaveLength(CHAT_MAX + 2);
        expect(toast).not.toHaveBeenCalled();
    });
});

describe('an entry is input', () => {
    const LINK = `aesgcm://up.example/x#${'ab'.repeat(44)}`;
    const HASH = `${'A'.repeat(43)}=`;
    const read = (o: unknown) => readEntry(JSON.stringify(o));

    it('nothing that is no file', () => {
        for (const o of [null, [], 'x', {}, { name: 'a' }, { name: 'a', size: 0 }, { name: 'a', size: '8' }, { name: 'a', size: -1 }]) expect(read(o)).toBeNull();
        expect(readEntry('{')).toBeNull();
    });

    it('a link of a sealed file over https alone, with a hash, no larger than what goes up', () => {
        const ok = { name: 'a', size: 8, url: LINK, hash: HASH, link: true };
        expect(read(ok)).toMatchObject({ url: LINK, link: true });
        for (const bad of [
            { url: 'https://up.example/x' },
            { url: 'aesgcm://up.example/x' },
            { url: 'aescbc://up.example/x#aa' },
            { url: 'javascript:alert(1)' },
            { url: 'file:///etc/passwd' },
            { url: `aesgcm:///x#${'ab'.repeat(44)}` },
            { url: 7 },
            { hash: '' },
            { hash: 'x' },
            { size: UP_MAX + 1 },
        ])
            expect(read({ ...ok, ...bad })).toMatchObject({ url: '', hash: '', link: false });
    });

    it('names, types and pictures bounded as a received file\u2019s', () => {
        expect(read({ name: '../../etc/pass\u202ewd\n', size: 1 })!.name).toBe('passwd');
        expect(read({ name: 'C:\\x\\..hidden', size: 1 })!.name).toBe('hidden');
        expect(read({ name: '', size: 1 })!.name).toBe('file');
        expect(read({ name: 'x'.repeat(5000), size: 1 })!.name).toHaveLength(120);
        expect(read({ name: 'a', size: 1, type: 'text/html"><b' })!.type).toBe('application/octet-stream');
        const pic = 'data:image/webp;base64,AAAA';
        expect(read({ name: 'a', size: 1, thumb: pic })!.thumb).toBe(pic);
        for (const thumb of ['data:image/svg+xml;base64,AAAA', 'https://x/y.png', `data:image/webp;base64,${'A'.repeat(5000)}`]) expect(read({ name: 'a', size: 1, thumb })!.thumb).toBe('');
    });
});

describe('the tile', () => {
    it('says where the file is, and keeps its cross; a tap on one that is not here says it whole', async () => {
        const el = document.createElement('aim-composer') as AimComposer;
        const q = (cloud: QueuedFile['cloud']) => ({ id: String(cloud), file: file(), name: 'trip.pdf', size: 8, mime: 'application/pdf', preview: '', ...(cloud ? { cloud } : {}) });
        el.tray = [q('up'), q('away'), q('gone'), q('lost')];
        document.body.appendChild(el);
        await el.updateComplete;
        const tiles = [...el.shadowRoot!.querySelectorAll('.tile')];
        expect(tiles.map((t) => t.querySelector('.where')?.textContent ?? '')).toEqual(['8 B', 'Not here yet', 'Not on the server', 'Attach it again']);
        expect(tiles.every((t) => !!t.querySelector('button.x'))).toBe(true);
    });
});

/** Send as the composer does (chat-view.ts #fileGate): what is not here first, then the words and the tray. */
async function press(x: Device, jid = PAVEL): Promise<boolean> {
    const was = x.tray(jid);
    await x.d.files!.ready(ANN, jid);
    if (tookOut(x.store, x.d, ANN, jid, was)) return false;
    if (!(await askWithoutCloud(x.store, x.d, ANN, jid))) return false;
    x.d.send(ANN, jid);
    return true;
}

/** Every send of a file, as the backend was told: its links and names. */
function sends(x: Device) {
    const out: Array<{ urls: string[]; names: string[]; caption: string }> = [];
    const note = (n: string, a: Record<string, unknown>) => {
        if (n !== 'send_file' && n !== 'send_album') return;
        const files = n === 'send_album' ? (a.files as Array<Record<string, unknown>>) : [a];
        out.push({ urls: files.map((f) => String(f.url ?? '')), names: files.map((f) => String(f.name)), caption: String(a.caption ?? '') });
    };
    const { request, notify } = x.backend;
    x.backend.request = ((m: string, n: string, a: never) => (m === 'message' && note(n, a), request(m, n, a))) as typeof x.backend.request;
    x.backend.notify = (m, n, a) => (m === 'message' && note(n, (a ?? {}) as never), notify(m, n, a));
    return out;
}
const link = (x: Device) => x.entry()!.url;
/** A pair with the file up for the draft, ready to go from either. */
async function drafted(chat = PAVEL): Promise<[Device, Device]> {
    const [a, b] = await two(chat);
    a.d.attach(ANN, chat, [file()]);
    await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
    await leave(a, chat);
    await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
    return [a, b];
}

/*
 * What lets the draft's copy be deleted at all: `written` and `sent` are
 * looked at after every test of this file too.
 */
describe('no message ever carries an entry\u2019s link', () => {
    const ROOM = 'tacky@conference.another.im';
    const CHATS: Array<[string, () => string]> = [
        ['OMEMO', () => PAVEL],
        ['in the clear', () => REED],
        ['an encrypted room', () => ROOM],
        ['a room with encryption off', () => ROOM],
        ['a private chat of a room', () => `${ROOM}/kalev`],
        ['Saved messages', () => ANN],
    ];
    const cases = CHATS.flatMap(([name, of]) => (['the device that has it', 'the other'] as const).flatMap((who) => [1, 2].map((n) => [name, who, n, of] as const)));

    it.each(cases)('%s, sent from %s, %i file(s)', async (name, who, n, of) => {
        const [a, b] = await two();
        const chat = of();
        if (/off|private/.test(name)) for (const x of [a, b]) x.store.api.omemoSetEnabled(ANN, chat, false);
        const sealed = !!(await a.store.api.messageUploadEncrypt(ANN, chat));
        if (name !== 'Saved messages') expect(sealed).toBe(name === 'OMEMO' || name === 'an encrypted room');
        await a.store.openChat(chat);
        await b.store.openChat(chat);
        const files = Array.from({ length: n }, (_, i) => file(`${i}.pdf`, `number ${i}`));
        a.d.attach(ANN, chat, files);
        await until(() => expect(b.tray(chat)).toHaveLength(n));
        await leave(a, chat);
        await until(() => expect(states(b.tray(chat))).toEqual(files.map((f) => `${f.name}:up`)));
        expect(written.size).toBe(n);
        const x = who === 'the other' ? b : a;
        const out = sends(x);
        expect(await press(x, chat)).toBe(true);
        await until(() => expect(out.flatMap((o) => o.urls)).toHaveLength(n));
        await until(() => expect([a.tray(chat), b.tray(chat), a.entries(), b.entries()]).toEqual([[], [], [], []]));
        expect(out.flatMap((o) => o.urls).map((u) => u.startsWith('aesgcm:'))).toEqual(Array(n).fill(sealed));
        expect(sent.size).toBe(n);
        // The copies went, and what the messages point to is all that is left.
        await until(() => expect(deleted.filter((u) => written.has(u)).sort()).toEqual([...written].sort()));
        await until(() => expect([...server.keys()].sort()).toEqual([...sent].sort()));
    });

    it('in an app, where libtacky puts the files up', async () => {
        for (const chat of [PAVEL, REED]) {
            const a = await device(new MockTransport({ autoScript: false, hostUploads: true }), chat);
            written.clear();
            sent.clear();
            deleted = [];
            a.d.attach(ANN, chat, [file()]);
            await until(() => expect(a.entries()).toHaveLength(1));
            await leave(a, chat);
            expect(written.size).toBe(1);
            a.d.send(ANN, chat);
            await until(() => expect(a.entries()).toEqual([]));
            expect(deleted).toEqual([...written]);
            expect([...sent].filter((u) => written.has(u))).toEqual([]);
        }
    });
});

describe('Send, from the other device', () => {
    it('an encrypted chat: fetched, checked and put up anew, sealed with a key of its own', async () => {
        const [, b] = await drafted();
        const url = link(b);
        const out = sends(b);
        b.d.setText(ANN, PAVEL, 'look');
        expect(await press(b)).toBe(true);
        expect(b.tray()).toEqual([]);
        await until(() => expect(out).toMatchObject([{ names: ['trip.pdf'], caption: 'look' }]));
        expect(gets).toHaveLength(1);
        expect(out[0]!.urls[0]).toMatch(/^aesgcm:/);
        expect(out[0]!.urls[0]!.split('#')[1]).not.toBe(url.split('#')[1]);
        await until(() => expect(b.entries()).toEqual([]));
    });

    it('a chat in the clear: fetched and put up as it is', async () => {
        const [a, b] = await drafted(REED);
        const out = sends(b);
        expect(await press(b, REED)).toBe(true);
        await until(() => expect(out).toHaveLength(1));
        expect(gets).toHaveLength(1);
        expect(out[0]!.urls[0]).toMatch(/^https?:/);
        expect(new TextDecoder().decode(server.get(pathOf(out[0]!.urls[0]!)))).toBe('the trip');
        await until(() => expect(a.tray()).toEqual([]));
    });

    it('several to fetch come one after another', async () => {
        const [a, b] = await two(REED);
        a.d.attach(ANN, REED, [file('1.pdf'), file('2.pdf')]);
        await a.store.openChat(PAVEL);
        await until(() => expect(states(b.tray())).toEqual(['1.pdf:up', '2.pdf:up']));
        await b.d.files!.ready(ANN, REED);
        expect(gets).toHaveLength(2);
        expect(together).toBe(1);
    });

    it.each([
        ['404', 'trip.pdf is no longer on the server.', () => server.clear()],
        // ejabberd's 404 has no CORS header: to the page it is no answer.
        ['no answer', 'Could not load trip.pdf', () => void (down = true)],
    ])('the file gone (%s): said, nothing is sent, the words stay', async (_why, text, go) => {
        for (const chat of [PAVEL, REED]) {
            server.clear();
            down = false;
            const [a, b] = await drafted(chat);
            await a.backend.stop();
            go();
            const said = vi.spyOn(b.store, 'send');
            const out = sends(b);
            const toast = vi.spyOn(b.store.ui, 'toast');
            const ask = vi.spyOn(b.store.ui, 'confirm').mockResolvedValue(false);
            // Alone: nothing to send.
            expect(await press(b, chat)).toBe(false);
            expect(toast.mock.calls.at(-1)![0]).toBe(text);
            b.d.setText(ANN, chat, 'look');
            expect(await press(b, chat)).toBe(false);
            expect(ask.mock.calls[0]![0]).toMatchObject({ title: 'Send without the file?', text });
            await settle();
            expect(said).not.toHaveBeenCalled();
            expect(out).toEqual([]);
            expect(b.d.get(ANN, chat).text).toBe('look');
            expect(b.tray()).toHaveLength(1);
        }
    });

    it('taken out on the other device while Send fetches it: said, and the words do not go alone', async () => {
        const [a, b] = await drafted();
        b.d.setText(ANN, PAVEL, 'look');
        const toast = vi.spyOn(b.store.ui, 'toast');
        const said = vi.spyOn(b.store, 'send');
        const out = sends(b);
        let go!: () => void;
        holdGet = new Promise((r) => (go = r));
        const going = press(b);
        a.d.unattach(ANN, PAVEL, a.tray()[0]!.id);
        await until(() => expect(b.tray()).toEqual([]));
        go();
        expect(await going).toBe(false);
        expect(toast.mock.calls.map((c) => c[0])).toEqual(['trip.pdf is no longer on the server.']);
        await settle();
        expect(said).not.toHaveBeenCalled();
        expect(out).toEqual([]);
        expect(b.d.get(ANN, PAVEL).text).toBe('look');
        expect(b.tray()).toEqual([]);
    });

    it('the same, the file found missing before the cross is heard of: asked, and its entry is not written again', async () => {
        const [a, b] = await drafted();
        b.d.setText(ANN, PAVEL, 'look');
        const ask = vi.spyOn(b.store.ui, 'confirm').mockResolvedValue(false);
        server.clear();
        expect(await press(b)).toBe(false);
        expect(ask).toHaveBeenCalledTimes(1);
        a.d.unattach(ANN, PAVEL, a.tray()[0]!.id);
        await settle(GONE_AFTER + 300);
        expect([a.entries(), b.entries(), a.tray(), b.tray()]).toEqual([[], [], [], []]);
        expect(b.d.get(ANN, PAVEL).text).toBe('look');
    });

    it('with a file of here, as one album', async () => {
        const [a, b] = await drafted();
        const out = sends(b);
        b.d.attach(ANN, PAVEL, [file('mine.pdf', 'mine')]);
        expect(await press(b)).toBe(true);
        await until(() => expect(out).toHaveLength(1));
        expect(out[0]!.names).toEqual(['trip.pdf', 'mine.pdf']);
        await until(() => expect(a.tray()).toEqual([]));
        await until(() => expect(b.entries()).toEqual([]));
    });

    it('from both at the same moment: two messages, each with an upload of its own; the copy goes', async () => {
        const [a, b] = await drafted();
        const [fromA, fromB] = [sends(a), sends(b)];
        await b.d.files!.ready(ANN, PAVEL);
        a.d.send(ANN, PAVEL);
        b.d.send(ANN, PAVEL);
        await until(() => expect([fromA.length, fromB.length]).toEqual([1, 1]));
        await until(() => expect([a.entries(), b.entries()]).toEqual([[], []]));
        expect([a.tray(), b.tray()]).toEqual([[], []]);
        expect(sent.size).toBe(2);
        await until(() => expect([...server.keys()].sort()).toEqual([...sent].sort()));
    });

    it('a page that ends before libtacky has the row: the file is in the draft again, its copy too; after it, not', async () => {
        const [, b] = await drafted();
        const { request } = b.backend;
        b.backend.request = ((m: string, n: string, x: never) => (m === 'message' && n === 'send_file' ? new Promise(() => {}) : request(m, n, x))) as typeof b.backend.request;
        expect(await press(b)).toBe(true);
        await settle();
        expect(b.tray()).toEqual([]);
        expect(b.entries()).toHaveLength(1);
        expect(deleted).toEqual([]);
        await b.backend.stop();
        const c = await device(b.transport);
        await until(() => expect(states(c.tray())).toEqual(['trip.pdf:up']));
        expect(await press(c)).toBe(true);
        await until(() => expect(c.entries()).toEqual([]));
        await c.backend.stop();
        const d = await device(c.transport);
        await settle(300);
        expect(d.tray()).toEqual([]);
    });
});

describe('the copy goes after a Send only once the message has its own', () => {
    it('in an app: not while the row still goes up, nor when that failed; then the copy, and the entry after it', async () => {
        const a = await device(new MockTransport({ autoScript: false, hostUploads: true }), REED);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await leave(a, REED);
        a.transport.uploadFailure = 'PUT: 500';
        a.d.send(ANN, REED);
        const row = () => a.store.state.messages.find((m) => m.is_outgoing && m.content?.attachments?.[0]?.name === 'trip.pdf');
        await until(() => expect(row()?.server_status).toBe('failed'));
        await settle();
        expect(a.entries()).toHaveLength(1);
        expect(deleted).toEqual([]);
        expect(a.tray()).toEqual([]);
        a.transport.uploadFailure = '';
        const order: string[] = [];
        const { request } = a.backend;
        a.backend.request = ((m: string, n: string, x: { key?: string }) => {
            if (n === 'delete_upload' || (m === 'sync' && n === 'delete' && String(x.key).startsWith(DRAFT_FILES))) order.push(n);
            return request(m, n, x as never);
        }) as typeof a.backend.request;
        a.store.api.messageRetryUpload(ANN, REED, keyOf(row()!));
        await until(() => expect(a.entries()).toEqual([]));
        expect(order).toEqual(['delete_upload', 'delete']);
        expect(deleted).toEqual([...written]);
    });

    it('nor by an app that starts and finds the row not up yet; and the file is not in the draft twice', async () => {
        const a = await device(new MockTransport({ autoScript: false, hostUploads: true }), REED);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await leave(a, REED);
        a.transport.uploadFailure = 'PUT: 500';
        a.d.send(ANN, REED);
        const row = (x: Device) => x.store.state.messages.find((m) => m.is_outgoing && m.content?.attachments?.[0]?.name === 'trip.pdf');
        await until(() => expect(row(a)?.server_status).toBe('failed'));
        await a.backend.stop();
        const b = await device(a.transport, REED);
        await settle(400);
        expect(b.tray()).toEqual([]);
        expect(b.entries()).toHaveLength(1);
        expect(deleted).toEqual([]);
        b.transport.uploadFailure = '';
        b.store.api.messageRetryUpload(ANN, REED, keyOf(row(b)!));
        await until(() => expect(b.entries()).toEqual([]));
        expect(deleted).toEqual([...written]);
    });

    it('the server not answering: the entry goes all the same, for no other device to send the file again', async () => {
        const a = await device();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await leave(a);
        vi.spyOn(a.store.api, 'fileDeleteUpload').mockReturnValue(new Promise(() => {}));
        a.d.send(ANN, PAVEL);
        await until(() => expect(sent.size).toBe(1));
        await until(() => expect(a.entries()).toEqual([]));
        expect(a.store.api.fileDeleteUpload).toHaveBeenCalledTimes(1);
    });
});

describe('the cross', () => {
    const out = (x: Device, jid = PAVEL) => x.d.unattach(ANN, jid, x.tray(jid)[0]!.id);

    it.each([
        ['OMEMO', PAVEL, 'a'],
        ['OMEMO', PAVEL, 'b'],
        ['the clear', REED, 'a'],
        ['the clear', REED, 'b'],
    ] as const)('in %s (%s) on device %s: off both, and off the server at once', async (_n, chat, who) => {
        const [a, b] = await drafted(chat);
        const t0 = Date.now();
        out(who === 'a' ? a : b, chat);
        await until(() => expect([a.tray(), b.tray(), a.entries(), b.entries()]).toEqual([[], [], [], []]));
        // The copy, and the tray's own upload of the device that had one.
        await until(() => expect([...server.keys()]).toEqual([]));
        expect(Date.now() - t0).toBeLessThan(3000);
        expect(deleted).toEqual(expect.arrayContaining([...written]));
        expect(new Set(deleted).size).toBe(deleted.length);
    });

    it('not connected: once it is again', async () => {
        const [a] = await drafted();
        a.backend.notify('conn', 'set_online', { online: 0 } as never);
        await until(() => expect(a.store.state.connState[ANN]).not.toBe('connected'));
        out(a);
        await settle();
        expect(a.tray()).toEqual([]);
        expect(deleted).toEqual([]);
        a.backend.notify('conn', 'set_online', { online: 1 } as never);
        await until(() => expect([...server.keys()]).toEqual([]));
    });

    it('the connection lost under the question: asked once more; a refusal is quiet, and is not', async () => {
        const [a] = await drafted();
        const toast = vi.spyOn(a.store.ui, 'toast');
        const url = pathOf(a.entry()!.url);
        const asked: string[] = [];
        vi.spyOn(a.store.api, 'fileDeleteUpload').mockImplementation(async (_acc, u) => {
            asked.push(pathOf(u));
            if (asked.filter((x) => x === url).length === 1 && pathOf(u) === url) {
                a.store.state.connState = { ...a.store.state.connState, [ANN]: 'offline' };
                throw new Error('connection lost');
            }
            throw new Error('delete refused: forbidden');
        });
        out(a);
        await settle();
        expect(asked.filter((x) => x === url)).toHaveLength(1);
        a.transport.emitForTest('conn', 'State', { acc: ANN, state: 'connected' });
        await until(() => expect(asked.filter((x) => x === url)).toHaveLength(2));
        await settle();
        expect(asked.filter((x) => x === url)).toHaveLength(2);
        expect(toast).not.toHaveBeenCalled();
    });

    it.each(['here', 'there'])('as the copy goes up, taken out %s: broken off, and what may have landed is taken off', async (where) => {
        const [a, b] = await two(REED);
        hold = new Promise(() => {});
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(b.tray()).toHaveLength(1));
        await a.store.openChat(PAVEL);
        await until(() => expect(bodies).toHaveLength(1));
        out(where === 'here' ? a : b, REED);
        await until(() => expect(deleted).toEqual([pathOf(bodies[0]!.url)]));
        expect(server.size).toBe(0);
    });

    it.each(['here', 'there'])('as the tray\u2019s own upload goes up, taken out %s: the same', async (where) => {
        const [a, b] = await two();
        hold = new Promise(() => {});
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(bodies).toHaveLength(1));
        await until(() => expect(b.tray()).toHaveLength(1));
        out(where === 'here' ? a : b);
        await until(() => expect(deleted).toEqual([pathOf(bodies[0]!.url)]));
        expect(server.size).toBe(0);
    });

    it('a Send breaks the copy\u2019s upload off, and what landed of it goes', async () => {
        const a = await device(undefined, REED);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        hold = new Promise(() => {});
        await a.store.openChat(PAVEL);
        await until(() => expect(bodies).toHaveLength(1));
        await a.store.openChat(REED);
        hold = null;
        a.d.send(ANN, REED);
        await until(() => expect(a.entries()).toEqual([]));
        expect(deleted).toEqual([pathOf(bodies[0]!.url)]);
        expect([...server.keys()]).toEqual([...sent]);
    });

    it('a picture edited: the one it replaces is taken off too', async () => {
        const [a, b] = await drafted();
        const was = a.entry()!.url;
        a.d.replace(a.tray()[0]!.id, file('edited.pdf'));
        await until(() => expect(states(b.tray())).toEqual(['edited.pdf:away']));
        await until(() => expect(deleted).toContain(pathOf(was)));
    });

    it('sent here while it is taken out there: the message keeps its file', async () => {
        const [a, b] = await drafted();
        a.d.send(ANN, PAVEL);
        out(b);
        await until(() => expect(sent.size).toBe(1));
        await until(() => expect([a.entries(), b.entries()]).toEqual([[], []]));
        await until(() => expect([...server.keys()]).toEqual([...sent]));
    });
});

describe('nothing else takes the copy off the server', () => {
    it('a chat removed, a draft moved, an entry gone, the store read anew', async () => {
        const NEW = 'pavel2@another.im';
        const [a, b] = await drafted();
        const copy = pathOf(a.entry()!.url);
        for (const x of [a, b]) x.transport.emitForTest('chatlist', 'Moved', { acc: ANN, from: PAVEL, to: NEW });
        await until(() => expect(states(b.tray(NEW))).toEqual(['trip.pdf:up']));
        await syncStore(b.store).load(ANN, true);
        await settle();
        expect(deleted).toEqual([]);
        chatActions(b.store).removeContactAndClose(ANN, NEW);
        await until(() => expect(a.tray(NEW)).toEqual([]));
        await settle();
        expect(deleted).not.toContain(copy);
        expect(server.has(copy)).toBe(true);
    });

    it('one another entry names', async () => {
        const [a] = await drafted();
        const [key, was] = a.entries()[0]!;
        a.backend.notify('mock', 'syncRemote', { acc: ANN, key: key.replace(/[^/]*$/, '0123456789abcdef'), value: was.value } as never);
        await until(() => expect(a.tray()).toHaveLength(2));
        const copy = pathOf(link(a));
        a.d.unattach(ANN, PAVEL, a.tray()[0]!.id);
        await settle();
        expect(deleted).not.toContain(copy);
        a.d.unattach(ANN, PAVEL, a.tray()[0]!.id);
        await until(() => expect(deleted).toContain(copy));
    });
});

describe('beside 0.11-rc2', () => {
    /** An entry as rc2 writes it in an encrypted chat: its link is the chat's own upload, which rc2 sends. */
    async function old(): Promise<{ b: Device; url: string; key: string }> {
        const [a, b] = await drafted();
        const [key, v] = a.entries()[0]!;
        const url = link(a);
        await a.backend.stop();
        const o = { ...(JSON.parse(v.value) as object), link: true, clean: true };
        b.backend.notify('mock', 'syncRemote', { acc: ANN, key, value: JSON.stringify(o) } as never);
        await until(() => expect(b.entry()!.link).toBe(true));
        deleted = [];
        return { b, url, key };
    }

    it('its file taken out here: the entry goes, the upload stays; a message may point to it', async () => {
        const { b, url } = await old();
        b.d.unattach(ANN, PAVEL, b.tray()[0]!.id);
        await settle();
        expect(b.entries()).toEqual([]);
        expect(deleted).toEqual([]);
        expect(server.has(pathOf(url))).toBe(true);
    });

    it('sent from here: fetched and put up anew, its upload stays', async () => {
        const { b, url } = await old();
        const out = sends(b);
        expect(await press(b)).toBe(true);
        await until(() => expect(b.entries()).toEqual([]));
        expect(out[0]!.urls[0]).not.toBe(url);
        expect(deleted).toEqual([]);
        expect(server.has(pathOf(url))).toBe(true);
    });

    it('moved here it is still rc2\u2019s', async () => {
        const { b, url } = await old();
        b.transport.emitForTest('chatlist', 'Moved', { acc: ANN, from: PAVEL, to: 'pavel2@another.im' });
        await until(() => expect(b.tray('pavel2@another.im')).toHaveLength(1));
        expect(b.entry()).toMatchObject({ link: true, url });
    });

    it('what is written here says no link that rc2 would send', async () => {
        const [a] = await drafted();
        expect(JSON.parse(a.entries()[0]![1].value)).not.toHaveProperty('link');
    });
});

describe('a share the shell holds', () => {
    it('goes up for the draft by libtacky, moved once; in the clear it stays on this device', async () => {
        const t = new MockTransport({ autoScript: false, hostUploads: true });
        const adopt = vi.fn(async (_path: string, name: string) => {
            await settle(20);
            return `/outbox/adopted-${name}`;
        });
        t.files.adopt = adopt;
        const a = await device(t);
        const up = vi.spyOn(a.store.api, 'messageUploadFile').mockImplementation(async () => ({ url: `aesgcm://up.example/${++seq}#${'cd'.repeat(44)}`, hash: `${'A'.repeat(43)}=`, encrypt: true }) as never);
        const share = () => heldFile('clip.mp4', 'video/mp4', { path: '/cache/incoming/v1/0', share: 'v1', size: 5000, durationMs: 0 });
        a.d.attach(ANN, PAVEL, [share()]);
        await leave(a);
        expect(a.entry()).toMatchObject({ name: 'clip.mp4', size: 5000, link: false });
        await until(() => expect(up.mock.calls.map((c) => c[2]), JSON.stringify([up.mock.calls, a.entries(), adopt.mock.calls, a.uploads])).toEqual(['/outbox/adopted-clip.mp4', '/outbox/adopted-clip.mp4']));
        expect(adopt).toHaveBeenCalledTimes(1);
        expect(up.mock.calls.every((c) => c[5] === true)).toBe(true);
        a.d.unattach(ANN, PAVEL, a.tray()[0]!.id);
        await until(() => expect(deleted).toHaveLength(2));
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        a.d.attach(ANN, REED, [share()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await settle();
        expect(a.entry()!.url).toBe('');
        expect(adopt).toHaveBeenCalledTimes(1);
    });
});

describe('the asking for a deletion', () => {
    /** A file up for the draft, taken out with the server answering `answers` in turn, then with a yes. */
    async function crossed(...answers: string[]) {
        const a = await device(undefined, REED);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await leave(a, REED);
        const ask = vi.spyOn(a.store.api, 'fileDeleteUpload').mockImplementation(async () => {
            const no = answers.shift();
            if (no) throw new Error(no);
            return '';
        });
        vi.useFakeTimers({ shouldAdvanceTime: true });
        a.d.unattach(ANN, REED, a.tray()[0]!.id);
        await vi.advanceTimersByTimeAsync(1000);
        expect(ask).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(3_600_000);
        return ask.mock.calls.length;
    }

    it.each([
        ['no answer in time', ['no reply in 30000ms -- the backend must answer every token', 'delete refused: remote-server-timeout: No response from the server'], 3],
        ['a locked store', [Backend.TIER_CLOSED], 2],
        ['a service not found once, for want of an answer', ['unsupported'], 2],
        ['a server that does not offer it', ['unsupported', 'unsupported', 'unsupported'], 2],
        ['a refusal', ['delete refused: forbidden: not yours'], 1],
        ['a libtacky that has it not', ['unknown method'], 1],
    ])('%s: %j, asked %i times', async (_why, answers, times) => {
        expect(await crossed(...answers)).toBe(times);
    });
});

describe('what the second reader found', () => {
    it('a file crossed there as its copy lands here does not come back', async () => {
        const late: { fromB?: Array<() => void> | null } = {};
        const [a, b] = await two(REED, late);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(b.tray()).toHaveLength(1));
        let go!: () => void;
        hold = new Promise((r) => (go = r));
        await a.store.openChat(PAVEL);
        await until(() => expect(puts).toBe(1));
        late.fromB = [];
        b.d.unattach(ANN, REED, b.tray()[0]!.id);
        go();
        await until(() => expect(written.size).toBe(1));
        // The older deletion loses to the newer write, as in libtacky; the second one wins.
        await until(() => expect(late.fromB).toHaveLength(2));
        late.fromB![1]!();
        await until(() => expect([a.tray(), b.tray(), a.entries(), b.entries()]).toEqual([[], [], [], []]));
        await until(() => expect(server.size).toBe(0));
    });

    it('nor does one sent there', async () => {
        const [a, b] = await drafted();
        const [key, was] = b.entries()[0]!;
        expect(await press(b)).toBe(true);
        await until(() => expect(b.entries()).toEqual([]));
        await until(() => expect(a.tray()).toEqual([]));
        b.backend.notify('mock', 'syncRemote', { acc: ANN, key, value: was.value } as never);
        await settle();
        expect([b.tray(), b.entries()]).toEqual([[], []]);
    });

    it('a copy whose PUT failed by itself may have landed: it is taken off, and the next one goes elsewhere', async () => {
        const a = await device(undefined, REED);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        refuse = new Error('the request failed');
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await a.store.openChat(PAVEL);
        await until(() => expect(deleted).toEqual([pathOf(bodies[0]!.url)]));
        refuse = null;
        await a.store.openChat(REED);
        await a.store.openChat(PAVEL);
        await until(() => expect(a.entry()!.url).toBeTruthy());
        expect(deleted).not.toContain(pathOf(a.entry()!.url));
    });

    it('an upload the connection cuts is tried six times, not for ever', async () => {
        const a = await device(undefined, REED);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const slot = vi.spyOn(a.store.api.wire.file, 'slot').mockImplementation((async () => {
            a.transport.emitForTest('conn', 'State', { acc: ANN, state: 'offline' });
            throw new Error('the connection went');
        }) as never);
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await a.store.openChat(PAVEL);
        for (let i = 0; i < 9; i++) {
            await settle(40);
            a.transport.emitForTest('conn', 'State', { acc: ANN, state: 'connected' });
        }
        await settle(40);
        expect(slot).toHaveBeenCalledTimes(6);
    });

    it('two pictures of one name, the page ending as the second still goes up: the first\u2019s row is not the second\u2019s', async () => {
        const a = await device();
        const png = (n: number) => new File([new Uint8Array(n).fill(7)], 'image.png', { type: 'image/png' });
        let first!: () => void;
        const one = new Promise<void>((r) => (first = r));
        // The first's own upload; the second's own, not its copy.
        holdOne = (n, before) => (n === 50 + 16 ? one : n === 90 + 16 && before === 0 ? new Promise(() => {}) : null);
        a.d.attach(ANN, PAVEL, [png(50)]);
        await until(() => expect(bodies).toHaveLength(1));
        a.d.send(ANN, PAVEL);
        a.d.attach(ANN, PAVEL, [png(90)]);
        await until(() => expect(bodies).toHaveLength(2));
        await a.store.openChat(REED);
        const big = () => a.entries().map(([, v]) => readEntry(v.value)!).find((e) => e.size === 90);
        await until(() => expect(big()?.url).toBeTruthy());
        await a.store.openChat(PAVEL);
        const copy = pathOf(big()!.url);
        a.d.send(ANN, PAVEL);
        first();
        await until(() => expect(sent.size).toBe(1));
        await until(() => expect(a.entries()).toHaveLength(1));
        // The page is done with the first, and says so before it ends.
        await until(() => expect(JSON.parse(a.store.settings.get('file_words', '[]'))).toHaveLength(1));
        await settle();
        await a.backend.stop();
        holdOne = null;
        const b = await device(a.transport);
        await until(() => expect(states(b.tray())).toEqual(['image.png:up']));
        expect(b.tray()[0]!.size).toBe(90);
        expect(deleted).not.toContain(copy);
        // And sent now, it is done with.
        expect(await press(b)).toBe(true);
        await until(() => expect(b.entries()).toEqual([]));
    });

    it('a page that ends after libtacky has the row and before it could say so: found by its address, not shown again', async () => {
        const a = await device();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await leave(a);
        const { request } = a.backend;
        let ended: Promise<void> | null = null;
        a.backend.request = ((m: string, n: string, x: never) => {
            const answer = request(m, n, x);
            // The page ends as libtacky has been told, before it hears a word of it.
            if (m === 'message' && n === 'send_file') setTimeout(() => (ended = a.backend.stop()), 0);
            return answer;
        }) as typeof a.backend.request;
        a.d.send(ANN, PAVEL);
        await until(() => expect(ended).toBeTruthy());
        await ended;
        expect(sent.size).toBe(1);
        const b = await device(a.transport);
        await until(() => expect(b.entries()).toEqual([]));
        expect(b.tray()).toEqual([]);
    });
});

describe('a share the shell moved for its draft', () => {
    async function moved(up: { url: string; hash: string } | null = null) {
        const t = new MockTransport({ autoScript: false, hostUploads: true });
        t.files.adopt = vi.fn(async (_path: string, name: string) => `/outbox/adopted-${name}`);
        const a = await device(t);
        vi.spyOn(a.store.api, 'messageUploadFile').mockImplementation(async () => ({ url: `aesgcm://up.example/${++seq}#${'cd'.repeat(44)}`, hash: `${'A'.repeat(43)}=`, ...up, encrypt: true }) as never);
        // Not put up by the tray: the chat had not said yet.
        const enc = vi.spyOn(a.store.api, 'messageUploadEncrypt').mockResolvedValue(false as never);
        a.d.attach(ANN, PAVEL, [heldFile('clip.mp4', 'video/mp4', { path: '/cache/incoming/v1/0', share: 'v1', size: 5000, durationMs: 0 })]);
        await settle();
        enc.mockResolvedValue(true as never);
        await leave(a);
        return a;
    }

    it('is held from the outbox\u2019s trim until its tile leaves the tray', async () => {
        const a = await moved();
        await settle();
        expect(outbox(a.store).held).toEqual(['/outbox/adopted-clip.mp4']);
        a.d.unattach(ANN, PAVEL, a.tray()[0]!.id);
        expect(outbox(a.store).held).toEqual([]);
    });

    it('and, sent, for as long as the page\u2019s row has it', async () => {
        const a = await moved();
        let up!: () => void;
        vi.spyOn(a.store.api, 'messageUploadEncrypt').mockReturnValue(new Promise((r) => (up = () => r(true as never))));
        a.d.send(ANN, PAVEL);
        expect(a.tray()).toEqual([]);
        expect(outbox(a.store).held).toEqual(['/outbox/adopted-clip.mp4']);
        up();
        a.store.cancelUpload(a.store.state.uploads[0]!.id);
        await until(() => expect(outbox(a.store).held).toEqual([]));
    });

    it('gone from there all the same: its copy is what goes', async () => {
        const plain = new Uint8Array(5000).fill(7);
        const sealed = await encryptMedia(plain.slice().buffer);
        const url = aesgcmUrl('https://up.example/clip', sealed);
        server.set('up.example/clip', new Uint8Array(sealed.bytes));
        const a = await moved({ url, hash: await sha256Base64(plain.slice().buffer) });
        const there = vi.spyOn(a.store.api, 'fileOnDisk').mockResolvedValue(false);
        await a.d.files!.ready(ANN, PAVEL);
        expect(there).toHaveBeenCalledWith(ANN, '/outbox/adopted-clip.mp4');
        const f = a.d.files!.fileOf(a.tray()[0]!);
        expect(f.name).toBe('clip.mp4');
        expect(new Uint8Array(await f.arrayBuffer())).toEqual(plain);
    });
});
