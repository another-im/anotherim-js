// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { mockHandler } from '../src/protocol/mock/handlers.js';
import type { Args } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { logFileName, SAVE_LINES } from '../src/views/sheets/log-view.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeAndroidShell } from './android-shell-fake.js';

/*
 * Settings → Advanced settings → Log (a folded card) → "View log": the end of the backend's log file
 * (`log read`) in a sheet, with Refresh, Copy all and, on the desktop, Save.
 * The backend is the mock, its `log read` replaced per test.
 */

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Shadowed = HTMLElement & { updateComplete: Promise<unknown> };
const g = globalThis as { __TAURI_INTERNALS__?: unknown; AndroidShell?: unknown };

const LINES = Array.from({ length: 5 }, (_, i) => `[2026-10-01 12:00:0${i}.000 warning] ::c: record ${i}`);

/** `log read` answering `reply`, with every call's args kept. */
function logRead(reply: () => { text: string; truncated: boolean; path: string }) {
    const calls: Args[] = [];
    mockHandler('log.read', (args) => {
        calls.push(args);
        return reply();
    });
    return calls;
}

async function opened({ tauri = true, writing = true } = {}) {
    if (tauri) g.__TAURI_INTERNALS__ = {};
    const transport = new MockTransport({ autoScript: false });
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    // View log is offered only while the file is written (the review of 2026-10-27).
    if (writing) store.settings.set('log_to_file', '1');
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.replaceChildren(overlays);
    // One page per category since 2026-10-05: straight to the one this
    // looks at, Advanced settings' Log card since 2026-11-04; a folded card
    // since 2026-11-29, its rows drawn once its head is clicked.
    store.ui.open('preferences', { section: 'expert' });
    await wait(30);
    await overlays.updateComplete;
    const prefs = overlays.shadowRoot!.querySelector('aim-preferences') as Shadowed;
    await prefs.updateComplete;
    prefs.shadowRoot!.querySelector<HTMLButtonElement>('button.fold-head[data-fold="log"]')!.click();
    await prefs.updateComplete;
    return { transport, backend, store, overlays, prefs: prefs.shadowRoot! };
}

/** Open the log from Advanced settings' Log card, unfolded; the sheet, read. */
async function viewLog(overlays: AimOverlays, prefs: ShadowRoot) {
    prefs.querySelector<HTMLButtonElement>('.view-log')!.click();
    await overlays.updateComplete;
    const el = overlays.shadowRoot!.querySelector('aim-log-view') as Shadowed;
    await wait(20);
    await el.updateComplete;
    return el;
}

const button = (el: HTMLElement, cls: string) => el.shadowRoot!.querySelector<HTMLButtonElement>(`button.${cls}`);

afterEach(() => {
    delete g.__TAURI_INTERNALS__;
    delete g.AndroidShell;
    mockHandler('log.read', () => ({ text: '', truncated: false, path: '' }));
});

