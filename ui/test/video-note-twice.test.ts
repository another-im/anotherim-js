// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, Message, Transfer } from '../src/protocol/model.js';
import { HISTORY, attachment } from '../src/protocol/mock/fixtures.js';
import type { Store } from '../src/state/store.js';
import { Ui } from '../src/state/ui.js';
import { voicePlayback } from '../src/state/voice-playback.js';
import { type AimMediaViewer, type PlayFrom, type ViewerItem, openMediaViewer, viewAttachment, viewerItemsOf } from '../src/views/media-viewer.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import type { AimVideoNote } from '../src/views/video-note.js';
import { WAIT } from './timing.js';

/*
 * Issue #320: a round video note playing with its sound, opened full screen,
 * sounded twice, the second copy until the viewer closed. The way in is the
 * reader's: the circle already in its silent loop, a tap for its sound, the
 * full screen button; what is counted is the elements playing unmuted.
 */

const CHAT = 'pavel@another.im';
const ACC = 'ann@another.im';
const base: Message = HISTORY[CHAT]![0]!;

function withAttachment(ts: number, over: Partial<Attachment> & Pick<Attachment, 'url'>): Message {
    return {
        ...base,
        timestamp: ts,
        is_outgoing: false,
        content: { type: 'media', caption: '', attachments: [attachment(over)] },
    } as Message;
}

const CIRCLE = withAttachment(1_000_000, { url: 'https://x/note.mp4', type: 'video', kind: 'video_note', name: 'note.mp4', mime: 'video/mp4', duration: 9000 });
const CLIP = withAttachment(2_000_000, { url: 'https://x/clip.mp4', type: 'video', name: 'clip.mp4', mime: 'video/mp4', duration: 9000 });

const urlOf = (m: Message) => (m.content as { attachments: Attachment[] }).attachments[0]!.url;
const settle = () => new Promise((r) => setTimeout(r, 0));

/** Every media element that was ever played: a removed one is out of the page. */
const played = new Set<HTMLMediaElement>();
const heard = () => [...played].filter((m) => m.isConnected && !m.paused && !m.muted);

/** Playing as an engine plays: `play` is fired only by an element that was paused, `pause` only by one that was not. */
function stubPlayback() {
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) {
        played.add(this);
        if (this.paused) {
            Object.defineProperty(this, 'paused', { value: false, configurable: true });
            this.dispatchEvent(new Event('play'));
        }
        return Promise.resolve();
    });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) {
        if (this.paused) return;
        Object.defineProperty(this, 'paused', { value: true, configurable: true });
        this.dispatchEvent(new Event('pause'));
    });
}

function fakeStore(messages: Message[]) {
    return {
        state: { messages, openChat: CHAT, activeAccount: ACC, chats: [], transfers: {} },
        ui: new Ui(),
        feature: () => ({ names: () => ({}) }),
        openAttachment: async (url: string) => `blob:viewer:${url}`,
        closeAttachment: () => undefined,
        fetchPreview: () => undefined,
    } as unknown as Store;
}

/** A bubble whose file is here, its open-attachment going where the app shell sends it. */
async function rowOf(m: Message, store: Store): Promise<AimMessageRow> {
    const row = document.createElement('aim-message-row') as AimMessageRow;
    row.message = m;
    row.transfers = { [urlOf(m)]: { state: 'done', loaded: 9, total: 9, src: `blob:row:${urlOf(m)}`, width: 384, height: 384, error: '' } as Transfer };
    row.addEventListener('open-attachment', (e) => {
        const d = (e as CustomEvent<{ url: string; mime: string; kind: string; from?: PlayFrom }>).detail;
        viewAttachment(store, d.url, d.mime, d.kind, d.from);
    });
    document.body.appendChild(row);
    await row.updateComplete;
    return row;
}

/** The viewer the store has open, drawn, its file in, playing if the engine would play it. */
async function drawViewer(store: Store) {
    const sheet = store.ui.state.sheets.find((s) => s.kind === 'media-viewer')!;
    const el = document.createElement('aim-media-viewer') as AimMediaViewer;
    el.store = store;
    el.items = sheet.props.items as ViewerItem[];
    el.index = Number(sheet.props.index);
    el.from = (sheet.props.from as PlayFrom | undefined) ?? null;
    document.body.appendChild(el);
    await el.updateComplete;
    await settle();
    await el.updateComplete;
    const media = el.shadowRoot!.querySelector<HTMLMediaElement>('video.movie, .sound audio')!;
    media.dispatchEvent(new Event('loadedmetadata'));
    if (media.hasAttribute('autoplay')) await media.play();
    return { el, media };
}

/** The circle of a row, its silent loop running as in view, then tapped for its sound. */
async function soundingCircle(row: AimMessageRow) {
    const note = row.shadowRoot!.querySelector('aim-video-note') as AimVideoNote;
    await note.updateComplete;
    const video = note.shadowRoot!.querySelector('video')!;
    await video.play();
    expect(heard()).toEqual([]);
    note.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!.click();
    await settle();
    await note.updateComplete;
    expect(heard()).toEqual([video]);
    return { note, video };
}

const expand = (row: AimMessageRow) => row.shadowRoot!.querySelector<HTMLButtonElement>('.expand')!.click();

beforeEach(() => {
    stubPlayback();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
});

