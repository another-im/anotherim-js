// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message, Transfer } from '../src/protocol/model.js';
import { share } from '../src/protocol/mock/fixtures.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/voice-note.js';
import { STALL_MS, type AimVoiceNote } from '../src/views/voice-note.js';
import { WAIT } from './timing.js';

/*
 * Issue #183: a voice note's download says where it stands -- a ring round
 * the button and the percentage while bytes come (an arc going round while
 * the size is unknown), Stalled when none came for a while, Failed when it
 * failed, a tap on either a retry -- and the button plays only once the
 * note is here.
 */

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

async function note(set: (el: AimVoiceNote) => void = () => {}): Promise<AimVoiceNote> {
    const el = document.createElement('aim-voice-note') as AimVoiceNote;
    el.duration = 7_000;
    set(el);
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

const button = (el: AimVoiceNote) => el.shadowRoot!.querySelector<HTMLButtonElement>('.play')!;
const time = (el: AimVoiceNote) => el.shadowRoot!.querySelector('.time')!.textContent!.trim();
const ring = (el: AimVoiceNote) => el.shadowRoot!.querySelector('svg.ring');
const arc = (el: AimVoiceNote) => ring(el)?.querySelector('.arc')?.getAttribute('stroke-dasharray');

describe('a voice note being fetched', () => {
    it('draws a ring as far as the bytes go and says the percentage, the button not playable yet', async () => {
        const el = await note((v) => {
            v.state = 'active';
            v.loaded = 4_000;
            v.total = 10_000;
        });
        expect(arc(el)).toBe('40 100');
        expect(ring(el)!.classList.contains('spin')).toBe(false);
        expect(time(el)).toBe('40%');
        expect(button(el).disabled).toBe(true);
        expect(button(el).title).toBe('Loading…');
        expect(button(el).getAttribute('aria-busy')).toBe('true');
        el.loaded = 9_000;
        await el.updateComplete;
        expect(arc(el)).toBe('90 100');
        expect(time(el)).toBe('90%');
    });

    it('turns an arc round while the size is not known, and keeps the length in the time', async () => {
        const el = await note((v) => {
            v.state = 'active';
            v.loaded = 100;
        });
        expect(ring(el)!.classList.contains('spin')).toBe(true);
        expect(arc(el)).toBe('25 100');
        expect(time(el)).toBe('0:07');
        expect(button(el).disabled).toBe(true);
    });

    it('is playable, with no ring, once the note is here', async () => {
        const el = await note((v) => {
            v.state = 'done';
            v.src = 'blob:note';
        });
        expect(ring(el)).toBeNull();
        expect(button(el).disabled).toBe(false);
        expect(button(el).title).toBe('Play');
        expect(time(el)).toBe('0:07');
    });
});

describe('a voice note whose download stalls', () => {
    it('waits STALL_MS for a byte, every byte starting the wait again', () => {
        expect(STALL_MS).toBe(15_000);
    });

    it('says Stalled when no byte came for a while, and a tap stops it and asks for it again from the start', async () => {
        vi.useFakeTimers();
        const el = await note((v) => {
            v.stallMs = 1_000;
            v.state = 'active';
            v.loaded = 100;
            v.total = 1_000;
        });
        // Bytes keep coming: no stall, however long it takes in all.
        vi.advanceTimersByTime(900);
        el.loaded = 200;
        await el.updateComplete;
        vi.advanceTimersByTime(900);
        await el.updateComplete;
        expect(time(el)).toBe('20%');
        expect(button(el).disabled).toBe(true);
        // Then none for the whole wait.
        vi.advanceTimersByTime(200);
        await el.updateComplete;
        expect(time(el)).toBe('Stalled');
        expect(button(el).disabled).toBe(false);
        expect(button(el).title).toBe('Retry');
        expect(button(el).classList.contains('retry')).toBe(true);
        expect(ring(el)).toBeNull();

        const cancel = vi.fn();
        const load = vi.fn();
        el.addEventListener('want-cancel', cancel);
        el.addEventListener('want-load', load);
        button(el).click();
        await el.updateComplete;
        expect(cancel).toHaveBeenCalledOnce();
        expect(load).not.toHaveBeenCalled();
        // Busy until the cancel has landed, not a second retry.
        expect(button(el).disabled).toBe(true);
        // The cancel lands (`idle`): it is asked for again.
        el.state = 'idle';
        el.loaded = 0;
        await el.updateComplete;
        expect(load).toHaveBeenCalledOnce();
        el.state = 'active';
        await el.updateComplete;
        expect(ring(el)).not.toBeNull();
        expect(time(el)).toBe('0%');
        el.state = 'done';
        el.src = 'blob:note';
        await el.updateComplete;
        expect(button(el).disabled).toBe(false);
        expect(button(el).title).toBe('Play');
        // Done, the old wait says nothing.
        vi.advanceTimersByTime(5_000);
        await el.updateComplete;
        expect(time(el)).toBe('0:07');
    });

    it('a stall cleared by a late byte goes back to the ring', async () => {
        vi.useFakeTimers();
        const el = await note((v) => {
            v.stallMs = 500;
            v.state = 'active';
            v.loaded = 100;
            v.total = 1_000;
        });
        vi.advanceTimersByTime(600);
        await el.updateComplete;
        expect(time(el)).toBe('Stalled');
        el.loaded = 500;
        await el.updateComplete;
        expect(time(el)).toBe('50%');
        expect(button(el).disabled).toBe(true);
    });

    it('stops its clock when it leaves the page', async () => {
        vi.useFakeTimers();
        const el = await note((v) => {
            v.stallMs = 500;
            v.state = 'active';
        });
        el.remove();
        expect(vi.getTimerCount()).toBe(0);
    });
});

describe('a voice note whose download failed', () => {
    it('says Failed, and the button is a retry that asks for it again and plays it once here', async () => {
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
        const el = await note((v) => (v.state = 'failed'));
        expect(time(el)).toBe('Failed');
        expect(button(el).title).toBe('Retry');
        expect(button(el).classList.contains('retry')).toBe(true);
        expect(button(el).disabled).toBe(false);
        const load = vi.fn();
        el.addEventListener('want-load', load);
        button(el).click();
        await el.updateComplete;
        expect(load).toHaveBeenCalledOnce();
        el.state = 'active';
        await el.updateComplete;
        expect(button(el).disabled).toBe(true);
        expect(time(el)).not.toBe('Failed');
        el.state = 'done';
        el.src = 'blob:note';
        await el.updateComplete;
        await vi.waitFor(() => expect(play).toHaveBeenCalledOnce(), WAIT);
    });
});

describe('in a chat row', () => {
    const url = 'https://dl.example/GET/voice-183.ogg';
    const m: Message = {
        timestamp: 1000,
        from_jid: 'anna@example.com',
        is_outgoing: false,
        edited: false,
        edited_ts: 0,
        retracted: false,
        reply_to_ts: 0,
        reactions: {},
        content: share({ url, mime: 'audio/ogg', name: 'voice.ogg', size: 2_000, kind: 'voice', duration: 3000 }),
    };

    async function row(tr?: Transfer): Promise<{ row: AimMessageRow; voice: AimVoiceNote }> {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        el.message = m;
        el.transfers = tr ? { [url]: tr } : {};
        document.body.appendChild(el);
        await el.updateComplete;
        const voice = el.shadowRoot!.querySelector('aim-voice-note')!;
        await voice.updateComplete;
        return { row: el, voice };
    }

    it("hands the note the download's progress, the share's size standing in for the server's", async () => {
        const { voice } = await row({ state: 'active', loaded: 500, total: 0, src: '', width: 0, height: 0, error: '' });
        expect(voice.loaded).toBe(500);
        expect(voice.total).toBe(2_000);
        expect(time(voice)).toBe('25%');
        const { voice: told } = await row({ state: 'active', loaded: 500, total: 1_000, src: '', width: 0, height: 0, error: '' });
        expect(told.total).toBe(1_000);
        expect(time(told)).toBe('50%');
    });

    it("cancels the row's download for a retry", async () => {
        const { row: el, voice } = await row({ state: 'active', loaded: 500, total: 1_000, src: '', width: 0, height: 0, error: '' });
        const cancelled = vi.fn();
        el.addEventListener('cancel-download', (e) => cancelled((e as CustomEvent<{ url: string }>).detail.url));
        voice.dispatchEvent(new CustomEvent('want-cancel', { bubbles: true, composed: true }));
        expect(cancelled).toHaveBeenCalledWith(url);
    });
});
