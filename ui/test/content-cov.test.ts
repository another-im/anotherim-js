// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../src/protocol/model.js';
import { cardAction, coordinates, mapsUrl } from '../src/state/content.js';
import { copyImage, copyText } from '../src/state/clipboard.js';
import { seededStore } from './seeded-store.js';
import { autoAnswer, until } from './state-cov-helpers.js';

/*
 * What a card does when tapped, past the vote that content-sends.test.ts
 * walks: a poll not yet sent, a vote or a close the backend refuses, a
 * close asked and declined, the contact and place cards' taps; and the
 * clipboard's way round a refused async clipboard.
 */

const ACC = 'ann@another.im';
const PAVEL = 'pavel@another.im';

function pollRow(id: string): Message {
    return { timestamp: 7, from: PAVEL, body: 'Lunch?', content: { type: 'poll', poll: id ? { id } : undefined } } as unknown as Message;
}

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
});

describe('a card tapped', () => {
    it('a poll not yet sent cannot be voted in or closed', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        await cardAction(store, ACC, PAVEL, pollRow(''), { action: 'vote', choices: [0] });
        expect(store.ui.state.toast).toBe('This poll cannot be voted in yet');
        await cardAction(store, ACC, PAVEL, pollRow(''), { action: 'close-poll' });
        expect(store.ui.state.dialog).toBeNull();
        expect(transport.sent).toEqual([]);
    });

    it('a vote the backend refuses says why', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        autoAnswer(transport, { 'polls.vote': new Error('poll is closed') });
        await cardAction(store, ACC, PAVEL, pollRow('p1'), { action: 'vote', choices: [1] });
        expect(transport.calls('polls', 'vote')[0]![0]).toEqual({ acc: ACC, jid: PAVEL, id: 'p1', choices: [1] });
        expect(store.ui.state.toast).toBe('Could not vote: poll is closed');
    });

    // libtacky 1.5: a vote is a reaction, sealed in an encrypted chat, and nobody could be reached.
    it('a vote that could not be encrypted says why once', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        autoAnswer(transport, { 'polls.vote': new Error('the reaction was not sent: no usable recipients for pavel: none of its devices is trusted') });
        await cardAction(store, ACC, PAVEL, pollRow('p1'), { action: 'vote', choices: [1] });
        expect(store.ui.state.toast).toBe('Could not vote: no usable recipients for pavel: none of its devices is trusted');
    });

    it('closing a poll asks first; declined, nothing is sent; confirmed, it is closed or the refusal said', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        const declined = cardAction(store, ACC, PAVEL, pollRow('p1'), { action: 'close-poll' });
        await until(() => store.ui.state.dialog !== null, 'the confirm');
        const d = store.ui.state.dialog as { type: string; title: string; confirm: string; resolve: (ok: boolean) => void };
        expect([d.type, d.title, d.confirm]).toEqual(['confirm', 'Close the poll?', 'Close poll']);
        d.resolve(false);
        await declined;
        expect(transport.calls('polls', 'close')).toHaveLength(0);

        autoAnswer(transport, { 'polls.close': new Error('not the poll’s author') });
        const refused = cardAction(store, ACC, PAVEL, pollRow('p1'), { action: 'close-poll' });
        await until(() => store.ui.state.dialog !== null, 'the confirm again');
        (store.ui.state.dialog as unknown as { resolve: (ok: boolean) => void }).resolve(true);
        await refused;
        expect(transport.calls('polls', 'close')[0]![0]).toEqual({ acc: ACC, jid: PAVEL, id: 'p1' });
        expect(store.ui.state.toast).toBe('Could not close the poll: not the poll’s author');
    });

    it('a closed poll that the backend took says nothing', async () => {
        const { store, transport } = await seededStore({ [ACC]: [] });
        autoAnswer(transport, { 'polls.close': null });
        const done = cardAction(store, ACC, PAVEL, pollRow('p2'), { action: 'close-poll' });
        await until(() => store.ui.state.dialog !== null, 'the confirm');
        (store.ui.state.dialog as unknown as { resolve: (ok: boolean) => void }).resolve(true);
        await done;
        expect(transport.calls('polls', 'close')).toHaveLength(1);
        expect(store.ui.state.toast).toBe('');
    });

    it('a contact card adds the contact or opens the chat; a place copies its coordinates', async () => {
        const { store } = await seededStore({ [ACC]: [] });
        const row = pollRow('');
        await cardAction(store, ACC, PAVEL, row, { action: 'add-contact', text: 'lena@example.org' });
        expect(store.ui.state.sheets.at(-1)).toMatchObject({ kind: 'add-contact', props: { acc: ACC, text: 'lena@example.org' } });

        const writeText = vi.fn(async () => undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        await cardAction(store, ACC, PAVEL, row, { action: 'copy', text: coordinates(52.51634, 13.37771) });
        expect(writeText).toHaveBeenCalledWith('52.51634, 13.37771');
        expect(store.ui.state.toast).toBe('Copied');

        const open = vi.spyOn(store, 'openChat').mockResolvedValue();
        await cardAction(store, ACC, PAVEL, row, { action: 'open-chat', jid: 'lena@example.org' });
        expect(open).toHaveBeenCalledWith('lena@example.org', ACC);
    });

    it('opens a place in OpenStreetMap on a desktop and as geo: on Android', () => {
        expect(mapsUrl(59.4370001, 24.7535749, false)).toBe('https://www.openstreetmap.org/?mlat=59.437&mlon=24.753575#map=16/59.437/24.753575');
        expect(mapsUrl(59.437, 24.7535749, true)).toBe('geo:59.437,24.753575?q=59.437,24.753575');
    });
});

