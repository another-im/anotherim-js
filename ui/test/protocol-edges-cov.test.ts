// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeFrame, FrameReader } from '../src/protocol/lenpipe.js';
import { parseInbound } from '../src/protocol/frames.js';
import { messagePreview, quoteParts, type Message } from '../src/protocol/model.js';
import { videoPoster } from '../src/protocol/thumbs.js';
import { FakeTransport } from './fake-transport.js';
import { Backend } from '../src/protocol/backend.js';

/*
 * The protocol layer's edges the other suites leave: lenpipe lengths over
 * three- and four-byte characters, an event frame with a module that is not
 * a name, a backend-closed handler that throws, a call log's preview in
 * each of its states, a quoted link with a stray %, and a poster whose
 * element will not reload.
 */

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

describe('lenpipe over every width of character', () => {
    it('counts a frame of euro signs and emoji in UTF-8 bytes, and reads it back whole when it arrives split', () => {
        const text = '["event","message","New",{"body":"5 € — 🦆🦆"}]';
        const framed = encodeFrame(text);
        expect(framed).toBe(`${new TextEncoder().encode(text).length}\n${text}`);
        const r = new FrameReader();
        const cut = framed.indexOf('🦆');
        expect(r.push(framed.slice(0, cut))).toEqual([]);
        expect(r.push(framed.slice(cut))).toEqual([text]);
    });
});

describe('an inbound event frame', () => {
    it('is refused when its module or name is not a string', () => {
        expect(() => parseInbound('["event",1,"New",{}]')).toThrow('event module/name are not strings');
        expect(() => parseInbound('["event","message",null,{}]')).toThrow('event module/name are not strings');
        expect(parseInbound('["event","message","New",{}]')).toEqual(['event', 'message', 'New', {}]);
    });
});

describe('a backend that goes away', () => {
    it('tells every closed handler, one that throws reported and the next still told', async () => {
        const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        let closedBy: ((why: string) => void) | undefined;
        const transport = new FakeTransport();
        const start = transport.start.bind(transport);
        transport.start = async (onFrame, onClosed?: (why: string) => void) => {
            closedBy = onClosed;
            await start(onFrame);
        };
        const backend = new Backend(transport, { timeoutMs: 0 });
        await backend.start();
        const told: string[] = [];
        backend.onClosed(() => {
            throw new Error('a broken notice');
        });
        backend.onClosed((why) => told.push(why));
        closedBy!('the worker died');
        expect(told).toEqual(['the worker died']);
        expect(errors).toHaveBeenCalledWith('anotherim: a backend-closed handler threw', expect.objectContaining({ message: 'a broken notice' }));
        expect(backend.closedReason).toBe('the worker died');
    });
});

describe('a call log\'s preview', () => {
    const call = (state: string, direction: string, video = false): Message =>
        ({
            timestamp: 1,
            is_outgoing: direction === 'out',
            edited: false,
            edited_ts: 0,
            retracted: false,
            reply_to_ts: 0,
            reactions: {},
            content: { type: 'call', state, direction, video, duration_ms: 0, sid: 's', reason: '' },
        }) as unknown as Message;

    it('says how each call went, with a camera for a video call', () => {
        expect(messagePreview(call('unanswered', 'out'), false)).toBe('☎ No answer');
        expect(messagePreview(call('declined', 'out'), false)).toBe('☎ Call declined by contact');
        expect(messagePreview(call('declined', 'in'), false)).toBe('☎ Call declined');
        expect(messagePreview(call('failed', 'in', true), false)).toBe('📹 Call failed');
        expect(messagePreview(call('other_device', 'in'), false)).toBe('☎ Answered on another device');
        const elsewhere = call('declined', 'in');
        (elsewhere.content as { reason: string }).reason = 'other_device';
        expect(messagePreview(elsewhere, false)).toBe('☎ Declined on another device');
    });
});

describe('a quoted link', () => {
    it('reads a name with a stray % as it stands', () => {
        expect(quoteParts('https://x.example/files/100%25done%.png')).toEqual({ kind: 'image', words: 'Photo' });
        expect(quoteParts('https://x.example/files/report%.txt')).toEqual({ kind: '', words: 'https://x.example/files/report%.txt' });
    });
});

describe('a video poster', () => {
    it('is torn down even when its element will not reload', async () => {
        vi.useFakeTimers();
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:clip', revokeObjectURL: vi.fn() }));
        const create = document.createElement.bind(document);
        let video: HTMLVideoElement | undefined;
        vi.spyOn(document, 'createElement').mockImplementation((tag: string, options?: ElementCreationOptions) => {
            const el = create(tag, options);
            if (tag === 'video') {
                video = el as HTMLVideoElement;
                video.load = () => {
                    throw new Error('never loaded');
                };
            }
            return el;
        });
        const poster = videoPoster(new Blob(['x'], { type: 'video/mp4' }));
        await vi.advanceTimersByTimeAsync(0);
        video!.onerror!.call(video!, new Event('error'));
        await vi.advanceTimersByTimeAsync(0);
        await expect(poster).resolves.toBeNull();
        expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:clip');
        expect(video!.getAttribute('src')).toBeNull();
    });
});
