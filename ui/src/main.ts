import './styles/theme.css';
import './styles/app.css';
// First of the modules: its Lit hook must be in place before any view's
// class is defined (state/custom-css.ts).
import { installCustomCss } from './state/custom-css.js';
import { applyTheme, watchSystemTheme } from './state/theme.js';
import { startAccent } from './state/accent.js';
import { applyScale } from './state/scale.js';
import { applyDepth } from './state/depth.js';
import { applySystemFont } from './state/system-font.js';
import { setLanguage } from './i18n/index.js';
import { showBootFailure } from './state/boot-failure.js';
import { captureInstallPrompt } from './state/install.js';
import { startMark } from './startup-trace.js';
import { bootPhase, bootReady, watchBoot } from './boot-watch.js';
import { chosenBackend, startWorkerEarly, workerUrl } from './protocol/backend-choice.js';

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
    startMark('script');
    // The start watched from its first line (boot-watch.ts): its phases into
    // the log, the Android shell told, an error with Retry where it stalls.
    watchBoot();
    bootPhase('script');
    // The browser's offer to install the page as an app (`state/install.ts`)
    // can come before the first paint, so it is listened for first of all.
    captureInstallPrompt();
    // The user's own stylesheet (Expert settings, Custom CSS), unless the
    // address asks for a start without it (`?nocss`).
    installCustomCss();
    // Night until a theme is picked, or the system's choice (`state/theme.ts`),
    // and the accent picked over it (`state/accent.ts`).
    applyTheme();
    watchSystemTheme();
    startAccent();
    // The interface scale kept in this browser (`state/scale.ts`).
    applyScale();
    // Depth on or off (`state/depth.ts`).
    applyDepth();
    // Fira Sans, or the system's own face (`state/system-font.ts`).
    applySystemFont();
    // In a browser, the backend's worker is started now, so its start (the
    // wasm, the interpreter, the store) runs beside the language pack and
    // the views rather than after them; boot.ts's transport takes it over
    // (protocol/backend-choice.ts). Not for the XML console's own window,
    // which has no backend.
    const params = new URLSearchParams(location.search);
    if (!params.get('view') && chosenBackend(params, '__TAURI_INTERNALS__' in globalThis) === 'worker') startWorkerEarly(workerUrl());
    // The pick kept in this browser, else the first of `navigator.languages`
    // this client speaks (`i18n/index.ts`).
    await setLanguage();
    startMark('language');
    bootPhase('language');
    // The XML console's own window (state/xml-console-window.ts): the
    // console alone, with no backend of its own.
    if (params.get('view') === 'xml-console') {
        const { startConsoleWindow } = await import('./console-window.js');
        startConsoleWindow();
        bootReady();
        return;
    }
    // A call's own window on the desktop (state/call-window.ts): the call
    // alone, over the main window's backend.
    if (params.get('view') === 'call' && '__TAURI_INTERNALS__' in globalThis) {
        const { startCallWindow } = await import('./call-window.js');
        await startCallWindow();
        bootReady();
        return;
    }
    // The same window on the mock (`?view=call&backend=mock`), owner and
    // window in this one page (protocol/mock/call-window.ts); only in a
    // build that carries the mock.
    if ((import.meta.env.DEV || import.meta.env.VITE_MOCK === '1') && params.get('view') === 'call' && chosenBackend(params, false) === 'mock') {
        const { startMockCallWindow } = await import('./protocol/mock/call-window.js');
        await startMockCallWindow(params);
        bootReady();
        return;
    }
    const { main } = await import('./boot.js');
    startMark('views');
    bootPhase('views');
    await main();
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
