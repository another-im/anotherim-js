// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

/*
 * main.ts's preload of boot's chunks while the language pack loads
 * (vite.config.ts bootPreload writes their names over a marker in the entry
 * chunk): a modulepreload link per name, relative to the entry, and none
 * where the marker was left, as outside a build.
 */

vi.mock('../src/boot.js', () => ({ main: vi.fn(async () => undefined) }));
const { preloadBoot } = await import('../src/main.js');

const links = (doc: Document) => [...doc.head.querySelectorAll('link[rel=modulepreload]')] as HTMLLinkElement[];

describe('preloadBoot', () => {
    it('puts one modulepreload link per name, beside the entry, as the entry is fetched', () => {
        const doc = document.implementation.createHTMLDocument('t');
        preloadBoot(doc, 'boot-AAAA1111.js,empty-space-BBBB2222.js'.padEnd(512, ' '), 'https://app.example/assets/index-CCCC3333.js');
        expect(links(doc).map((l) => l.href)).toEqual(['https://app.example/assets/boot-AAAA1111.js', 'https://app.example/assets/empty-space-BBBB2222.js']);
        expect(links(doc).every((l) => l.crossOrigin === '')).toBe(true);
    });

    it('preloads nothing from the unreplaced marker (the dev server, the tests)', () => {
        const doc = document.implementation.createHTMLDocument('t');
        preloadBoot(doc, __BOOT_PRELOAD__, 'https://app.example/assets/index.js');
        expect(links(doc)).toEqual([]);
    });
});