describe('the clipboard', () => {
    it('falls back to a selected textarea when the async clipboard refuses, and says whether that worked', async () => {
        vi.stubGlobal('navigator', { clipboard: { writeText: async () => Promise.reject(new Error('not allowed')) } });
        const copied: string[] = [];
        const exec = vi.fn((cmd: string) => {
            const ta = document.querySelector('textarea');
            copied.push(`${cmd}:${ta?.value ?? ''}`);
            return true;
        });
        (document as unknown as { execCommand: typeof exec }).execCommand = exec;
        expect(await copyText('hello')).toBe(true);
        expect(copied).toEqual(['copy:hello']);
        // The textarea is gone again.
        expect(document.querySelector('textarea')).toBeNull();
        exec.mockReturnValueOnce(false);
        expect(await copyText('again')).toBe(false);
    });

    it('draws the picture on a canvas for the async clipboard, a PNG', async () => {
        const items: Array<Record<string, Promise<Blob>>> = [];
        vi.stubGlobal(
            'ClipboardItem',
            class {
                constructor(parts: Record<string, Promise<Blob>>) {
                    items.push(parts);
                }
            },
        );
        vi.stubGlobal('navigator', { clipboard: { write: async () => undefined } });
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
        const drawn: unknown[] = [];
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: (...a: unknown[]) => drawn.push(a) } as never);
        vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (cb: BlobCallback, type?: string) {
            cb(new Blob(['png'], { type }));
        });
        expect(await copyImage('blob:picture')).toBe(true);
        const png = await items[0]!['image/png'];
        expect(png.type).toBe('image/png');
        expect(drawn).toHaveLength(1);
    });

    it('a canvas that gives no drawing context, or no PNG, fails the picture', async () => {
        const items: Array<Record<string, Promise<Blob>>> = [];
        vi.stubGlobal(
            'ClipboardItem',
            class {
                constructor(parts: Record<string, Promise<Blob>>) {
                    items.push(parts);
                }
            },
        );
        vi.stubGlobal('navigator', { clipboard: { write: async () => undefined } });
        vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue();
        const ctx = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        await copyImage('blob:picture');
        await expect(items[0]!['image/png']).rejects.toThrow('no 2d canvas');
        ctx.mockReturnValue({ drawImage: () => undefined } as never);
        vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((cb: BlobCallback) => cb(null));
        await copyImage('blob:picture');
        await expect(items[1]!['image/png']).rejects.toThrow('not encoded');
    });
});