describe('viewing the log', () => {
    it('is not offered in a browser, where there is no log file', async () => {
        const { backend, prefs } = await opened({ tauri: false });
        expect(prefs.querySelector('.view-log')).toBeNull();
        // The browser keeps the level, its log being the console.
        expect(prefs.querySelector('[data-group="log-level"]')).not.toBeNull();
        await backend.stop();
    });

    it('is offered, with the level, only while the log file is written', async () => {
        const { backend, store, prefs } = await opened({ writing: false });
        const el = (prefs.host as Shadowed);
        expect(prefs.querySelector('.switch.log-to-file')?.getAttribute('aria-checked')).toBe('false');
        expect(prefs.querySelector('.view-log, [data-group="log-level"], .log-native, .path')).toBeNull();
        prefs.querySelector<HTMLButtonElement>('.switch.log-to-file')!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(prefs.querySelector('.view-log')).not.toBeNull();
            expect(prefs.querySelector('[data-group="log-level"]')).not.toBeNull();
        });
        expect(store.settings.get('log_to_file')).toBe('1');
        await backend.stop();
    });

    it('shows the tail newest last, says what was left out, and reads again on Refresh', async () => {
        let text = LINES.join('\n');
        const calls = logRead(() => ({ text, truncated: true, path: '/cache/tacky.log' }));
        const { backend, overlays, prefs } = await opened();
        const el = await viewLog(overlays, prefs);
        const root = el.shadowRoot!;
        expect(calls).toEqual([{}]);
        expect(root.querySelector('pre')!.textContent).toBe(LINES.join('\n'));
        expect(root.querySelector('.path')!.textContent).toBe('/cache/tacky.log');
        expect(root.textContent).toContain('The newest lines; older ones are left out.');
        // The warning the Log card gives travels with the log.
        expect(root.textContent).toContain('The log holds who you talk to');
        // One <pre>, not a node per line.
        expect(root.querySelector('pre')!.childElementCount).toBe(0);

        text = `${text}\n[2026-10-01 12:00:09.000 warning] ::c: newer`;
        button(el, 'refresh')!.click();
        await wait(20);
        await el.updateComplete;
        expect(calls).toHaveLength(2);
        expect(root.querySelector('pre')!.textContent!.endsWith('::c: newer')).toBe(true);
        await backend.stop();
    });

    it('copies what it shows', async () => {
        logRead(() => ({ text: LINES.join('\n'), truncated: false, path: '/cache/tacky.log' }));
        const { backend, store, overlays, prefs } = await opened();
        const copy = vi.spyOn(store.ui, 'copy').mockResolvedValue();
        const el = await viewLog(overlays, prefs);
        expect(el.shadowRoot!.textContent).not.toContain('older ones are left out');
        button(el, 'copy')!.click();
        expect(copy).toHaveBeenCalledWith(LINES.join('\n'));
        await backend.stop();
    });

    it('on the desktop saves up to the backend line bound where the save dialog says', async () => {
        const calls = logRead(() => ({ text: LINES.join('\n'), truncated: false, path: '/cache/tacky.log' }));
        const { transport, backend, store, overlays, prefs } = await opened();
        const save = vi.fn(async (_name: string, _bytes: Uint8Array) => '/home/u/Downloads/log.txt');
        (transport.files as { save?: typeof save }).save = save;
        const toast = vi.spyOn(store.ui, 'toast');
        const el = await viewLog(overlays, prefs);
        button(el, 'save')!.click();
        await wait(20);
        expect(calls.at(-1)).toEqual({ lines: SAVE_LINES });
        expect(save).toHaveBeenCalledTimes(1);
        const [name, bytes] = save.mock.calls[0]!;
        expect(name).toMatch(/^another-im-log-\d{8}-\d{6}\.txt$/);
        expect(new TextDecoder().decode(bytes)).toBe(`${LINES.join('\n')}\n`);
        expect(toast).toHaveBeenCalledWith('Saved to /home/u/Downloads/log.txt.', 5000);
        await backend.stop();
    });

    it('says nothing when the reader closes the save dialog, and that it failed otherwise', async () => {
        logRead(() => ({ text: LINES.join('\n'), truncated: false, path: '/cache/tacky.log' }));
        const { transport, backend, store, overlays, prefs } = await opened();
        // Tauri rejects with the command's error string.
        let answer: unknown = 'cancelled';
        (transport.files as { save?: unknown }).save = async () => {
            throw answer;
        };
        const toast = vi.spyOn(store.ui, 'toast');
        const el = await viewLog(overlays, prefs);
        button(el, 'save')!.click();
        await wait(20);
        expect(toast).not.toHaveBeenCalled();
        answer = '/home/u/x: Permission denied';
        button(el, 'save')!.click();
        await wait(20);
        expect(toast).toHaveBeenCalledWith('Could not save the file.', 5000);
        await backend.stop();
    });

    /** The sheet on Android with the shell's openLog answering `answer`; its calls. */
    async function android(answer: () => string) {
        const calls = logRead(() => ({ text: LINES.join('\n'), truncated: false, path: '/data/tacky.log' }));
        const opened_ = await opened();
        const openLog = vi.fn((_text: string, _title: string) => answer());
        g.AndroidShell = fakeAndroidShell({ openLog });
        const toast = vi.spyOn(opened_.store.ui, 'toast');
        const el = await viewLog(opened_.overlays, opened_.prefs);
        return { ...opened_, el, calls, openLog, toast };
    }

    it('on Android opens the log as a text file, read up to the backend bound, with Copy all kept', async () => {
        const { backend, el, calls, openLog, toast } = await android(() => 'view');
        expect(button(el, 'copy')).not.toBeNull();
        expect(button(el, 'save')).toBeNull();
        button(el, 'open-text')!.click();
        await wait(20);
        expect(calls.at(-1)).toEqual({ lines: SAVE_LINES });
        expect(openLog).toHaveBeenCalledWith(`${LINES.join('\n')}\n`, 'Share log');
        expect(toast).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('on Android takes the share sheet the shell fell back to as done', async () => {
        const { backend, el, openLog, toast } = await android(() => 'share');
        button(el, 'open-text')!.click();
        await wait(20);
        expect(openLog).toHaveBeenCalledTimes(1);
        expect(toast).not.toHaveBeenCalled();
        await backend.stop();
    });

    it('on Android says so when the shell could not write or open the file', async () => {
        const { backend, el, toast } = await android(() => 'error:No space left on device');
        button(el, 'open-text')!.click();
        await wait(20);
        expect(toast).toHaveBeenCalledWith('Could not open the log.', 5000);
        await backend.stop();
    });

    it('on Android says so when the bridge throws', async () => {
        const { backend, el, toast } = await android(() => {
            throw new Error('bridge gone');
        });
        button(el, 'open-text')!.click();
        await wait(20);
        expect(toast).toHaveBeenCalledWith('Could not open the log.', 5000);
        await backend.stop();
    });

    it('says when there is no log file, or it is empty, or it could not be read', async () => {
        let reply: () => { text: string; truncated: boolean; path: string } = () => ({ text: '', truncated: false, path: '' });
        logRead(() => reply());
        const { backend, overlays, prefs } = await opened();
        const el = await viewLog(overlays, prefs);
        const root = el.shadowRoot!;
        expect(root.querySelector('.none')!.textContent).toContain('No log file yet.');
        expect(button(el, 'copy')).toBeNull();

        reply = () => ({ text: '', truncated: false, path: '/cache/tacky.log' });
        button(el, 'refresh')!.click();
        await wait(20);
        await el.updateComplete;
        expect(root.querySelector('.empty')!.textContent).toContain('The log is empty.');

        reply = () => {
            throw new Error('unreadable');
        };
        button(el, 'refresh')!.click();
        await wait(20);
        await el.updateComplete;
        expect(root.querySelector('.failed')!.textContent).toContain('Could not read the log.');
        await backend.stop();
    });
});

describe('the saved log file name', () => {
    it('carries the local date and time', () => {
        expect(logFileName(new Date(2026, 9, 1, 9, 5, 7))).toBe('another-im-log-20261001-090507.txt');
    });
});
