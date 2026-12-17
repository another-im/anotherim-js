// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

/**
 * The two classic scripts index.html runs before the module bundle
 * (public/boot-probe.js and public/boot-guard.js): the probe is written in
 * the bundle's own syntax and sets a flag when it parsed, the guard puts a
 * message in place of the white page when it did not (forge #2). Neither is
 * bundled, so they are read as text and run as the page would run them, and
 * their syntax levels are checked with esbuild: the probe must need exactly
 * the build target, the guard nothing past ES5.
 */
const read = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8');
const probe = read('../public/boot-probe.js');
const guard = read('../public/boot-guard.js');
const config = read('../vite.config.ts');
const html = read('../index.html');
const target = /const BUILD_TARGET = '([a-z0-9]+)'/.exec(config)?.[1];
const lowered = (code: string, to: string) => transformSync(code, { target: to }).code;

declare global {
    interface Window {
        anotherimEngine?: string;
        AndroidShell?: { openLink: (url: string) => string };
    }
}

const run = (code: string) => new Function(code)();
const withUserAgent = (ua: string) => Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });

describe('the engine probe and the boot guard', () => {
    afterEach(() => {
        delete window.anotherimEngine;
        delete window.AndroidShell;
        delete (navigator as { userAgent?: string }).userAgent;
        document.body.innerHTML = '';
    });

    it('the three name one target', () => {
        expect(target).toBe('es2020');
        expect(probe).toContain(`window.anotherimEngine = '${target}'`);
        expect(guard).toContain(`window.anotherimEngine === '${target}'`);
    });

    it('index.html runs the probe, then the guard, before the module bundle', () => {
        const at = (s: string) => html.indexOf(s);
        expect(at('src="./boot-probe.js" vite-ignore')).toBeGreaterThan(0);
        expect(at('src="./boot-guard.js" vite-ignore')).toBeGreaterThan(at('boot-probe.js'));
        expect(at('type="module"')).toBeGreaterThan(at('boot-guard.js'));
    });

    it('the probe needs the build target and nothing newer', () => {
        // Nothing to lower at the target: the probe is within it...
        expect(lowered(probe, target!)).toBe(lowered(probe, 'esnext'));
        // ...and an engine one step older cannot take it as it is: esbuild
        // either rewrites it for es2019 or refuses to (the BigInt literal).
        let older = '';
        try {
            older = lowered(probe, 'es2019');
        } catch {
            // Refused: beyond es2019 for certain.
        }
        expect(older).not.toBe(lowered(probe, 'esnext'));
    });

    it('the guard is ES5', () => {
        expect(lowered(guard, 'es5')).toBe(lowered(guard, 'esnext'));
    });

    it('a parsed probe sets the flag and the guard leaves the page alone', () => {
        run(probe);
        expect(window.anotherimEngine).toBe(target);
        run(guard);
        expect(document.body.children.length).toBe(0);
    });

    it("answers the Android shell's question from the start: starting, or stopped on an engine too old", () => {
        const ask = () => (window as { __anotherBoot?: () => string }).__anotherBoot?.();
        run(probe);
        run(guard);
        expect(ask()).toBe('boot:html');
        delete window.anotherimEngine;
        run(guard);
        // The shell leaves the guard's message on screen rather than reload it.
        expect(ask()).toBe('stalled:engine');
        delete (window as { __anotherBoot?: unknown }).__anotherBoot;
    });

    it('without the flag, on Android: update the System WebView, with the Play links', () => {
        withUserAgent('Mozilla/5.0 (Linux; Android 11; Pixel 4) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/83.0.4103.106 Mobile Safari/537.36');
        run(guard);
        const box = document.getElementById('boot-guard')!;
        expect(box.querySelector('h1')!.textContent).toBe('Update Android System WebView');
        const links = [...box.querySelectorAll('a')].map((a) => a.getAttribute('href'));
        expect(links).toEqual([
            'market://details?id=com.google.android.webview',
            'https://play.google.com/store/apps/details?id=com.google.android.webview',
        ]);
    });

    it("in the Android app the link goes through the shell's opener, as https", () => {
        withUserAgent('Mozilla/5.0 (Linux; Android 11; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/83.0.4103.106 Mobile Safari/537.36');
        const openLink = vi.fn(() => 'ok');
        window.AndroidShell = { openLink };
        run(guard);
        const link = document.querySelector<HTMLAnchorElement>('#boot-guard a')!;
        const click = new MouseEvent('click', { bubbles: true, cancelable: true });
        link.dispatchEvent(click);
        expect(openLink).toHaveBeenCalledWith('https://play.google.com/store/apps/details?id=com.google.android.webview');
        expect(click.defaultPrevented).toBe(true);
    });

    it('without the flag, elsewhere: this browser is too old, and no Play link', () => {
        withUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/13.0 Safari/605.1.15');
        run(guard);
        const box = document.getElementById('boot-guard')!;
        expect(box.querySelector('h1')!.textContent).toBe('This browser is too old');
        expect(box.querySelector('a')).toBeNull();
    });
});
