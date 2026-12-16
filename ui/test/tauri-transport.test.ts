import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn<(cmd: string, args?: unknown, options?: { headers?: Record<string, string> }) => Promise<unknown>>();
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const listeners = new Map<string, (ev: { payload: unknown }) => void>();
const targets = new Map<string, unknown>();
vi.mock('@tauri-apps/api/event', () => ({
    listen: async (name: string, fn: (ev: { payload: unknown }) => void, options?: { target?: unknown }) => {
        listeners.set(name, fn);
        targets.set(name, options?.target);
        return () => listeners.delete(name);
    },
}));

const { TauriTransport, bodyHeaders, ownLabel } = await import('../src/protocol/tauri-transport.js');

/*
 * Each window hears its own share of the frames: the shell emits each
 * window's run to its label, and Tauri gives an event emitted to one label
 * to every listener for any target in every window, so a window listening
 * for any target heard the others' runs too (each event twice with a
 * second window up, three times beside a call's window).
 */
describe('TauriTransport listens for its own window', () => {
    it("names this webview's label as the target, and none where the shell gave none", async () => {
        invoke.mockReset();
        invoke.mockResolvedValue(true);
        const g = globalThis as { __TAURI_INTERNALS__?: unknown };
        const had = g.__TAURI_INTERNALS__;
        g.__TAURI_INTERNALS__ = { metadata: { currentWebview: { label: 'call-7' } } };
        try {
            expect(ownLabel()).toBe('call-7');
            await new TauriTransport().start(() => undefined);
            expect(targets.get('tacky://frames')).toEqual({ kind: 'AnyLabel', label: 'call-7' });
        } finally {
            if (had === undefined) delete g.__TAURI_INTERNALS__;
            else g.__TAURI_INTERNALS__ = had;
        }
        expect(ownLabel()).toBe('');
        await new TauriTransport().start(() => undefined);
        expect(targets.get('tacky://frames')).toBeUndefined();
    });
});

/*
 * The shell hands the page a run of frames per event, a JSON array of them
 * as the backend wrote them (src-tauri/src/frame_batch.rs): one evaluation
 * in the webview per run rather than per frame, the user's catch-up of
 * 4,242 stanzas being three or four frames each.
 */
describe('TauriTransport frames', () => {
    it('takes a run of frames in order, a string frame parsed, a bad one reported and passed over', async () => {
        invoke.mockReset();
        invoke.mockResolvedValue(true);
        const got: unknown[] = [];
        const t = new TauriTransport();
        await t.start((f) => got.push(f));
        const emit = listeners.get('tacky://frames')!;
        expect(emit).toBeTypeOf('function');
        expect(listeners.has('tacky://frame')).toBe(false);
        const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
        emit({
            payload: [
                ['event', 'message', 'New', { acc: 'a', jid: 'b' }],
                '["result",1,"ok"]',
                'not json',
                ['bogus'],
                ['event', 'chatlist', 'Item', { acc: 'a' }],
            ],
        });
        expect(got).toEqual([
            ['event', 'message', 'New', { acc: 'a', jid: 'b' }],
            ['result', 1, 'ok'],
            ['event', 'chatlist', 'Item', { acc: 'a' }],
        ]);
        expect(errors).toHaveBeenCalledTimes(2);
        // AUD-J B-2: a bad frame is said by its shape, never its content
        // (the console goes into the shell's log file).
        errors.mockClear();
        emit({ payload: ['["result",7,{"body":"the secret plan"', ['result', 8, { body: 'the secret plan' }, 'bob@example.org']] });
        emit({ payload: { body: 'the secret plan' } });
        expect(errors.mock.calls.map((c) => c.slice(0, 2))).toEqual([
            ['anotherim: unparseable frame from the backend:', 'a text of 37 characters'],
            ['anotherim: unparseable frame from the backend:', '[result, 8, …, …] of 4 items'],
            ['anotherim: a run of frames from the shell that is not a list:', 'an object'],
        ]);
        expect(JSON.stringify(errors.mock.calls)).not.toMatch(/secret|bob@/);
        // A handler that throws does not lose the frames after it.
        got.length = 0;
        const t2 = new TauriTransport();
        await t2.start((f) => {
            if (f[0] === 'error') throw new Error('broken handler');
            got.push(f);
        });
        listeners.get('tacky://frames')!({ payload: [['error', 1, 'x'], ['result', 2, null]] });
        expect(got).toEqual([['result', 2, null]]);
        // Not a list at all: reported, nothing taken.
        listeners.get('tacky://frames')!({ payload: '["result",3,null]' });
        expect(got).toHaveLength(1);
        errors.mockRestore();
        await t.stop();
        await t2.stop();
    });
});

