// @vitest-environment happy-dom
import { render } from 'lit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { voiceRequests, ASK_HOLD_MS } from '../src/state/voice-requests.js';
import { composerGate } from '../src/views/composer-gates.js';
import type { AimVoiceGate, AimVoiceRequestBar } from '../src/views/voice-request.js';
import '../src/views/voice-request.js';
import { MOCK_VOICE_ROOM } from '../src/protocol/mock/rooms.js';
import { calls, rig, until, type Rig } from './views2-cov-helpers.js';

/*
 * Voice in a moderated room (XEP-0045 §8.6) on the mock: in `townhall` ann
 * is a visitor, so the composer is the voice bar, whose Ask to speak asks
 * and turns Asked until the room gives her voice (the composer back) or the
 * hold runs out; in `tacky`, which she moderates, a visitor's request is a
 * bar under the header with Allow and Deny, several stacked as +N, each
 * gone when answered, when the asker got voice some other way, or left.
 */

const TACKY = 'tacky@conference.another.im';

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = '';
});

async function online(r: Rig): Promise<void> {
    await r.backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: r.acc, state: 'connected' } });
    await until(() => r.store.state.connState[r.acc] === 'connected');
}

async function townhall(): Promise<Rig> {
    const r = await rig();
    await online(r);
    r.backend.notify('mock', 'voice_room', {});
    await until(() => r.store.state.chats.some((c) => c.jid === MOCK_VOICE_ROOM));
    return r;
}

function gateFor(r: Rig, jid: string) {
    const chat = r.store.state.chats.find((c) => c.jid === jid)!;
    return composerGate({ store: r.store, acc: r.acc, chat, messages: [] });
}

async function drawn<T extends HTMLElement & { updateComplete: Promise<unknown> }>(tpl: ReturnType<typeof composerGate>, tag: string): Promise<T> {
    const host = document.createElement('div');
    document.body.appendChild(host);
    render(tpl, host);
    const el = host.querySelector(tag) as T;
    await el.updateComplete;
    return el;
}

describe("a visitor's composer", () => {
    it('is the voice bar; Ask to speak asks and says Asked; voice given brings the composer back', async () => {
        const r = await townhall();
        const v = voiceRequests(r.store);
        // The first look reads the role; until then the composer stands.
        gateFor(r, MOCK_VOICE_ROOM);
        await until(() => v.isVisitor(r.acc, MOCK_VOICE_ROOM));
        const bar = await drawn<AimVoiceGate>(gateFor(r, MOCK_VOICE_ROOM), 'aim-voice-gate');
        const root = bar.shadowRoot!;
        expect(root.querySelector('.why')!.textContent).toBe("You can't write here");
        const button = () => root.querySelector<HTMLButtonElement>('.ask-voice')!;
        expect(button().textContent!.trim()).toBe('Ask to speak');
        expect(button().disabled).toBe(false);
        button().click();
        await bar.updateComplete;
        expect(calls(r, 'muc', 'request_voice').map((c) => c.a)).toEqual([{ acc: r.acc, jid: MOCK_VOICE_ROOM }]);
        expect(button().textContent!.trim()).toBe('Asked');
        expect(button().disabled).toBe(true);
        expect(await r.backend.request('mock', 'voice_asked', { jid: MOCK_VOICE_ROOM })).toBe(true);
        // The room's moderator gives her voice: the gate opens.
        r.backend.notify('mock', 'grant_voice', { jid: MOCK_VOICE_ROOM });
        await until(() => v.role(r.acc, MOCK_VOICE_ROOM) === 'participant');
        expect(gateFor(r, MOCK_VOICE_ROOM)).toBeNull();
        expect(v.asked(r.acc, MOCK_VOICE_ROOM)).toBe(false);
        await r.stop();
    });

    it('is Ask to speak again once the hold is over', async () => {
        const r = await townhall();
        const v = voiceRequests(r.store);
        v.role(r.acc, MOCK_VOICE_ROOM);
        await until(() => v.isVisitor(r.acc, MOCK_VOICE_ROOM));
        vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
        let told = 0;
        const off = v.subscribe(() => told++);
        v.ask(r.acc, MOCK_VOICE_ROOM);
        expect(v.asked(r.acc, MOCK_VOICE_ROOM)).toBe(true);
        vi.advanceTimersByTime(ASK_HOLD_MS - 1000);
        expect(v.asked(r.acc, MOCK_VOICE_ROOM)).toBe(true);
        const before = told;
        vi.advanceTimersByTime(1000);
        expect(v.asked(r.acc, MOCK_VOICE_ROOM)).toBe(false);
        expect(told).toBeGreaterThan(before);
        off();
        vi.useRealTimers();
        await r.stop();
    });

    it('is the composer where we have voice, in a room not joined, and while offline', async () => {
        const r = await townhall();
        const v = voiceRequests(r.store);
        gateFor(r, TACKY);
        gateFor(r, MOCK_VOICE_ROOM);
        await until(() => v.role(r.acc, TACKY) === 'moderator' && v.isVisitor(r.acc, MOCK_VOICE_ROOM));
        expect(gateFor(r, TACKY)).toBeNull();
        const chat = r.store.state.chats.find((c) => c.jid === MOCK_VOICE_ROOM)!;
        expect(composerGate({ store: r.store, acc: r.acc, chat: { ...chat, room_state: 'idle' }, messages: [] })).toBeNull();
        expect(composerGate({ store: r.store, acc: r.acc, chat: { ...chat, mux_room: 'x@mux.another.im' }, messages: [] })).toBeNull();
        expect(gateFor(r, MOCK_VOICE_ROOM)).not.toBeNull();
        await r.backend.request('mock', 'emit', { module: 'conn', name: 'State', args: { acc: r.acc, state: 'disconnected' } });
        await until(() => r.store.state.connState[r.acc] !== 'connected');
        expect(gateFor(r, MOCK_VOICE_ROOM)).toBeNull();
        await r.stop();
    });
});

