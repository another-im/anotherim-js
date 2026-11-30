// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message, Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import { attachVoicePlayback, comesAfter, playHash, voicePlayback, VoicePlayback, type Sounding } from '../src/state/voice-playback.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/video-note.js';
import type { AimVideoNote } from '../src/views/video-note.js';
import '../src/views/voice-note.js';
import type { AimVoiceNote } from '../src/views/voice-note.js';
import { WAIT } from './timing.js';

/*
 * Issue #181: one voice at a time, in any chat, column or window; and a
 * voice note in a chat that plays to its end starts the next unplayed one
 * below it (fetching it first), passing our own over and stopping at a
 * played one, at the end, or on a pause by hand.
 */

let seq = 0;
const uniq = (name: string) => `https://dl.example/GET/${name}-${++seq}.ogg`;

/** Playing in happy-dom: play() and pause() fire what an engine fires. */
function stubPlayback() {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
        Object.defineProperty(this, 'paused', { value: false, configurable: true });
        this.dispatchEvent(new Event('play'));
        return Promise.resolve();
    });
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
        if (this.paused) return;
        Object.defineProperty(this, 'paused', { value: true, configurable: true });
        this.dispatchEvent(new Event('pause'));
    });
    return { play, pause };
}

/** The end of a note, as an engine says it: pause, then ended. */
function end(note: AimVoiceNote) {
    const a = note.shadowRoot!.querySelector('audio')!;
    Object.defineProperty(a, 'paused', { value: true, configurable: true });
    a.dispatchEvent(new Event('pause'));
    a.dispatchEvent(new Event('ended'));
}

const playing = (note: AimVoiceNote) => note.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.title === 'Pause';
const press = (note: AimVoiceNote) => note.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.click();

function voiceMsg(url: string, over: Partial<Message> = {}): Message {
    return {
        timestamp: 1000 + seq,
        from_jid: 'anna@example.com',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: share({ url, mime: 'audio/ogg', name: 'voice.ogg', size: 9, kind: 'voice', duration: 3000 }),
        ...over,
    };
}

function textMsg(): Message {
    return { ...voiceMsg(''), content: { type: 'text', body: 'between' } };
}

const done = (src: string): Transfer => ({ state: 'done', loaded: 9, total: 9, src, error: '' }) as Transfer;

/** A chat's feed as chat-view draws it: the rows in a shadow root, in order. */
async function feed(rows: { m: Message; src?: string }[]) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: 'open' });
    const els: AimMessageRow[] = [];
    for (const r of rows) {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = r.m;
        const url = r.m.content?.type === 'media' ? (r.m.content.attachments?.[0]?.url ?? '') : '';
        el.transfers = r.src && url ? { [url]: done(r.src) } : {};
        root.appendChild(el);
        els.push(el);
    }
    await Promise.all(els.map((e) => e.updateComplete));
    const notes = els.map((e) => e.shadowRoot!.querySelector('aim-voice-note'));
    await Promise.all(notes.map((n) => n?.updateComplete));
    return { root, rows: els, notes };
}

