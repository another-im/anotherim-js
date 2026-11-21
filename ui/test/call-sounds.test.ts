// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallSounds, callTone, installCallSounds } from '../src/state/call-sounds.js';
import type { Call } from '../src/state/calls.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * The call tones (state/call-sounds.ts): the ringback while our call goes
 * out, the ringtone while one rings at us, one at a time, stopped on every
 * other state, silenced by the notices' Sound switch, no ringtone where the
 * shell rings (Android), and quiet as the page goes. The calls come as the
 * backend's `calls` events through a real store; Audio is a fake that
 * records what the page asks of it.
 */

const ACC = 'ann@another.im';
const PEER = 'pavel@example.test';

interface FakeAudio {
    src: string;
    loop: boolean;
    currentTime: number;
    paused: boolean;
}

let made: FakeAudio[] = [];
/** What happened, in order: `play <file>` and `pause <file>`. */
let log: string[] = [];

const file = (src: string) => src.split('/').pop()!;

/** The players sounding now, by file. */
const sounding = () => made.filter((a) => !a.paused).map((a) => file(a.src));

beforeEach(() => {
    made = [];
    log = [];
    vi.stubGlobal(
        'Audio',
        class {
            loop = false;
            currentTime = 0;
            paused = true;
            constructor(readonly src: string) {
                made.push(this);
            }
            play() {
                this.paused = false;
                log.push(`play ${file(this.src)}`);
                return Promise.resolve();
            }
            pause() {
                this.paused = true;
                log.push(`pause ${file(this.src)}`);
            }
        },
    );
});
afterEach(() => vi.unstubAllGlobals());

async function wired(opts: { ring?: boolean; ringback?: boolean } = {}) {
    const { transport, store } = await seededStore({ [ACC]: [] });
    const sounds = new CallSounds(store, { ring: opts.ring ?? true, ringback: opts.ringback ?? true });
    const ev = async (name: string, args: Record<string, unknown>) => {
        transport.event('calls', name, { acc: ACC, ...args } as never);
        await flush();
    };
    return { transport, store, sounds, ev };
}

