// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { callDevices, MUTED_FROM } from '../src/state/call-devices.js';
import { groupCallGrid, gridKey } from '../src/state/group-call-grid.js';
import { Store } from '../src/state/store.js';
import { FakeTransport, flush } from './fake-transport.js';
import { waitUntil } from './timing.js';

/*
 * Mute with the native engine is the microphone's gain at 0, which libtacky
 * keeps as a setting: it outlived its call, and every later one was silent
 * with Mute shown off (review K6-1). It ends with the last call, a crash in
 * a muted call too; a gain of 0 the person set by the slider stays; and the
 * button says what the gain is, in every kind of call.
 */

const ACC = 'ann@example.test';
const PEER = 'pavel@example.test';
const ROOM = 'team@conference.example.test';

/** libtacky as far as the microphone goes: its settings (kept from run to run) and the calls it holds. */
class Lib extends FakeTransport {
    calls_: JsonValue[] = [];
    groups: JsonValue[] = [];
    /** Each call's own mute (`calls set_mute`), which the gain does not lift (pictures.tcl apply_volume, holdmute.tcl MaySend). */
    own = new Map<string, boolean>();
    /** What the peers were told: `<mute/>` or `<unmute/>`, on a change alone. */
    told: string[] = [];
    /** `calls set_mute` is refused. */
    refuses = false;
    /** `groupcall set_mute`: whether it is taken. */
    onGroupMute: (on: boolean) => boolean = () => true;
    #n = 0;
    constructor(readonly disk: Map<string, string>) {
        super();
    }
    get gain(): number {
        return Number(this.disk.get('audio_input_volume') ?? '1');
    }
    /** What a call sends of our microphone. */
    sends(sid: string): number {
        return this.own.get(sid) ? 0 : this.gain;
    }
    setMute(sid: string, on: boolean): void {
        if ((this.own.get(sid) ?? false) === on) return;
        this.own.set(sid, on);
        this.told.push(`${sid} ${on ? 'mute' : 'unmute'}`);
    }
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, args, token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        const key = `${module}.${method}`;
        let value: JsonValue = key.endsWith('.get') || key.endsWith('.list') ? [] : '';
        if (key === 'storage.status') value = 'plaintext';
        if (key === 'audio.engine') value = 'native';
        if (key === 'account.list') value = [ACC];
        if (key === 'audio.enumerate_devices') value = { capture: [], playback: [] };
        if (key === 'chatlist.get') value = [{ jid: PEER, name: 'Pavel', source: 'roster', last_activity: 1, callable: true }];
        if (key === 'calls.list') value = this.calls_;
        if (key === 'groupcall.list') value = this.groups;
        if (key === 'setting.get') value = this.disk.get(String(args.key)) ?? '';
        if (key === 'setting.set') this.disk.set(String(args.key), String(args.value));
        if (key === 'audio.get_volume') value = args.kind === 'capture' ? this.gain : 1;
        if (key === 'audio.set_volume') {
            if (args.kind === 'capture') this.disk.set('audio_input_volume', String(args.volume));
            queueMicrotask(() => this.event('audio', 'Volume', { kind: args.kind!, volume: args.volume! }));
        }
        if (key === 'calls.set_mute') {
            if (this.refuses) {
                if (token !== undefined) queueMicrotask(() => this.deliver(['error', token, 'set_mute: refused']));
                return;
            }
            this.setMute(String(args.sid), Number(args.on) === 1);
        }
        if (key === 'groupcall.set_mute' && !this.onGroupMute(args.enabled === true)) {
            if (token !== undefined) queueMicrotask(() => this.deliver(['error', token, 'set_mute: refused']));
            return;
        }
        if (key === 'calls.start') {
            const sid = `tk-${++this.#n}`;
            this.event('calls', 'Outgoing', { acc: ACC, sid, to: args.to! });
            value = sid;
        }
        if (token !== undefined) queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

let running: Backend[] = [];
afterEach(async () => {
    for (const b of running) await b.stop();
    running = [];
});

/** One run of the app over `disk`; the dock's devices made as the shell mounts. */
async function run(disk = new Map<string, string>(), prepare: (lib: Lib) => void = () => undefined) {
    const lib = new Lib(disk);
    prepare(lib);
    const backend = new Backend(lib, { timeoutMs: 1000 });
    running.push(backend);
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    groupCallGrid(store);
    const devices = callDevices(store);
    await flush();
    await waitUntil(() => devices.state.engine === 'native' && devices.state.capture.volume === lib.gain);
    const call = async () => {
        const before = Object.keys(store.state.calls).length;
        store.startCall(PEER);
        await waitUntil(() => Object.keys(store.state.calls).length > before);
        const sid = Object.keys(store.state.calls).at(-1)!;
        lib.event('calls', 'Active', { acc: ACC, sid });
        await flush();
        return sid;
    };
    const muted = (sid: string) => store.state.calls[sid]?.muted;
    const group = (over: Record<string, JsonValue> = {}) =>
        lib.event('groupcall', 'State', { acc: ACC, jid: ROOM, chat: ROOM, phase: 'live', count: 2, video: false, camera: false, since: 1, participants: [], ...over });
    return { lib, store, devices, call, muted, group, grid: groupCallGrid(store) };
}

const settle = async () => {
    for (let i = 0; i < 5; i++) await flush();
};

describe("a mute ends with its call (K6-1)", () => {
    for (const how of ['the peer hangs up', 'we hang up'] as const)
        it(`${how} while muted: the gain is back where it was, and the next call is heard and says so`, async () => {
            const w = await run(new Map([['audio_input_volume', '0.4']]));
            const a = await w.call();
            w.store.callAction(a, 'mute');
            await settle();
            expect(w.lib.gain).toBe(0);
            expect(w.muted(a)).toBe(true);
            if (how === 'we hang up') w.store.callAction(a, 'hangup');
            else w.lib.event('calls', 'Ended', { acc: ACC, sid: a, reason: 'success' });
            await settle();
            expect(w.lib.gain).toBe(0.4);
            const b = await w.call();
            expect(w.muted(b)).toBe(false);
            // And its Mute works.
            w.store.callAction(b, 'mute');
            await settle();
            expect([w.lib.gain, w.muted(b)]).toEqual([0, true]);
            w.store.callAction(b, 'mute');
            await settle();
            expect([w.lib.gain, w.muted(b)]).toEqual([0.4, false]);
        });

    it('a crash in a muted call: the next run puts the gain back', async () => {
        const first = await run(new Map([['audio_input_volume', '0.6']]));
        first.store.callAction(await first.call(), 'mute');
        await settle();
        const disk = new Map(first.lib.disk);
        expect(disk.get('audio_input_volume')).toBe('0');
        const next = await run(disk);
        await waitUntil(() => next.lib.gain === 0.6);
        const sid = await next.call();
        expect(next.muted(sid)).toBe(false);
        expect(disk.get(MUTED_FROM)).toBe('');
    });

    it('a crash, and the next run starts with a call ringing: put back before it is taken', async () => {
        const disk = new Map([['audio_input_volume', '0'], [MUTED_FROM, '0.6']]);
        const w = await run(disk, (lib) => (lib.calls_ = [{ sid: 'in-1', peer: PEER, direction: 'incoming', state: 'ringing' }]));
        await waitUntil(() => w.lib.gain === 0.6);
    });

    it('a page that comes back to a muted call leaves it muted, says so, and Mute turns it on again', async () => {
        const disk = new Map([['audio_input_volume', '0'], [MUTED_FROM, '0.6']]);
        const w = await run(disk, (lib) => (lib.calls_ = [{ sid: 'up-1', peer: PEER, direction: 'outgoing', state: 'active' }]));
        w.lib.event('conn', 'State', { acc: ACC, state: 'connected' });
        await waitUntil(() => !!w.store.state.calls['up-1']);
        await settle();
        expect([w.lib.gain, w.muted('up-1')]).toEqual([0, true]);
        w.store.callAction('up-1', 'mute');
        await settle();
        expect([w.lib.gain, w.muted('up-1')]).toEqual([0.6, false]);
    });

    it("another account's muted call, not drawn yet, is not opened", async () => {
        const disk = new Map([['audio_input_volume', '0'], [MUTED_FROM, '0.6']]);
        const w = await run(disk, (lib) => (lib.groups = [{ jid: ROOM, chat: ROOM }]));
        await settle();
        expect(w.lib.gain).toBe(0);
    });

    it('a gain of 0 set by the slider stays, through a call and a restart, and the button says muted', async () => {
        const w = await run();
        const a = await w.call();
        w.devices.setVolume('capture', 0);
        await settle();
        expect(w.muted(a)).toBe(true);
        w.lib.event('calls', 'Ended', { acc: ACC, sid: a, reason: 'success' });
        await settle();
        expect(w.lib.gain).toBe(0);
        const next = await run(new Map(w.lib.disk));
        await settle();
        expect(next.lib.gain).toBe(0);
        const b = await next.call();
        expect(next.muted(b)).toBe(true);
        next.store.callAction(b, 'mute');
        await settle();
        expect([next.lib.gain, next.muted(b)]).toEqual([1, false]);
    });

    it('one of two calls ends: the other stays muted', async () => {
        const w = await run();
        const a = await w.call();
        w.lib.event('calls', 'Incoming', { acc: ACC, sid: 'b', from: 'mari@example.test' });
        w.lib.event('calls', 'Active', { acc: ACC, sid: 'b' });
        w.store.callAction(a, 'mute');
        await settle();
        w.lib.event('calls', 'Ended', { acc: ACC, sid: a, reason: 'success' });
        await settle();
        expect([w.lib.gain, w.muted('b')]).toEqual([0, true]);
    });

    it('muted by the Android notice (its own words to libtacky): put back as its call ends', async () => {
        const w = await run(new Map([['audio_input_volume', '0.7']]));
        const a = await w.call();
        w.lib.disk.set(MUTED_FROM, '0.7');
        w.lib.disk.set('audio_input_volume', '0');
        w.lib.event('audio', 'Volume', { kind: 'capture', volume: 0 });
        expect(w.muted(a)).toBe(true);
        w.lib.event('calls', 'Ended', { acc: ACC, sid: a, reason: 'success' });
        await waitUntil(() => w.lib.gain === 0.7);
    });

    it('a group call: its Mute ends with it, and the next one, or a one-to-one call, starts heard', async () => {
        const w = await run(new Map([['audio_input_volume', '0.5']]));
        const k = gridKey(ACC, ROOM);
        w.group();
        w.grid.toggleMute(k);
        await settle();
        expect([w.lib.gain, w.grid.call(k)?.muted]).toEqual([0, true]);
        w.lib.event('groupcall', 'Left', { acc: ACC, jid: ROOM });
        await settle();
        expect(w.lib.gain).toBe(0.5);
        w.group();
        expect(w.grid.call(k)?.muted).toBe(false);
        w.lib.event('groupcall', 'Left', { acc: ACC, jid: ROOM });
        expect(w.muted(await w.call())).toBe(false);
    });

    it("a group call's Mute says what the gain is; its own mute stands when only the slider moves", async () => {
        const w = await run();
        const k = gridKey(ACC, ROOM);
        w.devices.setVolume('capture', 0);
        w.group();
        expect(w.grid.call(k)?.muted).toBe(true);
        // One press, and it is heard.
        w.grid.toggleMute(k);
        await settle();
        expect([w.lib.gain, w.grid.call(k)?.muted]).toEqual([1, false]);
        w.grid.toggleMute(k);
        await settle();
        w.devices.setVolume('capture', 0.5);
        await settle();
        // libtacky still holds the call's own mute (groupcall set_mute).
        expect(w.grid.call(k)?.muted).toBe(true);
    });

    it('a voice channel muted by libtacky alone is not shown as heard when the gain moves', async () => {
        const w = await run();
        const k = gridKey(ACC, ROOM);
        w.group({ kind: 'muxvoice', muted: true });
        w.devices.setVolume('capture', 0);
        w.devices.setVolume('capture', 0.5);
        await settle();
        expect(w.grid.call(k)?.muted).toBe(true);
        w.group({ kind: 'muxvoice', muted: false });
        expect(w.grid.call(k)?.muted).toBe(false);
    });

    /*
     * libtacky keeps a mute of each call's own beside the one gain, and a
     * call it holds muted stays silent whatever the gain is. Every press and
     * the slider move the two together, and the peer is told.
     */
    describe("the call's own mute follows the gain", () => {
        /** The Android shell's Mute (CallsShell.kt) as the page hears it: the gain moved by somebody else. */
        const gain = async (w: Awaited<ReturnType<typeof run>>, v: number) => {
            w.lib.disk.set('audio_input_volume', String(v));
            w.lib.event('audio', 'Volume', { kind: 'capture', volume: v });
            await settle();
        };
        const up = async (w: Awaited<ReturnType<typeof run>>) => {
            const a = await w.call();
            w.lib.event('calls', 'Active', { acc: ACC, sid: a });
            await settle();
            return a;
        };
        const state = (w: Awaited<ReturnType<typeof run>>, a: string) => [w.muted(a), w.lib.sends(a), w.lib.own.get(a) ?? false];

        it('muted in the app, unmuted elsewhere: heard, and the peer told', async () => {
            const w = await run();
            const a = await up(w);
            w.store.callAction(a, 'mute');
            await settle();
            expect(state(w, a)).toEqual([true, 0, true]);
            await gain(w, 1);
            expect(state(w, a)).toEqual([false, 1, false]);
            expect(w.lib.told).toEqual([`${a} mute`, `${a} unmute`]);
        });

        it('muted elsewhere, unmuted in the app', async () => {
            const w = await run();
            const a = await up(w);
            await gain(w, 0);
            expect(state(w, a)).toEqual([true, 0, true]);
            w.store.callAction(a, 'mute');
            await settle();
            expect(state(w, a)).toEqual([false, 1, false]);
            expect(w.lib.told).toEqual([`${a} mute`, `${a} unmute`]);
        });

        it('a call still going out', async () => {
            const w = await run();
            const a = 'out';
            w.lib.event('calls', 'Outgoing', { acc: ACC, sid: a, to: PEER });
            w.store.callAction(a, 'mute');
            await settle();
            expect(state(w, a)).toEqual([true, 0, true]);
            await gain(w, 1);
            expect(state(w, a)).toEqual([false, 1, false]);
            // Muted by the shell before this page spoke of it, the press lifts that too.
            await gain(w, 0);
            w.store.callAction(a, 'mute');
            await settle();
            w.lib.event('calls', 'Active', { acc: ACC, sid: a });
            await settle();
            expect(state(w, a)).toEqual([false, 1, false]);
        });

        it('the slider up from a mute, and every call of two', async () => {
            const w = await run();
            const a = await up(w);
            const b = 'second';
            w.lib.event('calls', 'Outgoing', { acc: ACC, sid: b, to: PEER });
            w.lib.event('calls', 'Active', { acc: ACC, sid: b });
            w.store.callAction(a, 'mute');
            await settle();
            expect([state(w, a), state(w, b)]).toEqual([[true, 0, true], [true, 0, true]]);
            w.store.callAction(b, 'mute');
            await settle();
            expect([state(w, a), state(w, b)]).toEqual([[false, 1, false], [false, 1, false]]);
            w.store.callAction(a, 'mute');
            await settle();
            w.devices.setVolume('capture', 0.5);
            await settle();
            expect([state(w, a), state(w, b)]).toEqual([[false, 0.5, false], [false, 0.5, false]]);
        });

        it('an unmute libtacky refuses leaves the call silent and shown so', async () => {
            const w = await run();
            const a = await up(w);
            w.store.callAction(a, 'mute');
            await settle();
            w.lib.refuses = true;
            w.store.callAction(a, 'mute');
            await settle();
            expect(state(w, a)).toEqual([true, 0, true]);
            expect(w.lib.gain).toBe(0);
            // And the next press, taken, opens it at the gain it had.
            w.lib.refuses = false;
            w.store.callAction(a, 'mute');
            await settle();
            expect(state(w, a)).toEqual([false, 1, false]);
        });

        it('a call ringing at us is not told, a group call keeps its own mute', async () => {
            const w = await run();
            w.lib.event('calls', 'Incoming', { acc: ACC, sid: 'in', from: PEER });
            const k = gridKey(ACC, ROOM);
            w.group();
            w.grid.toggleMute(k);
            await settle();
            await gain(w, 1);
            expect(w.grid.call(k)?.muted).toBe(true);
            expect(w.lib.calls('calls', 'set_mute')).toEqual([]);
        });
    });

    /*
     * libtacky keeps a group call's own mute (`groupcall set_mute`) beside
     * the gain, and the others hear of it: it says what the button shows.
     */
    describe("a group call's own mute follows the gain", () => {
        /** libtacky's side of such a call: what it sends, its own mute, and its <State> after each change. */
        async function sfu(w: Awaited<ReturnType<typeof run>>, over: Record<string, JsonValue> = {}) {
            const k = gridKey(ACC, ROOM);
            const call = { sends: w.lib.gain, muted: false, server: false, refuses: false };
            const say = () =>
                w.group({ kind: 'matrixrtc', muted: call.muted, ...over, ...(over.kind === 'muxvoice' ? { voice: { occupant_id: 'me', self_mute: call.muted, server_mute: call.server } } : {}) });
            w.lib.onGroupMute = (on) => {
                if (call.refuses || (!on && call.server)) return false;
                if (call.muted === on) return true;
                call.muted = on;
                call.sends = on ? 0 : w.lib.gain;
                queueMicrotask(say);
                return true;
            };
            say();
            await settle();
            return { k, call, say, state: () => [w.grid.call(k)?.muted, over.kind === 'muji' && !call.muted ? w.lib.gain : call.sends, call.muted] };
        }
        const gain = async (w: Awaited<ReturnType<typeof run>>, v: number) => {
            w.lib.disk.set('audio_input_volume', String(v));
            w.lib.event('audio', 'Volume', { kind: 'capture', volume: v });
            await settle();
        };

        for (const kind of ['matrixrtc', 'muxvoice', 'muji'] as const) {
            it(`${kind}: the gain to 0 and back`, async () => {
                const w = await run();
                const g = await sfu(w, { kind });
                expect(g.state()).toEqual([false, 1, false]);
                await gain(w, 0);
                expect(g.state()).toEqual([true, 0, true]);
                await gain(w, 0.5);
                expect(g.state()).toEqual([false, 0.5, false]);
            });

            it(`${kind}: joined with the gain at 0, one press of Mute opens it`, async () => {
                const w = await run(new Map([['audio_input_volume', '0']]));
                const g = await sfu(w, { kind });
                expect(g.state()).toEqual([true, 0, true]);
                w.grid.toggleMute(g.k);
                await settle();
                expect(g.state()).toEqual([false, 1, false]);
            });

            it(`${kind}: its own Mute stands when the gain comes back`, async () => {
                const w = await run();
                const g = await sfu(w, { kind });
                w.grid.toggleMute(g.k);
                await settle();
                await gain(w, 0.5);
                expect(g.state()).toEqual([true, 0, true]);
                w.grid.toggleMute(g.k);
                await settle();
                expect(g.state()).toEqual([false, 0.5, false]);
            });
        }

        it("a moderator's mute that came meanwhile stands, and is shown", async () => {
            const w = await run();
            const g = await sfu(w, { kind: 'muxvoice' });
            await gain(w, 0);
            g.call.server = true;
            g.say();
            await settle();
            await gain(w, 1);
            expect(g.state()).toEqual([true, 0, true]);
        });

        it('an unmute libtacky refuses leaves it silent and shown so', async () => {
            const w = await run();
            const g = await sfu(w);
            await gain(w, 0);
            g.call.refuses = true;
            await gain(w, 1);
            expect(g.state()).toEqual([true, 0, true]);
            g.call.refuses = false;
            w.grid.toggleMute(g.k);
            await settle();
            expect(g.state()).toEqual([false, 1, false]);
        });
    });
});
