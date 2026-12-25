// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT_MAX, askWithoutCloud, CHAT_MAX, DELETE_AFTER, DRAFT_FILES, fetchDraftFile, LEAVE_MS, readEntry, UP_MAX } from '../src/state/draft-files.js';
import { chatActions } from '../src/state/chat-actions.js';
import { drafts, type QueuedFile } from '../src/state/drafts.js';
import { Store } from '../src/state/store.js';
import * as thumbs from '../src/protocol/thumbs.js';
import { syncStore } from '../src/state/sync.js';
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
let down = false;
let status = 0;
/** The page's own PUTs: what was put where, and how; `hold` keeps them waiting, `refuse` fails them. */
let bodies: Array<{ url: string; bytes: Uint8Array; headers: Record<string, string> }> = [];
let hold: Promise<void> | null = null;
let refuse: Error | null = null;
const pathOf = (url: string) => url.replace(/^[a-z]+:\/\//, '').replace(/#.*$/, '');
vi.mock('../src/protocol/thumbs.js', { spy: true });
vi.mock('../src/protocol/http.js', async (orig) => {
    const m = await orig<typeof import('../src/protocol/http.js')>();
    return {
        ...m,
        httpPut: vi.fn(async (url: string, body: ArrayBuffer | Blob, o: { headers?: Record<string, string>; signal?: AbortSignal } = {}) => {
            puts++;
            const bytes = new Uint8Array(body instanceof Blob ? await body.arrayBuffer() : body);
            bodies.push({ url, bytes, headers: o.headers ?? {} });
            const cut = new Promise<never>((_, no) => o.signal?.addEventListener('abort', () => no(new DOMException('cancelled', 'AbortError'))));
            cut.catch(() => undefined);
            if (hold) await Promise.race([hold, cut]);
            if (refuse) throw refuse;
            server.set(pathOf(url), bytes);
        }),
        httpGet: vi.fn(async (url: string, o: { onProgress?: (p: { loaded: number; total: number }) => void; signal?: AbortSignal } = {}) => {
            gets.push(url);
            together = Math.max(together, ++getting);
            await new Promise((r) => setTimeout(r, 5));
            getting--;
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
/** The devices' slots: a stopped one's are not counted (its page's listeners outlive the test). */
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
    backend.request = (async (m: string, n: string, a: Record<string, unknown> = {}) => {
        if (m === 'file' && n === 'cancel') cancelled.push(a.id);
        // The page's way (a browser): a slot, then its own PUT.
        if (m === 'file' && n === 'slot' && !gate.stopped) {
            uploads.push(a);
            if (gate.until) await gate.until;
        }
        // The shells': libtacky seals and puts up a path.
        if (m === 'file' && n === 'upload' && transport.hostUploads) {
            uploads.push(a);
            return `aesgcm://up.example/${uploads.length}#${'ab'.repeat(44)}`;
        }
        return request(m, n, a as never);
    }) as typeof backend.request;
    const notify = backend.notify.bind(backend);
    backend.notify = (m, n, a) => {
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
async function two(chat = PAVEL): Promise<[Device, Device]> {
    const a = await device(undefined, chat);
    const b = await device(undefined, chat);
    for (const [from, to] of [
        [a, b],
        [b, a],
    ] as const) {
        from.backend.on('sync', 'Changed', (e) => {
            if (e.remote || !String(e.key).startsWith(DRAFT_FILES)) return;
            to.backend.notify('mock', 'syncRemote', { acc: ANN, key: e.key, value: e.deleted ? null : e.value } as never);
        });
    }
    return [a, b];
}

const until = (fn: () => void) => vi.waitFor(fn, { timeout: 6000, interval: 10 });
const settle = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const file = (name = 'trip.pdf', text = 'the trip') => new File([text], name, { type: 'application/pdf' });
const states = (t: readonly QueuedFile[]) => t.map((q) => `${q.name}:${q.cloud ?? 'here'}`);

beforeEach(() => {
    server.clear();
    gets = [];
    puts = 0;
    bodies = [];
    hold = null;
    refuse = null;
    down = false;
    status = 0;
    together = 0;
});
afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
    for (const g of gates.splice(0)) g.stopped = true;
    for (const b of running.splice(0)) await b.stop();
});

describe('one attaches, the other sees', () => {
    it('in an encrypted chat: known at once, up with the chat\u2019s own upload, fetched on a tap alone', async () => {
        const [a, b] = await two();
        a.transport.stageWaitMs = 200;
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:away']));
        expect(puts).toBe(0);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        expect(puts).toBe(1);
        expect(a.uploads).toEqual([]);
        expect(a.entry()).toMatchObject({ name: 'trip.pdf', size: 8, type: 'application/pdf', link: true });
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
        await until(() => expect(states(a.tray())).toEqual(['one.pdf:here', 'two.pdf:up']));
        await until(() => expect(states(b.tray())).toEqual(['two.pdf:here', 'one.pdf:up']));
    });

    it('a page that starts shows what is there; its own file that never went up has to be attached again', async () => {
        const a = await device();
        a.d.attach(ANN, PAVEL, [file('up.pdf')]);
        await until(() => expect(a.entry()?.url).toBeTruthy());
        await a.store.openChat(REED);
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
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        b.d.unattach(ANN, PAVEL, b.tray()[0]!.id);
        await until(() => expect(a.tray()).toEqual([]));
        expect(a.d.get(ANN, PAVEL).text).toBe('look');
    });

    it('sent here: gone there, and does not come back here', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        a.d.send(ANN, PAVEL);
        await until(() => expect(b.tray()).toEqual([]));
        await until(() => expect(a.entries()).toEqual([]));
        await settle();
        expect(a.tray()).toEqual([]);
        // What the message points to is there.
        expect(server.size).toBe(1);
    });

    it('the chat removed by the person: its files go, on both', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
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
        await until(() => expect(a.entry()?.url).toBeTruthy());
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
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        server.clear();
        await expect(b.d.files!.fetch(b.tray()[0]!.id)).rejects.toMatchObject({ why: 'gone' });
        await until(() => expect(a.uploads).toHaveLength(1));
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        expect(await (await b.d.files!.fetch(b.tray()[0]!.id)).text()).toBe('the trip');
    });

    it('nobody has it any more: said on the tile and on a tap', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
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
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        await a.backend.stop();
        const [at, good] = [...server][0]!;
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
        expect(tiles.map((t) => t.querySelector('.where')?.textContent ?? '')).toEqual(['', 'Not here yet', 'Not on the server', 'Attach it again']);
        expect(tiles.every((t) => !!t.querySelector('button.x'))).toBe(true);
    });
});

describe('Send, from the other device', () => {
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
    /** Send as the composer does: what is not here first, then the words and the tray. */
    async function press(x: Device, jid = PAVEL): Promise<boolean> {
        await x.d.files!.ready(ANN, jid);
        if (!(await askWithoutCloud(x.store, x.d, ANN, jid))) return false;
        x.d.send(ANN, jid);
        return true;
    }

    it('an encrypted chat: the very link, nothing fetched and nothing put up again', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const url = link(b);
        const out = sends(b);
        b.d.setText(ANN, PAVEL, 'look');
        expect(await press(b)).toBe(true);
        expect(b.tray()).toEqual([]);
        await until(() => expect(out).toEqual([{ urls: [url], names: ['trip.pdf'], caption: 'look' }]));
        expect(gets).toEqual([]);
        expect(puts).toBe(1);
        await until(() => expect(b.entries()).toEqual([]));
        await until(() => expect(a.tray()).toEqual([]));
        // The other device saw it vanish, and the message's file is there.
        expect(server.size).toBe(1);
        expect(b.uploads).toEqual([]);
    });

    it('a chat in the clear: fetched, checked and put up anew; the draft\u2019s link is never sent', async () => {
        const [a, b] = await two(REED);
        a.d.attach(ANN, REED, [file()]);
        await a.store.openChat(PAVEL);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const out = sends(b);
        expect(await press(b, REED)).toBe(true);
        await until(() => expect(out).toHaveLength(1));
        expect(gets).toHaveLength(1);
        // The draft's, sealed, and the message's.
        expect(puts).toBe(2);
        expect(out[0]!.urls[0]).toMatch(/^https?:/);
        expect(new TextDecoder().decode([...server.values()].at(-1))).toBe('the trip');
        await until(() => expect(a.tray()).toEqual([]));
    });

    it('the chat stops being encrypted in the last moment: no link goes; Retry fetches the file and asks', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const out = sends(b);
        await b.d.files!.ready(ANN, PAVEL);
        vi.spyOn(b.store.api, 'omemoChatState').mockResolvedValue({ enabled: false, reason: 'off_by_user' } as never);
        b.d.send(ANN, PAVEL);
        await until(() => expect(b.store.state.uploads[0]?.error).toBe('Could not encrypt'));
        expect(out).toEqual([]);
        // Still in the draft for the others until it has gone.
        expect(b.entries()).toHaveLength(1);
        const ask = vi.spyOn(b.store.ui, 'confirm').mockResolvedValue(false);
        b.store.retryUpload(b.store.state.uploads[0]!.id);
        await until(() => expect(ask).toHaveBeenCalledTimes(1));
        expect(gets).toHaveLength(1);
        expect(out).toEqual([]);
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

    it('not in step with the other devices: the file is fetched, not its link sent', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const url = link(b);
        vi.spyOn(syncStore(b.store), 'synced').mockReturnValue(false);
        const out = sends(b);
        expect(await press(b)).toBe(true);
        await until(() => expect(out).toHaveLength(1));
        expect(gets).toHaveLength(1);
        expect(out[0]!.urls[0]).not.toBe(url);
    });

    it('a dead link: said, and never the words alone unsaid', async () => {
        const [a, b] = await two(REED);
        a.d.attach(ANN, REED, [file()]);
        await a.store.openChat(PAVEL);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        await a.backend.stop();
        server.clear();
        b.d.setText(ANN, REED, 'look');
        const said = vi.spyOn(b.store, 'send');
        const ask = vi.spyOn(b.store.ui, 'confirm').mockResolvedValue(false);
        expect(await press(b, REED)).toBe(false);
        expect(ask.mock.calls[0]![0]).toMatchObject({ title: 'Send without the file?', text: 'trip.pdf is no longer on the server.' });
        expect(said).not.toHaveBeenCalled();
        expect(b.d.get(ANN, REED).text).toBe('look');
        expect(states(b.tray())).toEqual(['trip.pdf:gone']);
    });

    it('with a file of here, as one album', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const url = link(b);
        const out = sends(b);
        b.d.attach(ANN, PAVEL, [file('mine.pdf', 'mine')]);
        expect(await press(b)).toBe(true);
        await until(() => expect(out).toHaveLength(1));
        expect(out[0]!.names).toEqual(['trip.pdf', 'mine.pdf']);
        expect(out[0]!.urls[0]).toBe(url);
        await until(() => expect(a.tray()).toEqual([]));
        await until(() => expect(b.entries()).toEqual([]));
    });

    it('from both at the same moment: two messages with the one link, which stays', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const url = link(b);
        const [fromA, fromB] = [sends(a), sends(b)];
        await b.d.files!.ready(ANN, PAVEL);
        a.d.send(ANN, PAVEL);
        b.d.send(ANN, PAVEL);
        await until(() => expect([fromA[0]?.urls, fromB[0]?.urls]).toEqual([[url], [url]]));
        await until(() => expect([a.entries(), b.entries()]).toEqual([[], []]));
        expect([a.tray(), b.tray()]).toEqual([[], []]);
        expect(server.size).toBe(1);
    });

    it('a page that ends before libtacky has the row: the file is in the draft again; after it, not', async () => {
        const [a, b] = await two();
        a.d.attach(ANN, PAVEL, [file()]);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const { request } = b.backend;
        b.backend.request = ((m: string, n: string, x: never) => (m === 'message' && n === 'send_file' ? new Promise(() => {}) : request(m, n, x))) as typeof b.backend.request;
        expect(await press(b)).toBe(true);
        await settle();
        expect(b.tray()).toEqual([]);
        expect(b.entries()).toHaveLength(1);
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

describe('an upload is taken off the server', () => {
    const out = (x: Device) => x.d.unattach(ANN, PAVEL, x.tray()[0]!.id);
    async function pair(chat = PAVEL) {
        const [a, b] = await two(chat);
        const gone: Record<'a' | 'b', string[]> = { a: [], b: [] };
        for (const [k, x] of [
            ['a', a],
            ['b', b],
        ] as const) {
            const { request } = x.backend;
            x.backend.request = ((m: string, n: string, args: { url?: string }) => {
                if (m === 'file' && n === 'delete_upload') {
                    gone[k].push(String(args.url));
                    server.delete(pathOf(String(args.url)));
                }
                return request(m, n, args as never);
            }) as typeof x.backend.request;
        }
        a.d.attach(ANN, chat, [file()]);
        if (chat !== PAVEL) await a.store.openChat(PAVEL);
        await until(() => expect(states(b.tray())).toEqual(['trip.pdf:up']));
        const { url } = a.entry()!;
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
        const later = async () => {
            await vi.advanceTimersByTimeAsync(DELETE_AFTER + 1000);
            await settle();
        };
        return { a, b, gone, url, later };
    }

    it('not once it is up: taken out, by either, it stays there', async () => {
        for (const who of ['a', 'b'] as const) {
            vi.useRealTimers();
            server.clear();
            const p = await pair();
            out(p[who]);
            await until(() => expect([p.a.tray(), p.b.tray()]).toEqual([[], []]));
            await p.later();
            expect(p.gone).toEqual({ a: [], b: [] });
            expect(server.size).toBe(1);
        }
    });

    // Skipped: the later delete is off (DELETE_LATER in draft-files.ts) until it knows what was sent from another device.
    it.skip.each(['a', 'b'] as const)('ten minutes after a person took it out, by that device alone (%s)', async (who) => {
        const p = await pair();
        const x = p[who];
        x.d.unattach(ANN, PAVEL, x.tray()[0]!.id);
        await until(() => expect([p.a.tray(), p.b.tray()]).toEqual([[], []]));
        await vi.advanceTimersByTimeAsync(DELETE_AFTER - 60_000);
        expect(p.gone).toEqual({ a: [], b: [] });
        await p.later();
        await until(() => expect(p.gone[who]).toEqual([p.url]));
        expect(p.gone[who === 'a' ? 'b' : 'a']).toEqual([]);
        expect(server.size).toBe(0);
    });

    it('never because it was sent: one sends, the other sees it vanish, and the message\u2019s file stays', async () => {
        const p = await pair();
        await p.b.d.files!.ready(ANN, PAVEL);
        p.b.d.send(ANN, PAVEL);
        await until(() => expect(p.a.tray()).toEqual([]));
        await p.later();
        expect(p.gone).toEqual({ a: [], b: [] });
        expect(server.size).toBe(1);
    });

    it('nor for a chat that was removed', async () => {
        const p = await pair();
        chatActions(p.b.store).removeContactAndClose(ANN, PAVEL);
        await until(() => expect(p.a.tray()).toEqual([]));
        await p.later();
        expect(p.gone).toEqual({ a: [], b: [] });
    });

    it('nor while a message of the chat points to it: sent there as it was taken out here', async () => {
        const p = await pair();
        p.a.d.unattach(ANN, PAVEL, p.a.tray()[0]!.id);
        // The other device's message, come here as our own.
        await p.a.store.api.withLink(() => p.a.store.api.messageSendFile(ANN, PAVEL, { url: p.url, name: 'trip.pdf', size: 8, mime: 'application/pdf' }, true));
        await p.later();
        expect(p.gone).toEqual({ a: [], b: [] });
        expect(server.size).toBe(1);
    });

    it.each([
        ['not connected', (x: Device) => void x.backend.notify('conn', 'set_online', { online: 0 } as never)],
        ['not in step', (x: Device) => void vi.spyOn(syncStore(x.store), 'synced').mockReturnValue(false)],
        ['rows that cannot be read', (x: Device) => void vi.spyOn(x.store.api, 'messageHistory').mockRejectedValue(new Error('busy'))],
    ])('nor at any doubt: %s', async (_why, doubt) => {
        const p = await pair();
        p.a.d.unattach(ANN, PAVEL, p.a.tray()[0]!.id);
        doubt(p.a);
        await p.later();
        expect(p.gone).toEqual({ a: [], b: [] });
    });

    // Skipped: as above.
    it.skip('a refusal is quiet, and not tried again', async () => {
        const p = await pair();
        const toast = vi.spyOn(p.a.store.ui, 'toast');
        const ask = vi.spyOn(p.a.store.api, 'fileDeleteUpload').mockRejectedValue(new Error('unsupported'));
        p.a.d.unattach(ANN, PAVEL, p.a.tray()[0]!.id);
        await p.later();
        await until(() => expect(ask).toHaveBeenCalledTimes(1));
        await p.later();
        expect(ask).toHaveBeenCalledTimes(1);
        expect(toast).not.toHaveBeenCalled();
    });

    it('taken out as it goes up: broken off, and what may have landed is taken off at once', async () => {
        const a = await device(undefined, REED);
        const gone = vi.spyOn(a.store.api, 'fileDeleteUpload');
        hold = new Promise(() => {});
        a.d.attach(ANN, REED, [file()]);
        await until(() => expect(a.entries()).toHaveLength(1));
        await a.store.openChat(PAVEL);
        await until(() => expect(bodies).toHaveLength(1));
        a.d.unattach(ANN, REED, a.tray()[0]!.id);
        await until(() => expect(gone).toHaveBeenCalledTimes(1));
        // The address alone: its key was never anywhere, and is not told now.
        expect(String(gone.mock.calls[0]![1])).toBe(bodies[0]!.url);
        expect(server.size).toBe(0);
    });

    it('a device out of step sends its own early upload anew: it may be gone', async () => {
        const p = await pair();
        vi.spyOn(syncStore(p.a.store), 'synced').mockReturnValue(false);
        await vi.advanceTimersByTimeAsync(360_000);
        const before = puts;
        p.a.d.send(ANN, PAVEL);
        await until(() => expect(puts).toBe(before + 1));
    });
});
