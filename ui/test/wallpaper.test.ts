// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    WALLPAPER_IMAGE_KEY,
    WALLPAPER_KEY,
    WallpaperError,
    chooseWallpaperImage,
    clearWallpaperImage,
    onWallpaperChange,
    setWallpaperKind,
    wallpaperImage,
    wallpaperKind,
} from '../src/state/wallpaper.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';
const encoded = (url: string) => async () => url;

describe('the chat wallpaper', () => {
    afterEach(() => {
        clearWallpaperImage();
        setWallpaperKind('pattern');
    });

    it('is the pattern until picked otherwise, and keeps a pick in this browser', () => {
        expect(wallpaperKind()).toBe('pattern');
        expect(wallpaperImage()).toBeNull();
        expect(localStorage.getItem(WALLPAPER_KEY)).toBeNull();

        const heard = vi.fn();
        const off = onWallpaperChange(heard);
        setWallpaperKind('plain');
        expect(wallpaperKind()).toBe('plain');
        expect(localStorage.getItem(WALLPAPER_KEY)).toBe('plain');
        expect(heard).toHaveBeenCalledTimes(1);

        // The same again is nothing; the default clears the key rather than writing it.
        setWallpaperKind('plain');
        expect(heard).toHaveBeenCalledTimes(1);
        setWallpaperKind('pattern');
        expect(localStorage.getItem(WALLPAPER_KEY)).toBeNull();
        expect(heard).toHaveBeenCalledTimes(2);
        off();
        setWallpaperKind('plain');
        expect(heard).toHaveBeenCalledTimes(2);
    });

    it('refuses "image" while there is no picture', () => {
        setWallpaperKind('image');
        expect(wallpaperKind()).toBe('pattern');
        expect(localStorage.getItem(WALLPAPER_KEY)).toBeNull();
    });

    it('keeps a picture as the encoder returns it, puts it in force, and forgets it again', async () => {
        const heard = vi.fn();
        const off = onWallpaperChange(heard);
        await chooseWallpaperImage(new Blob(['x']), encoded(JPEG));
        expect(wallpaperKind()).toBe('image');
        expect(wallpaperImage()).toBe(JPEG);
        expect(localStorage.getItem(WALLPAPER_KEY)).toBe('image');
        expect(localStorage.getItem(WALLPAPER_IMAGE_KEY)).toBe(JPEG);
        expect(heard).toHaveBeenCalledTimes(1);

        // Off the picture and back: it is kept for the way back.
        setWallpaperKind('plain');
        expect(wallpaperImage()).toBe(JPEG);
        setWallpaperKind('image');
        expect(wallpaperKind()).toBe('image');

        // Another replaces it.
        await chooseWallpaperImage(new Blob(['y']), encoded(PNG));
        expect(wallpaperImage()).toBe(PNG);

        clearWallpaperImage();
        expect(wallpaperKind()).toBe('pattern');
        expect(wallpaperImage()).toBeNull();
        expect(localStorage.getItem(WALLPAPER_KEY)).toBeNull();
        expect(localStorage.getItem(WALLPAPER_IMAGE_KEY)).toBeNull();
        off();
    });

    it('says why a picture was not taken and changes nothing then', async () => {
        setWallpaperKind('plain');
        await expect(chooseWallpaperImage(new Blob(['x']), async () => 'text/plain')).rejects.toBeInstanceOf(WallpaperError);
        await expect(
            chooseWallpaperImage(new Blob(['x']), async () => {
                throw new Error('bad');
            }),
        ).rejects.toMatchObject({ reason: 'unreadable' });

        // The browser will not keep it: too large, and nothing changes.
        const setItem = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
            throw new DOMException('quota', 'QuotaExceededError');
        });
        try {
            await expect(chooseWallpaperImage(new Blob(['x']), encoded(JPEG))).rejects.toMatchObject({ reason: 'too-large' });
        } finally {
            setItem.mockRestore();
        }
        expect(wallpaperKind()).toBe('plain');
        expect(wallpaperImage()).toBeNull();
        expect(localStorage.getItem(WALLPAPER_IMAGE_KEY)).toBeNull();
    });
});
