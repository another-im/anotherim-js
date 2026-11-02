import './styles/theme.css';
import './styles/app.css';
import { applyTheme, watchSystemTheme } from './state/theme.js';
import { startAccent } from './state/accent.js';
import { applyScale } from './state/scale.js';
import { setLanguage } from './i18n/index.js';
import { showBootFailure } from './state/boot-failure.js';
import { captureInstallPrompt } from './state/install.js';

/**
 * Boot, the first half. Two things have to be settled before any view module
 * is evaluated -- not before it renders, before it is *imported*: the
 * theme, its accent and the scale, so the first paint is not a flash of the wrong
 * one, and the language, since a module may build its labels at import time (`t()` at
 * module scope) and the catalogue must already be there. So this file holds
 * no view import at all; `boot.ts` holds them and is loaded only once the
 * language pack is in.
 *
 * `setLanguage()` never throws: a pack that fails to load leaves the page
 * in English, not blank.
 */
async function start(): Promise<void> {
    // The browser's offer to install the page as an app (`state/install.ts`)
    // can come before the first paint, so it is listened for first of all.
    captureInstallPrompt();
    // Night until a theme is picked, or the system's choice (`state/theme.ts`),
    // and the accent picked over it (`state/accent.ts`).
    applyTheme();
    watchSystemTheme();
    startAccent();
    // The interface scale kept in this browser (`state/scale.ts`).
    applyScale();
    // The main window's boot chunks fetched and parsed while the language
    // pack loads; not run until the import below. The console's and a
    // call's windows load none of them.
    const view = new URLSearchParams(location.search).get('view');
    if (view !== 'xml-console' && view !== 'call') preloadBoot(document, __BOOT_PRELOAD__, import.meta.url);
    // The pick kept in this browser, else the first of `navigator.languages`
    // this client speaks (`i18n/index.ts`).
    await setLanguage();
    // The XML console's own window (state/xml-console-window.ts): the
    // console alone, with no backend of its own.
    if (view === 'xml-console') {
        const { startConsoleWindow } = await import('./console-window.js');
        startConsoleWindow();
        return;
    }
    // A call's own window on the desktop (state/call-window.ts): the call
    // alone, over the main window's backend.
    if (view === 'call' && '__TAURI_INTERNALS__' in globalThis) {
        const { startCallWindow } = await import('./call-window.js');
        await startCallWindow();
        return;
    }
    const { main } = await import('./boot.js');
    await main();
}

/**
 * A `<link rel="modulepreload">` for each of boot's chunks, which the build
 * names in `names` (vite.config.ts bootPreload: comma-separated, relative to
 * this chunk, space-padded); nothing where it names none, as in the dev
 * server and the tests, whose marker holds no `.js`.
 */
export function preloadBoot(doc: Document, names: string, base: string): void {
    for (const name of names.split(',')) {
        const file = name.trim();
        if (!file.endsWith('.js')) continue;
        const link = doc.createElement('link');
        link.rel = 'modulepreload';
        // As the entry script is fetched (index.html's crossorigin), so the import finds the same request.
        link.crossOrigin = '';
        link.href = new URL(file, base).href;
        doc.head.append(link);
    }
}

void start().catch((err: unknown) => {
    // Nothing above has a place to put a boot failure, so say it in the page,
    // with a Retry, and one retry of its own per launch (state/boot-failure.ts).
    // A store another tab holds is not a failure of this one: the backend
    // runs in one tab at a time (worker/web/store.js), so say where it is.
    try {
        showBootFailure(err);
    } catch {
        document.body.textContent = String(err);
    }
    console.error(err);
});