afterEach(() => {
    document.body.replaceChildren();
    if (voicePlayback.current) voicePlayback.stopped(voicePlayback.current);
    played.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('a round video note opened full screen while it sounds (#320)', () => {
    it('sounds once, going on from where it stood, and stands paused there once closed', async () => {
        const store = fakeStore([CIRCLE]);
        const row = await rowOf(CIRCLE, store);
        const { note, video } = await soundingCircle(row);
        video.currentTime = 3;
        expand(row);
        const { el, media } = await drawViewer(store);
        expect(heard()).toEqual([media]);
        expect(media.currentTime).toBe(3);
        media.currentTime = 5;
        media.dispatchEvent(new Event('timeupdate'));
        el.remove();
        await note.updateComplete;
        expect(heard()).toEqual([]);
        expect(video.paused).toBe(true);
        expect(video.currentTime).toBe(5);
        // A tap goes on from there.
        note.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!.click();
        await settle();
        expect(heard()).toEqual([video]);
        expect(video.currentTime).toBe(5);
    });

    it('played to its end in the viewer, the circle is back to its silent loop', async () => {
        const store = fakeStore([CIRCLE]);
        const row = await rowOf(CIRCLE, store);
        const { note, video } = await soundingCircle(row);
        Object.defineProperty(video, 'duration', { value: 9, configurable: true });
        video.currentTime = 3;
        expand(row);
        const { el, media } = await drawViewer(store);
        media.currentTime = 9;
        media.dispatchEvent(new Event('timeupdate'));
        el.remove();
        await note.updateComplete;
        expect(heard()).toEqual([]);
        expect(video.muted).toBe(true);
        expect(video.loop).toBe(true);
    });

    it('in its silent loop hands nothing: the viewer plays it from the start', async () => {
        const store = fakeStore([CIRCLE]);
        const row = await rowOf(CIRCLE, store);
        const video = row.shadowRoot!.querySelector('aim-video-note')!.shadowRoot!.querySelector('video')!;
        await video.play();
        video.currentTime = 3;
        expand(row);
        expect('from' in store.ui.state.sheets[0]!.props).toBe(false);
        const { media } = await drawViewer(store);
        expect(heard()).toEqual([media]);
    });

    it('is stopped by the viewer opened another way, the media browser', async () => {
        const store = fakeStore([CIRCLE]);
        const { video } = await soundingCircle(await rowOf(CIRCLE, store));
        openMediaViewer(store, viewerItemsOf([CIRCLE], CHAT), 0);
        const { el, media } = await drawViewer(store);
        expect(heard()).toEqual([media]);
        expect(video.paused).toBe(true);
        el.remove();
        expect(heard()).toEqual([]);
    });

    it('waiting for its bytes as the viewer starts, it does not sound when they land', async () => {
        const store = fakeStore([CLIP]);
        const note = document.createElement('aim-video-note') as AimVideoNote;
        note.state = 'idle';
        document.body.appendChild(note);
        await note.updateComplete;
        note.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!.click();
        openMediaViewer(store, viewerItemsOf([CLIP], CHAT), 0);
        const { media } = await drawViewer(store);
        note.state = 'done';
        note.src = 'blob:late';
        await note.updateComplete;
        await settle();
        expect(heard()).toEqual([media]);
    });

    it('stopped before the engine began to play it is paused, not failed', async () => {
        const store = fakeStore([CIRCLE]);
        const row = await rowOf(CIRCLE, store);
        const note = row.shadowRoot!.querySelector('aim-video-note') as AimVideoNote;
        const video = note.shadowRoot!.querySelector('video')!;
        vi.mocked(HTMLMediaElement.prototype.play).mockRejectedValueOnce(new DOMException('interrupted by pause()', 'AbortError'));
        note.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!.click();
        await settle();
        await note.updateComplete;
        expect(note.shadowRoot!.querySelector('.failed')).toBeNull();
        expect(note.shadowRoot!.querySelector('video')).toBe(video);
    });
});

describe('a video playing in its bubble', () => {
    it.each([
        ['the full screen button', (row: AimMessageRow) => expand(row)],
        ['the media browser', (_: AimMessageRow, store: Store) => openMediaViewer(store, viewerItemsOf([CLIP], CHAT), 0)],
    ])('sounds once in the viewer opened by %s', async (_name, open) => {
        const store = fakeStore([CLIP]);
        const row = await rowOf(CLIP, store);
        const clip = row.shadowRoot!.querySelector<HTMLVideoElement>('video.clip')!;
        await clip.play();
        expect(heard()).toEqual([clip]);
        await vi.waitFor(() => expect(row.shadowRoot!.querySelector('.expand')).not.toBeNull(), WAIT);
        open(row, store);
        const { el, media } = await drawViewer(store);
        expect(heard()).toEqual([media]);
        el.remove();
        expect(heard()).toEqual([]);
    });

    it('and a circle played with its sound stop each other', async () => {
        const store = fakeStore([CIRCLE, CLIP]);
        const circleRow = await rowOf(CIRCLE, store);
        const clip = (await rowOf(CLIP, store)).shadowRoot!.querySelector<HTMLVideoElement>('video.clip')!;
        await clip.play();
        const note = circleRow.shadowRoot!.querySelector('aim-video-note') as AimVideoNote;
        const video = note.shadowRoot!.querySelector('video')!;
        await video.play();
        note.shadowRoot!.querySelector<HTMLButtonElement>('button.face')!.click();
        await settle();
        expect(heard()).toEqual([video]);
        await clip.play();
        expect(heard()).toEqual([clip]);
    });
});