/**
 * A file's bytes on their way to the shell's `files.rs`. The Android app's
 * files arrived empty: Tauri posts the bytes there as a JSON array, which
 * the shell read as nothing. The shell now reads that array too and checks
 * it against `x-size`, so the page must say how many bytes it sent.
 */
describe('TauriTransport files', () => {
    beforeEach(() => {
        invoke.mockReset();
        invoke.mockResolvedValue('/cache/xfer/a.txt');
    });

    it.each(['put', 'keep', 'save'] as const)('%s sends the bytes themselves with their name and count', async (method) => {
        const files = new TauriTransport().files;
        const bytes = new Uint8Array([104, 105, 0, 255]);
        await files[method]!('a.txt', bytes);
        const cmd = { put: 'file_put', keep: 'file_keep', save: 'file_save' }[method];
        // A save's dialog has a title in the page's words (the Flatpak's portal dialog, linux-6).
        const title = method === 'save' ? { 'x-title': 'Save' } : {};
        expect(invoke).toHaveBeenCalledWith(cmd, bytes, { headers: { 'x-name': 'a.txt', 'x-size': '4', ...title } });
    });

    it('asks the shell to save without its dialog when told quiet (Open), and with it otherwise', async () => {
        const files = new TauriTransport().files;
        const bytes = new Uint8Array([1]);
        await files.save!('a.pdf', bytes, { quiet: true });
        expect(invoke).toHaveBeenLastCalledWith('file_save', bytes, { headers: { 'x-name': 'a.pdf', 'x-size': '1', 'x-title': 'Save', 'x-quiet': '1' } });
        await files.save!('a.pdf', bytes, { quiet: false });
        expect(invoke).toHaveBeenLastCalledWith('file_save', bytes, { headers: { 'x-name': 'a.pdf', 'x-size': '1', 'x-title': 'Save' } });
    });

    it('says an empty file is empty, which is the only way the shell writes one', async () => {
        await new TauriTransport().files.put('empty.txt', new Uint8Array(0));
        expect(invoke).toHaveBeenCalledWith('file_put', new Uint8Array(0), { headers: { 'x-name': 'empty.txt', 'x-size': '0' } });
    });

    /*
     * #23: Tauri's invoke makes its request with fetch, whose Headers take
     * ISO-8859-1 alone: "Failed to construct 'Headers': String contains non
     * ISO-8859-1 code point" for a Cyrillic name, before anything was sent.
     * The name goes percent-encoded; the shell's ipc_body::name decodes it.
     */
    it.each(['Отчёт за 2026.pdf', '🐈 кот.png', 'a "quoted"; name=\'x\'.txt', '100% done,é.txt'])(
        'sends %s in a header fetch accepts, and the shell gets it back exactly',
        async (name) => {
            const bytes = new Uint8Array([1, 2]);
            // As it was sent before: fetch refused anything past Latin-1.
            if ([...name].some((c) => c.codePointAt(0)! > 0xff)) expect(() => new Headers({ 'x-name': name })).toThrow();
            const headers = bodyHeaders(name, bytes);
            expect(() => new Headers(headers)).not.toThrow();
            expect(headers['x-name']).toMatch(/^[\x21-\x7e]+$/);
            expect(decodeURIComponent(headers['x-name']!)).toBe(name);
            await new TauriTransport().files.keep!(name, bytes);
            expect(invoke).toHaveBeenLastCalledWith('file_keep', bytes, { headers: headers });
        },
    );

    it('counts the bytes of a view, not of the buffer under it', () => {
        const view = new Uint8Array(new ArrayBuffer(10), 2, 3);
        expect(bodyHeaders('v.bin', view)).toEqual({ 'x-name': 'v.bin', 'x-size': '3' });
    });

    it('sends what becomes, in Android\'s JSON message, an array as long as x-size says', async () => {
        const bytes = new Uint8Array([1, 2, 3, 250]);
        await new TauriTransport().files.keep!('k.bin', bytes);
        const [, body, options] = invoke.mock.calls[0]!;
        // Tauri's process-ipc-message replacer, for a Uint8Array inside the posted message.
        const posted = JSON.parse(JSON.stringify({ payload: body }, (_k, v: unknown) => (v instanceof Uint8Array ? Array.from(v) : v))) as { payload: number[] };
        expect(posted.payload).toEqual([1, 2, 3, 250]);
        expect(String(posted.payload.length)).toBe(options?.headers?.['x-size']);
    });
});