describe('the call tones', () => {
    it('loops the ringback from Outgoing through Ringing, and stops it at Active', async () => {
        const { sounds, ev } = await wired();
        expect(sounding()).toEqual([]);
        await ev('Outgoing', { sid: 's', to: PEER });
        expect(sounds.playing).toBe('ringback');
        expect(sounding()).toEqual(['ringback.wav']);
        expect(made[0]!.loop).toBe(true);
        // The peer's device alerting changes nothing: no restart.
        await ev('Ringing', { sid: 's' });
        expect(log).toEqual(['play ringback.wav']);
        await ev('Active', { sid: 's' });
        expect(sounding()).toEqual([]);
        expect(log).toEqual(['play ringback.wav', 'pause ringback.wav']);
        expect(made[0]!.currentTime).toBe(0);
    });

    it('stops the ringback when the media starts connecting, on Ended, Failed and our hang-up', async () => {
        const { store, ev } = await wired();
        await ev('Outgoing', { sid: 'a', to: PEER });
        await ev('MediaOpen', { sid: 'a', role: 'offer' });
        expect(sounding()).toEqual([]);

        await ev('Outgoing', { sid: 'b', to: PEER });
        expect(sounding()).toEqual(['ringback.wav']);
        await ev('Ended', { sid: 'b' });
        expect(sounding()).toEqual([]);

        await ev('Outgoing', { sid: 'c', to: PEER });
        expect(sounding()).toEqual(['ringback.wav']);
        await ev('Failed', { sid: 'c', reason: 'no answer' });
        expect(sounding()).toEqual([]);

        await ev('Outgoing', { sid: 'd', to: PEER });
        expect(sounding()).toEqual(['ringback.wav']);
        store.callEngine.hangup('d');
        await flush();
        expect(sounding()).toEqual([]);
        // One player per file for the page's life.
        expect(made.map((a) => file(a.src))).toEqual(['ringback.wav']);
    });

    it('sounds the busy tone once when the peer declines our call (or is busy), not for other ends', async () => {
        const { ev } = await wired();
        await ev('Outgoing', { sid: 'a', to: PEER });
        await ev('Ringing', { sid: 'a' });
        await ev('Ended', { sid: 'a', outcome: 'declined' });
        expect(sounding()).toEqual(['busy.wav']);
        const busy = made.find((a) => file(a.src) === 'busy.wav')!;
        expect(busy.loop).toBe(false);
        // Unanswered, ended after it was taken, an incoming call declined: no busy tone.
        log = [];
        await ev('Outgoing', { sid: 'b', to: PEER });
        await ev('Ended', { sid: 'b', outcome: 'unanswered' });
        await ev('Incoming', { sid: 'c', from: PEER });
        await ev('Ended', { sid: 'c', outcome: 'declined' });
        await ev('Outgoing', { sid: 'd', to: PEER });
        await ev('Active', { sid: 'd' });
        await ev('Ended', { sid: 'd', outcome: 'declined' });
        expect(log.filter((l) => l === 'play busy.wav')).toEqual([]);
    });

    it('keeps the busy tone quiet with the Sound switch off', async () => {
        const { store, ev } = await wired();
        store.settings.set('notify_sound', '0');
        await ev('Outgoing', { sid: 'a', to: PEER });
        await ev('Ended', { sid: 'a', outcome: 'declined' });
        expect(log).toEqual([]);
    });

    it('loops the ringtone while a call rings at us, and stops it on Answer and on Decline', async () => {
        const { store, ev } = await wired();
        await ev('Incoming', { sid: 'i', from: PEER });
        expect(sounding()).toEqual(['ring.wav']);
        expect(made[0]!.loop).toBe(true);
        store.callEngine.accept('i');
        await flush();
        expect(sounding()).toEqual([]);

        await ev('Incoming', { sid: 'j', from: PEER });
        expect(sounding()).toEqual(['ring.wav']);
        store.callEngine.reject('j');
        await flush();
        expect(sounding()).toEqual([]);

        // The caller giving up: Ended.
        await ev('Incoming', { sid: 'k', from: PEER });
        await ev('Ended', { sid: 'k' });
        expect(sounding()).toEqual([]);
    });

    it('never plays two at once: the ringtone wins over the ringback, and the ringback comes back after', async () => {
        const { ev } = await wired();
        await ev('Outgoing', { sid: 'o', to: PEER });
        await ev('Incoming', { sid: 'i', from: 'mira@example.net' });
        expect(sounding()).toEqual(['ring.wav']);
        await ev('Ended', { sid: 'i' });
        expect(sounding()).toEqual(['ringback.wav']);
        expect(log).toEqual(['play ringback.wav', 'pause ringback.wav', 'play ring.wav', 'pause ring.wav', 'play ringback.wav']);
        // Two calls of ours ringing out: still one tone, played once.
        await ev('Outgoing', { sid: 'o2', to: 'mira@example.net' });
        expect(log.filter((l) => l.startsWith('play')).length).toBe(3);
        expect(sounding()).toEqual(['ringback.wav']);
    });

    it("is silent with the notices' Sound off, and stops or starts at once when it is switched", async () => {
        const { store, ev } = await wired();
        store.settings.set('notify_sound', '0');
        await ev('Incoming', { sid: 'i', from: PEER });
        expect(sounding()).toEqual([]);
        store.settings.set('notify_sound', '1');
        expect(sounding()).toEqual(['ring.wav']);
        store.settings.set('notify_sound', '0');
        expect(sounding()).toEqual([]);
    });

    it('plays no ringtone with ring off, the ringback still', async () => {
        const { ev } = await wired({ ring: false });
        await ev('Incoming', { sid: 'i', from: PEER });
        expect(sounding()).toEqual([]);
        await ev('Outgoing', { sid: 'o', to: PEER });
        expect(sounding()).toEqual(['ringback.wav']);
        expect(made.map((a) => file(a.src))).toEqual(['ringback.wav']);
    });

    it('plays nothing where the shell plays every tone (Android: ring and ringback off)', async () => {
        const { ev } = await wired({ ring: false, ringback: false });
        await ev('Incoming', { sid: 'i', from: PEER });
        await ev('Ended', { sid: 'i' });
        await ev('Outgoing', { sid: 'o', to: PEER });
        await ev('Ringing', { sid: 'o' });
        await ev('Ended', { sid: 'o', outcome: 'declined' });
        expect(log).toEqual([]);
    });

    it('rings for a call still ringing when the page comes up (the calls list)', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'i', from: PEER } as never);
        await flush();
        new CallSounds(store, { ring: true });
        expect(sounding()).toEqual(['ring.wav']);
    });

    it('goes quiet as the page goes, one controller per store', async () => {
        const { transport, store } = await seededStore({ [ACC]: [] });
        const handlers: Array<[string, () => void]> = [];
        const win = { addEventListener: (name: string, fn: () => void) => void handlers.push([name, fn]) };
        const a = installCallSounds(store, { ring: true }, win as never);
        expect(installCallSounds(store, { ring: true }, win as never)).toBe(a);
        expect(handlers.map(([name]) => name)).toEqual(['pagehide']);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'i', from: PEER } as never);
        await flush();
        expect(sounding()).toEqual(['ring.wav']);
        handlers[0]![1]();
        expect(a.playing).toBe('');
        expect(sounding()).toEqual([]);
    });

    it('lets a refused play go quietly', async () => {
        vi.stubGlobal(
            'Audio',
            class {
                loop = false;
                currentTime = 0;
                play() {
                    return Promise.reject(new Error('NotAllowedError'));
                }
                pause() {}
            },
        );
        const { ev, sounds } = await wired();
        await ev('Outgoing', { sid: 's', to: PEER });
        await flush();
        expect(sounds.playing).toBe('ringback');
    });
});

describe('callTone', () => {
    const call = (over: Partial<Call>) => ({ key: over.sid ?? 'k', direction: 'outgoing', state: 'calling', ...over }) as Call;
    it('asks for the ringtone, the ringback or nothing', () => {
        expect(callTone({})).toBe('');
        expect(callTone({ a: call({ state: 'calling' }) })).toBe('ringback');
        expect(callTone({ a: call({ state: 'ringing' }) })).toBe('ringback');
        for (const state of ['connecting', 'active', 'ended', 'failed'] as const) expect(callTone({ a: call({ state }) })).toBe('');
        expect(callTone({ a: call({ direction: 'incoming', state: 'ringing' }) })).toBe('ring');
        expect(callTone({ a: call({ direction: 'incoming', state: 'ringing' }) }, false)).toBe('');
        expect(callTone({ a: call({ direction: 'incoming', state: 'connecting' }), b: call({ state: 'ringing' }) })).toBe('ringback');
        expect(callTone({ b: call({ state: 'ringing' }), a: call({ direction: 'incoming', state: 'ringing' }) })).toBe('ring');
    });
});