async function lone(src: string, key = uniq('lone')): Promise<AimVoiceNote> {
    const el = document.createElement('aim-voice-note') as AimVoiceNote;
    el.src = src;
    el.playKey = key;
    el.duration = 3000;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

beforeEach(() => {
    try {
        localStorage.clear();
    } catch {
        // No storage: nothing kept.
    }
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('one voice at a time', () => {
    it('starting a note pauses the one playing, wherever it is drawn', async () => {
        const { pause } = stubPlayback();
        const a = await lone('blob:a');
        const { notes } = await feed([{ m: voiceMsg(uniq('b')), src: 'blob:b' }]);
        const b = notes[0]!;
        press(a);
        await a.updateComplete;
        expect(playing(a)).toBe(true);
        press(b);
        await b.updateComplete;
        await a.updateComplete;
        expect(playing(b)).toBe(true);
        expect(playing(a)).toBe(false);
        expect(pause).toHaveBeenCalledOnce();
        expect(voicePlayback.current).toBe(b);
        // Paused by hand, nothing sounds.
        press(b);
        await b.updateComplete;
        expect(voicePlayback.current).toBeNull();
    });

    it('a press on a note not fetched yet stops the one playing at once, and a note waiting for its bytes does not start once another was pressed', async () => {
        const { play } = stubPlayback();
        const a = await lone('blob:a');
        const waiting = await lone('');
        press(a);
        await a.updateComplete;
        expect(playing(a)).toBe(true);
        const asked = vi.fn();
        waiting.addEventListener('want-load', asked);
        press(waiting);
        await waiting.updateComplete;
        await a.updateComplete;
        expect(asked).toHaveBeenCalledOnce();
        expect(playing(a)).toBe(false);
        // Changed their mind: A again, before the other's bytes are in.
        press(a);
        await a.updateComplete;
        expect(playing(a)).toBe(true);
        play.mockClear();
        waiting.src = 'blob:late';
        await waiting.updateComplete;
        await new Promise((r) => setTimeout(r, 0));
        expect(play).not.toHaveBeenCalled();
        expect(playing(a)).toBe(true);
        // The waiting note's button takes a press again.
        expect(waiting.shadowRoot!.querySelector<HTMLButtonElement>('.play')!.disabled).toBe(false);
    });

    it('a round video note played with its sound and a voice note stop each other; its silent loop stops nothing', async () => {
        stubPlayback();
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        const voice = await lone('blob:v');
        const circle = document.createElement('aim-video-note') as AimVideoNote;
        circle.src = 'blob:circle';
        circle.duration = 3000;
        document.body.appendChild(circle);
        await circle.updateComplete;
        press(voice);
        await voice.updateComplete;
        // The silent loop plays (in view) without taking the voice's place.
        circle.shadowRoot!.querySelector('video')!.dispatchEvent(new Event('play'));
        await voice.updateComplete;
        expect(playing(voice)).toBe(true);
        circle.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!.click();
        await vi.waitFor(() => expect(voicePlayback.current).toBe(circle), WAIT);
        await voice.updateComplete;
        expect(playing(voice)).toBe(false);
        press(voice);
        await voice.updateComplete;
        expect(playing(voice)).toBe(true);
        expect(circle.shadowRoot!.querySelector('video')!.paused).toBe(true);
    });

    it("hushes this window's player when another window of the app starts one", async () => {
        const sent: unknown[] = [];
        const channels: FakeChannel[] = [];
        class FakeChannel {
            onmessage: ((e: MessageEvent) => void) | null = null;
            constructor(readonly name: string) {
                channels.push(this);
            }
            postMessage(d: unknown) {
                sent.push(d);
            }
        }
        vi.stubGlobal('BroadcastChannel', FakeChannel);
        const ctl = new VoicePlayback();
        const p: Sounding = { hush: vi.fn() };
        ctl.started(p);
        expect(channels).toHaveLength(1);
        expect(channels[0]!.name).toBe('anotherim.voice');
        const own = sent[0] as { started: string };
        // Our own message echoed back is not another window's.
        channels[0]!.onmessage!(new MessageEvent('message', { data: own }));
        expect(p.hush).not.toHaveBeenCalled();
        channels[0]!.onmessage!(new MessageEvent('message', { data: { started: 'other-window' } }));
        expect(p.hush).toHaveBeenCalledOnce();
        expect(ctl.current).toBeNull();
    });

    it('plays on without the channel where there is none', () => {
        vi.stubGlobal('BroadcastChannel', undefined);
        const ctl = new VoicePlayback();
        const a: Sounding = { hush: vi.fn() };
        const b: Sounding = { hush: vi.fn() };
        ctl.started(a);
        ctl.started(b);
        expect(a.hush).toHaveBeenCalledOnce();
        expect(b.hush).not.toHaveBeenCalled();
    });
});

describe('the next unplayed voice note', () => {
    it('starts the next one below when one ends, fetching it first, passing our own and other rows over, and stops at the end', async () => {
        const { play } = stubPlayback();
        const [ua, ub, uc, ud] = [uniq('a'), uniq('b'), uniq('own'), uniq('d')];
        const { rows, notes } = await feed([
            { m: voiceMsg(ua), src: 'blob:a' },
            { m: textMsg() },
            { m: voiceMsg(ub) },
            { m: voiceMsg(uc, { is_outgoing: true, from_jid: 'me@example.com' }), src: 'blob:own' },
            { m: voiceMsg(ud), src: 'blob:d' },
        ]);
        const [a, , b, own, d] = notes;
        const loads: string[] = [];
        rows[2]!.addEventListener('load-attachment', (e) => loads.push((e as CustomEvent<{ url: string }>).detail.url));
        press(a!);
        await a!.updateComplete;
        end(a!);
        await b!.updateComplete;
        // B is not here yet: it is asked for, and plays once it lands.
        expect(loads).toEqual([ub]);
        rows[2]!.transfers = { [ub]: done('blob:b') };
        await rows[2]!.updateComplete;
        await b!.updateComplete;
        await vi.waitFor(() => expect(playing(b!)).toBe(true), WAIT);
        play.mockClear();
        end(b!);
        await d!.updateComplete;
        // Our own note in between is passed over.
        expect(playing(own!)).toBe(false);
        expect(playing(d!)).toBe(true);
        expect(play).toHaveBeenCalledOnce();
        play.mockClear();
        end(d!);
        await d!.updateComplete;
        expect(play).not.toHaveBeenCalled();
        expect(voicePlayback.current).toBeNull();
    });

    it('stops at a note played before', async () => {
        const { play } = stubPlayback();
        const [ua, ub, uc] = [uniq('a'), uniq('b'), uniq('c')];
        const { notes } = await feed([
            { m: voiceMsg(ua), src: 'blob:a' },
            { m: voiceMsg(ub), src: 'blob:b' },
            { m: voiceMsg(uc), src: 'blob:c' },
        ]);
        const [a, b, c] = notes;
        // B was listened to before; C after it is not reached either.
        press(b!);
        await b!.updateComplete;
        press(b!);
        await b!.updateComplete;
        expect(voicePlayback.isPlayed(ub)).toBe(true);
        play.mockClear();
        press(a!);
        await a!.updateComplete;
        end(a!);
        await b!.updateComplete;
        await c!.updateComplete;
        expect(play).toHaveBeenCalledOnce();
        expect(playing(b!)).toBe(false);
        expect(playing(c!)).toBe(false);
    });

    it('the next note refused by an engine that wants a gesture for sound waits for a press, not failed and not played', async () => {
        const { play } = stubPlayback();
        const [ua, ub] = [uniq('a'), uniq('b')];
        const { notes } = await feed([
            { m: voiceMsg(ua), src: 'blob:a' },
            { m: voiceMsg(ub), src: 'blob:b' },
        ]);
        const [a, b] = notes;
        press(a!);
        await a!.updateComplete;
        play.mockImplementation(() => Promise.reject(new DOMException('gesture', 'NotAllowedError')));
        vi.stubGlobal('fetch', vi.fn());
        end(a!);
        await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2), WAIT);
        await new Promise((r) => setTimeout(r, 0));
        await b!.updateComplete;
        expect(playing(b!)).toBe(false);
        expect(b!.shadowRoot!.querySelector('.error')).toBeNull();
        // No Ogg rewrite tried for what is no codec's fault.
        expect(fetch).not.toHaveBeenCalled();
        expect(voicePlayback.isPlayed(ub)).toBe(false);
        expect(voicePlayback.current).toBeNull();
    });

    it('a pause by hand stops the run', async () => {
        const { play } = stubPlayback();
        const { notes } = await feed([
            { m: voiceMsg(uniq('a')), src: 'blob:a' },
            { m: voiceMsg(uniq('b')), src: 'blob:b' },
        ]);
        const [a, b] = notes;
        press(a!);
        await a!.updateComplete;
        press(a!);
        await a!.updateComplete;
        await b!.updateComplete;
        expect(play).toHaveBeenCalledOnce();
        expect(playing(b!)).toBe(false);
    });

    it('goes on only to a voice note: an attached song is not one, and a song ending starts nothing', async () => {
        const { play } = stubPlayback();
        const song = (url: string): Message => ({
            ...voiceMsg(url),
            content: share({ url, mime: 'audio/mpeg', name: 'song.mp3', size: 9 }),
        });
        const [us, ua, ub] = [uniq('song'), uniq('a'), uniq('b')];
        const { notes } = await feed([
            { m: song(us), src: 'blob:s' },
            { m: voiceMsg(ua), src: 'blob:a' },
            { m: song(ub), src: 'blob:b' },
        ]);
        const [s, a, b] = notes;
        expect(s!.chained).toBe(false);
        expect(a!.chained).toBe(true);
        press(s!);
        await s!.updateComplete;
        end(s!);
        await a!.updateComplete;
        expect(playing(a!)).toBe(false);
        play.mockClear();
        press(a!);
        await a!.updateComplete;
        end(a!);
        await b!.updateComplete;
        expect(play).toHaveBeenCalledOnce();
        expect(playing(b!)).toBe(false);
    });

    it('does not go on from a note outside a chat (the media browser)', async () => {
        const { play } = stubPlayback();
        const a = await lone('blob:a');
        const b = await lone('blob:b');
        press(a);
        await a.updateComplete;
        end(a);
        await b.updateComplete;
        expect(play).toHaveBeenCalledOnce();
        expect(playing(b)).toBe(false);
    });

    it("stays in its own chat's feed", async () => {
        stubPlayback();
        const one = await feed([{ m: voiceMsg(uniq('a')), src: 'blob:a' }]);
        const two = await feed([{ m: voiceMsg(uniq('b')), src: 'blob:b' }]);
        press(one.notes[0]!);
        await one.notes[0]!.updateComplete;
        end(one.notes[0]!);
        await two.notes[0]!.updateComplete;
        expect(playing(two.notes[0]!)).toBe(false);
    });
});

describe('what was played', () => {
    const SALT = '0f'.repeat(16);

    it('is kept on this device as salted hashes of the account, the chat and the address, never the address (FR13 A5)', () => {
        const ctl = new VoicePlayback();
        ctl.useSalt(SALT);
        const url = 'aesgcm://up.example/x/voice.ogg#00112233445566778899aabbccddeeff';
        expect(ctl.isPlayed(url, 'ann@x', 'bob@x')).toBe(false);
        ctl.markPlayed(url, 'ann@x', 'bob@x');
        expect(ctl.isPlayed(url, 'ann@x', 'bob@x')).toBe(true);
        const kept = localStorage.getItem('anotherim.voicePlayed.2')!;
        expect(kept).not.toContain('aesgcm');
        expect(kept).not.toContain('00112233');
        // Not the bare hash of the address: without the store's salt the list confirms nothing.
        expect(kept).not.toContain(playHash(url));
        expect((JSON.parse(kept) as string[])[0]!.split('.')).toHaveLength(3);
        // Read back by the next start of the app, with the same salt; another salt reads nothing.
        const next = new VoicePlayback();
        next.useSalt(SALT);
        expect(next.isPlayed(url, 'ann@x', 'bob@x')).toBe(true);
        expect(next.isPlayed('', 'ann@x', 'bob@x')).toBe(false);
        const other = new VoicePlayback();
        other.useSalt('1e'.repeat(16));
        expect(other.isPlayed(url, 'ann@x', 'bob@x')).toBe(false);
    });

    it('keeps nothing before the store gives its salt, and drops the unsalted list of earlier versions', () => {
        localStorage.setItem('anotherim.voicePlayed', JSON.stringify(['abc']));
        const ctl = new VoicePlayback();
        ctl.markPlayed('u1');
        expect(ctl.isPlayed('u1')).toBe(true);
        expect(localStorage.getItem('anotherim.voicePlayed.2')).toBeNull();
        ctl.useSalt(SALT);
        expect(localStorage.getItem('anotherim.voicePlayed')).toBeNull();
        expect(ctl.isPlayed('u1')).toBe(false);
    });

    it("forgets a chat's marks with its history, an account's with the account, and all with Start over", () => {
        const ctl = new VoicePlayback();
        ctl.useSalt(SALT);
        ctl.markPlayed('n1', 'ann@x', 'bob@x');
        ctl.markPlayed('n2', 'ann@x', 'eve@x');
        ctl.markPlayed('n3', 'cat@y', 'bob@x');
        ctl.forget('ann@x', 'bob@x');
        expect([ctl.isPlayed('n1', 'ann@x', 'bob@x'), ctl.isPlayed('n2', 'ann@x', 'eve@x'), ctl.isPlayed('n3', 'cat@y', 'bob@x')]).toEqual([false, true, true]);
        ctl.forget('ann@x');
        expect([ctl.isPlayed('n2', 'ann@x', 'eve@x'), ctl.isPlayed('n3', 'cat@y', 'bob@x')]).toEqual([false, true]);
        expect((JSON.parse(localStorage.getItem('anotherim.voicePlayed.2')!) as string[]).length).toBe(1);
        ctl.reset();
        expect(ctl.isPlayed('n3', 'cat@y', 'bob@x')).toBe(false);
        expect(localStorage.getItem('anotherim.voicePlayed.2')).toBeNull();
    });

    it('takes its salt from the store, making one at the first open, and forgets on <Cleared> and an account removed', async () => {
        const { fakeBackend } = await import('./fake-transport.js');
        const { transport, backend } = await fakeBackend();
        const values = new Map<string, string>();
        const store = {
            backend,
            settings: {
                read: async (k: string) => values.get(k) ?? '',
                set: (k: string, v: string) => void values.set(k, v),
            },
        } as unknown as Parameters<typeof attachVoicePlayback>[0];
        const ctl = new VoicePlayback();
        attachVoicePlayback(store, ctl);
        await new Promise((r) => setTimeout(r, 0));
        expect(values.get('voice_played_salt')).toMatch(/^[0-9a-f]{32}$/);
        ctl.markPlayed('n1', 'ann@x', 'bob@x');
        ctl.markPlayed('n2', 'ann@x', 'eve@x');
        transport.event('message', 'Cleared', { acc: 'ann@x', jid: 'bob@x' });
        expect([ctl.isPlayed('n1', 'ann@x', 'bob@x'), ctl.isPlayed('n2', 'ann@x', 'eve@x')]).toEqual([false, true]);
        transport.event('account', 'Removed', { acc: 'ann@x' });
        expect(ctl.isPlayed('n2', 'ann@x', 'eve@x')).toBe(false);
        // The same salt at the next open.
        const again = new VoicePlayback();
        attachVoicePlayback(store, again);
        await new Promise((r) => setTimeout(r, 0));
        ctl.markPlayed('n3', 'ann@x', 'bob@x');
        expect(again.isPlayed('n3', 'ann@x', 'bob@x')).toBe(true);
    });

    it('keeps the most recent two thousand', () => {
        const ctl = new VoicePlayback();
        ctl.useSalt(SALT);
        for (let i = 0; i < 2005; i++) ctl.markPlayed(`u${i}`);
        expect(ctl.isPlayed('u0')).toBe(false);
        expect(ctl.isPlayed('u4')).toBe(false);
        expect(ctl.isPlayed('u5')).toBe(true);
        expect(ctl.isPlayed('u2004')).toBe(true);
        expect((JSON.parse(localStorage.getItem('anotherim.voicePlayed.2')!) as string[]).length).toBe(2000);
    });

    it('takes a page order through shadow roots', async () => {
        const { rows, notes } = await feed([{ m: voiceMsg(uniq('a')), src: 'blob:a' }, { m: textMsg() }, { m: voiceMsg(uniq('b')), src: 'blob:b' }]);
        expect(comesAfter(notes[0]!, notes[2]!)).toBe(true);
        expect(comesAfter(notes[2]!, notes[0]!)).toBe(false);
        expect(comesAfter(rows[0]!, notes[2]!)).toBe(true);
        expect(comesAfter(notes[0]!, notes[0]!)).toBe(false);
    });
});