describe("a moderator's voice requests", () => {
    async function bar(r: Rig): Promise<AimVoiceRequestBar> {
        const el = document.createElement('aim-voice-request-bar');
        el.store = r.store;
        el.acc = r.acc;
        el.jid = TACKY;
        document.body.appendChild(el);
        await el.updateComplete;
        return el;
    }

    it('stack under the header, Allow gives voice, Deny answers no', async () => {
        const r = await rig();
        const v = voiceRequests(r.store);
        const el = await bar(r);
        await until(() => v.role(r.acc, TACKY) === 'moderator');
        expect(el.shadowRoot!.querySelector('.bar')).toBeNull();
        r.backend.notify('mock', 'voice_request', { jid: TACKY, nick: 'reed' });
        r.backend.notify('mock', 'voice_request', { jid: TACKY, nick: 'Kalev' });
        await until(() => v.pending(r.acc, TACKY).length === 2);
        await el.updateComplete;
        const root = el.shadowRoot!;
        expect(root.querySelector('.line')!.textContent!.replace(/\s+/g, ' ').trim()).toBe('reed asks to speak+1');
        expect(root.querySelector('.more')!.textContent).toBe('+1');
        root.querySelector<HTMLButtonElement>('.allow')!.click();
        await until(() => calls(r, 'muc', 'answer_voice_request').length === 1);
        expect(calls(r, 'muc', 'answer_voice_request')[0]!.a).toEqual({ acc: r.acc, jid: TACKY, nick: 'reed', allow: true, requester: 'reed@example.net' });
        await el.updateComplete;
        expect(root.querySelector('.bar')!.getAttribute('data-nick')).toBe('Kalev');
        expect(root.querySelector('.more')).toBeNull();
        // The room took the allow: reed's presence says participant.
        const people = await r.backend.request<{ people: Array<{ nick: string; role: string }> }>('muc', 'people', { acc: r.acc, jid: TACKY });
        expect(people.people.find((p) => p.nick === 'reed')!.role).toBe('participant');
        root.querySelector<HTMLButtonElement>('.deny')!.click();
        await until(() => calls(r, 'muc', 'answer_voice_request').length === 2);
        // Kalev is known by nick alone: no requester.
        expect(calls(r, 'muc', 'answer_voice_request')[1]!.a).toEqual({ acc: r.acc, jid: TACKY, nick: 'Kalev', allow: false });
        await el.updateComplete;
        expect(root.querySelector('.bar')).toBeNull();
        await r.stop();
    });

    it("Allow names the asker by the full JID the room's form gave (interop#88 bug 1)", async () => {
        const r = await rig();
        const v = voiceRequests(r.store);
        const el = await bar(r);
        await until(() => v.role(r.acc, TACKY) === 'moderator');
        // ejabberd's form: muc#jid is the occupant's full JID; a bare one finds no occupant there.
        r.backend.notify('mock', 'voice_request', { jid: TACKY, nick: 'reed', from: 'reed@example.net/monocles.Xy7' });
        await until(() => v.pending(r.acc, TACKY).length === 1);
        expect(v.pending(r.acc, TACKY)[0]!.jid).toBe('reed@example.net/monocles.Xy7');
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.allow')!.click();
        await until(() => calls(r, 'muc', 'answer_voice_request').length === 1);
        expect(calls(r, 'muc', 'answer_voice_request')[0]!.a).toEqual({
            acc: r.acc,
            jid: TACKY,
            nick: 'reed',
            allow: true,
            requester: 'reed@example.net/monocles.Xy7',
        });
        await r.stop();
    });

    it('go when the asker got voice another way or left; one asking twice is one line; none shown where we do not moderate', async () => {
        const r = await townhall();
        const v = voiceRequests(r.store);
        v.role(r.acc, TACKY);
        v.role(r.acc, MOCK_VOICE_ROOM);
        await until(() => v.role(r.acc, TACKY) === 'moderator' && v.isVisitor(r.acc, MOCK_VOICE_ROOM));
        r.backend.notify('mock', 'voice_request', { jid: TACKY, nick: 'reed' });
        r.backend.notify('mock', 'voice_request', { jid: TACKY, nick: 'reed' });
        r.backend.notify('mock', 'voice_request', { jid: TACKY, nick: 'bot' });
        await until(() => v.pending(r.acc, TACKY).length === 2);
        expect(v.pending(r.acc, TACKY).map((p) => p.nick)).toEqual(['reed', 'bot']);
        // Given voice from the members pane.
        await r.backend.request('muc', 'role', { acc: r.acc, jid: TACKY, nick: 'reed', role: 'participant' });
        await until(() => v.pending(r.acc, TACKY).length === 1);
        expect(v.pending(r.acc, TACKY).map((p) => p.nick)).toEqual(['bot']);
        await r.backend.request('muc', 'kick', { acc: r.acc, jid: TACKY, nick: 'bot' });
        await until(() => v.pending(r.acc, TACKY).length === 0);
        // A request in a room where we are a visitor is not ours to answer.
        r.backend.notify('mock', 'voice_request', { jid: MOCK_VOICE_ROOM, nick: 'mira' });
        await new Promise((ok) => setTimeout(ok, 20));
        expect(v.pending(r.acc, MOCK_VOICE_ROOM)).toEqual([]);
        await r.stop();
    });
});
