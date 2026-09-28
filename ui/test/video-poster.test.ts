// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { videoPoster, wireVideoThumbnail } from '../src/protocol/thumbs.js';

/*
 * The poster frame's decode (`videoFrame`) runs a `<video>` against an 8 s
 * clock. happy-dom decodes nothing, so the element here never fires
 * `loadeddata` by itself: the test plays the browser, firing what it wants
 * when it wants. Review 2026-09-28 (M2): a decode the timeout outran was
 * left pending with its element torn down, and its late `error` rejected a
 * promise nobody listened to.
 */
describe('a video poster against the clock', () => {
    let videos: HTMLVideoElement[] = [];
    const create = document.createElement.bind(document);

    beforeEach(() => {
        vi.useFakeTimers();
        videos = [];
        vi.spyOn(document, 'createElement').mockImplementation((tag: string, options?: ElementCreationOptions) => {
            const el = create(tag, options);
            if (tag === 'video') videos.push(el as HTMLVideoElement);
            return el;
        });
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:clip', revokeObjectURL: () => undefined }));
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    const clip = () => new Blob(['not really a video'], { type: 'video/mp4' });

    it('gives up after the timeout, tears the element down, and a late error from it is handled', async () => {
        const poster = videoPoster(clip());
        await vi.advanceTimersByTimeAsync(0);
        expect(videos).toHaveLength(1);
        const video = videos[0]!;
        expect(typeof video.onerror).toBe('function');
        expect(typeof video.onloadeddata).toBe('function');
        const lateError = video.onerror!;
        const lateLoad = video.onloadeddata!;

        await vi.advanceTimersByTimeAsync(8000);
        await expect(poster).resolves.toBeNull();
        // Nothing of the decode is left on the element.
        expect(video.onerror).toBeNull();
        expect(video.onloadeddata).toBeNull();
        expect(video.onseeked).toBeNull();
        expect(video.getAttribute('src')).toBeNull();

        // The browser fires the handlers it was given after the teardown --
        // an error for the emptied src, or the data it finally decoded. With
        // the catch on the decode itself neither is an unhandled rejection
        // (vitest fails the file on one) and neither draws anything.
        lateError.call(video, new Event('error'));
        lateLoad.call(video, new Event('loadeddata'));
        await vi.advanceTimersByTimeAsync(100);
    });

    it('is null at once for bytes the browser will not play, and does not wait for the clock', async () => {
        const poster = videoPoster(clip());
        await vi.advanceTimersByTimeAsync(0);
        videos[0]!.onerror!.call(videos[0]!, new Event('error'));
        await vi.advanceTimersByTimeAsync(0);
        await expect(poster).resolves.toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });

    it('a decode that never answers is not left pending past the timeout', async () => {
        // The wire thumbnail takes the same road; a decode with no `loadeddata`
        // and no `error` ends in the timeout's null, not in a promise that
        // lives as long as the tab.
        const thumb = wireVideoThumbnail(clip());
        await vi.advanceTimersByTimeAsync(8000);
        await expect(thumb).resolves.toBeNull();
        expect(vi.getTimerCount()).toBe(0);
    });
});
