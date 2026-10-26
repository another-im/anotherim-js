// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { modules } from '../src/edition.js';
import { clearWallpaperImage, setWallpaperKind } from '../src/state/wallpaper.js';
import { calls, rig, sheetEl, overlaysFor, reply, tick, until, type Rig } from './views2-cov-helpers.js';
import '../src/views/preferences.js';

/*
 * The settings sheet's corners the other tests leave: an account's page
 * stepped back from, the subtitles of a build without backup or calls,
 * the app's own certificates removed, encryption removed and pending, a
 * failure to clear the sent files or forget an auto-download host, the
 * wallpaper picked through its file input, and the log's native loggers
 * and file path where the backend has them.
 */

type Prefs = HTMLElement & { updateComplete: Promise<unknown> };

const g = globalThis as { __TAURI_INTERNALS__?: unknown };
const flags = modules as { -readonly [K in keyof typeof modules]: boolean };
const saved = { ...modules };

afterEach(() => {
    document.body.innerHTML = '';
    delete g.__TAURI_INTERNALS__;
    Object.assign(flags, saved);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

function narrowWindow() {
    vi.stubGlobal('matchMedia', (q: string) => ({
        matches: q.includes('max-width'),
        media: q,
        addEventListener() {},
        removeEventListener() {},
    }));
}

async function prefs(r: Rig, props: Record<string, unknown> = {}) {
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('preferences', props);
    const el = await sheetEl<Prefs>(overlays, 'aim-preferences');
    await tick(30);
    await el.updateComplete;
    const root = el.shadowRoot!;
    const settle = async () => {
        await tick(20);
        await el.updateComplete;
    };
    return { el, root, settle };
}

describe("an account's page", () => {
    it('on a phone: the account under the list, and Back steps to the accounts before the list and the sheet', async () => {
        narrowWindow();
        const r = await rig();
        const { el, root, settle } = await prefs(r, { section: 'accounts' });
        root.querySelector<HTMLButtonElement>(`.account-row[data-acc="${r.acc}"]`)!.click();
        await el.updateComplete;
        expect(root.querySelector('.account-jid')!.textContent).toBe(r.acc);
        expect(root.querySelector('.back-accounts')).toBeNull();
        expect(r.store.ui.back()).toBe(true);
        await el.updateComplete;
        expect(root.querySelector('.account-jid')).toBeNull();
        expect(root.querySelector('.account-row')).not.toBeNull();
        // Back again: to the categories, then the sheet closes.
        expect(r.store.ui.back()).toBe(true);
        await settle();
        expect(root.querySelector('.category')).not.toBeNull();
        expect(r.store.ui.back()).toBe(true);
        expect(r.store.ui.state.sheets).toEqual([]);
        await r.stop();
    });

    it('in the desktop dialog: Accounts in the list again goes back from an account to them all', async () => {
        const r = await rig();
        const { el, root } = await prefs(r, { section: 'accounts' });
        root.querySelector<HTMLButtonElement>(`.account-row[data-acc="${r.acc}"]`)!.click();
        await el.updateComplete;
        expect(root.querySelector('.account-title')!.textContent).toContain(r.acc);
        root.querySelector<HTMLButtonElement>('.category[data-section="accounts"]')!.click();
        await el.updateComplete;
        expect(root.querySelector('.account-title')).toBeNull();
        expect(root.querySelector(`.account-row[data-acc="${r.acc}"]`)).not.toBeNull();
        await r.stop();
    });
});

describe('a build without some modules', () => {
    it('names in the subtitles only what the build has, and offers no Use threads without threads', async () => {
        flags.backup = false;
        flags.calls = false;
        flags.threads = false;
        narrowWindow();
        const r = await rig({ hostUploads: true });
        const { el, root } = await prefs(r);
        const sub = (id: string) => root.querySelector(`.category[data-section="${id}"] .sub`)?.textContent?.trim();
        expect(sub('storage')).toBe('Auto-download, media on disk, sent files');
        expect(sub('about')).toBe('Version, libtacky, build');
        root.querySelector<HTMLButtonElement>('.category[data-section="chats"]')!.click();
        await el.updateComplete;
        expect(root.querySelector('.show-stickers')).not.toBeNull();
        expect(root.querySelector('.use-threads')).toBeNull();
        await r.stop();
        document.body.innerHTML = '';

        const plain = await rig();
        const p = await prefs(plain);
        expect(p.root.querySelector('.category[data-section="storage"] .sub')!.textContent!.trim()).toBe('Auto-download, media on disk');
        await plain.stop();
    });
});

describe("the app's own certificates", () => {
    const CERT = { host: 'xmpp.example.org', sha256: 'AB:CD', ignore_until: 0, expired: false };

    it('lists each with Remove, which asks first and forgets it; a refusal is said', async () => {
        g.__TAURI_INTERNALS__ = {};
        const r = await rig();
        let held = [CERT];
        r.answer('setting', 'certificates', () => held);
        const forgot: string[] = [];
        r.answer('setting', 'untrust_certificate', (a) => {
            forgot.push(String(a.host));
            held = [];
            return null;
        });
        const { root, settle } = await prefs(r, { section: 'advanced' });
        await until(() => !!root.querySelector('.app-certificates .cert'));
        const row = root.querySelector<HTMLButtonElement>('.app-certificates .cert')!;
        expect(row.textContent).toContain('xmpp.example.org');
        expect(row.textContent).toContain('Trusted certificate AB:CD');
        // Cancelled: nothing forgotten.
        row.click();
        await until(() => !!r.store.ui.state.dialog);
        expect(r.store.ui.state.dialog).toMatchObject({ title: 'Stop trusting this certificate?' });
        reply(r.store, false);
        await settle();
        expect(forgot).toEqual([]);
        // Confirmed: forgotten, and the list read again.
        root.querySelector<HTMLButtonElement>('.app-certificates .cert')!.click();
        await until(() => !!r.store.ui.state.dialog);
        reply(r.store, true);
        await until(() => !!root.querySelector('.app-certificates .certs-none'));
        expect(forgot).toEqual(['xmpp.example.org']);
        expect(root.querySelector('.app-certificates .cert')).toBeNull();
        await r.stop();
    });

    it('a refusal to forget one says why, and a list that cannot be read shows none', async () => {
        g.__TAURI_INTERNALS__ = {};
        const r = await rig();
        r.answer('setting', 'certificates', () => [CERT]);
        r.answer('setting', 'untrust_certificate', () => {
            throw new Error('the pin store is read-only');
        });
        const { root } = await prefs(r, { section: 'advanced' });
        await until(() => !!root.querySelector('.app-certificates .cert'));
        r.answer('setting', 'certificates', () => {
            throw new Error('unreadable');
        });
        root.querySelector<HTMLButtonElement>('.app-certificates .cert')!.click();
        await until(() => !!r.store.ui.state.dialog);
        reply(r.store, true);
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('the pin store is read-only');
        await until(() => !!root.querySelector('.app-certificates .certs-none'));
        expect(root.querySelector('.app-certificates .cert')).toBeNull();
        await r.stop();
    });
});

describe('encryption removed', () => {
    it('asks before writing the store out as plaintext, then says it turns off at the next start', async () => {
        const r = await rig({ storageStatus: 'unlocked' });
        const { root, settle } = await prefs(r, { section: 'privacy' });
        const action = () => root.querySelector<HTMLButtonElement>('.storage-action')!;
        expect(root.querySelector('.storage-status')!.textContent).toBe('Encrypted');
        expect(action().textContent).toContain('Remove encryption…');
        action().click();
        await until(() => !!r.store.ui.state.dialog);
        expect(r.store.ui.state.dialog).toMatchObject({
            title: 'Remove encryption',
            text: 'Local storage will be written back out as plaintext the next time another.im starts. Continue?',
            danger: true,
        });
        reply(r.store, true);
        await until(() => r.store.state.storageStatus === 'pending-decrypt');
        await settle();
        expect(root.querySelector('.storage-status')!.closest('.row')!.textContent).toContain('Turns off at the next start.');
        expect(action().textContent).toContain('Cancel pending removal');
        await r.stop();
    });
});

describe('Data and storage, refused', () => {
    it('a failed clear of the sent files and a host that cannot be forgotten say why', async () => {
        const r = await rig({ hostUploads: true });
        r.transport.files.outboxTrim = async () => {
            throw new Error('the folder is busy');
        };
        await r.store.setAutofetchHost('files.example.org', true);
        const { root } = await prefs(r, { section: 'storage' });
        root.querySelector<HTMLButtonElement>('.clear-sent-files')!.click();
        await until(() => !!r.store.ui.state.dialog);
        reply(r.store, true);
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('the folder is busy');

        r.answer('autofetch', 'remove', () => {
            throw new Error('not allowed');
        });
        r.store.ui.toast('', 1);
        await until(() => r.store.ui.state.toast === '');
        root.querySelector<HTMLButtonElement>('.autofetch-host')!.click();
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('not allowed');
        expect(r.store.state.autofetchHosts).toEqual(['files.example.org']);
        await r.stop();
    });
});

describe('the wallpaper picture', () => {
    afterEach(() => {
        clearWallpaperImage();
        setWallpaperKind('pattern');
    });

    it('takes the file the chooser hands over (one it cannot read is said), and nothing when none was picked', async () => {
        const r = await rig();
        const { el, root } = await prefs(r, { section: 'appearance' });
        const input = root.querySelector<HTMLInputElement>('input.wallpaper-file')!;
        const picture = () => root.querySelector<HTMLButtonElement>('.wallpaper-picture')!;
        Object.defineProperty(input, 'files', { configurable: true, value: [] });
        input.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(picture().classList.contains('refused')).toBe(false);
        Object.defineProperty(input, 'files', { configurable: true, value: [new File(['not a picture'], 'a.png', { type: 'image/png' })] });
        input.dispatchEvent(new Event('change'));
        await until(() => picture().classList.contains('refused'));
        expect(picture().querySelector('.sub')!.textContent).toBe('That picture could not be read.');
        await r.stop();
    });

    it('says when the picture is too large for the browser to keep', async () => {
        const r = await rig();
        const { el, root } = await prefs(r, { section: 'appearance' });
        vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
            throw new DOMException('full', 'QuotaExceededError');
        });
        await (el as Prefs & { takeWallpaper(f: Blob, e: (f: Blob) => Promise<string>): Promise<void> }).takeWallpaper(new Blob(['x']), async () => 'data:image/jpeg;base64,/9j/');
        await el.updateComplete;
        expect(root.querySelector('.wallpaper-picture .sub')!.textContent).toBe('That picture is too large to keep in this browser.');
        await r.stop();
    });
});

describe('the log, where the backend has a file and native loggers', () => {
    it('offers Log WebRTC internals and the file path, copied with a tap', async () => {
        const r = await rig();
        r.answer('log', 'get_native_level', () => 'none');
        r.answer('log', 'get_file', () => '/home/ann/.local/state/another-im/log.txt');
        // The answers above are read at the next refresh: a log setting written.
        r.store.settings.set('log_level', 'info');
        const { preferences } = await import('../src/state/preferences.js');
        await preferences(r.store).refresh();
        const copied: Array<[string, string | undefined]> = [];
        r.store.ui.copy = async (text: string, what?: string) => void copied.push([text, what]);
        const { root, settle } = await prefs(r, { section: 'advanced' });
        await until(() => !!root.querySelector('.log-native') && !!root.querySelector('.path'));
        const native = root.querySelector<HTMLButtonElement>('.log-native')!;
        expect(native.getAttribute('aria-checked')).toBe('false');
        native.click();
        await settle();
        expect(r.store.settings.get('log_native', '')).toBe('1');
        expect(calls(r, 'log', 'set_native_level').at(-1)!.a).toMatchObject({ level: 'debug' });
        native.click();
        await settle();
        expect(r.store.settings.get('log_native', '')).toBe('0');
        const path = root.querySelector<HTMLButtonElement>('.path')!;
        expect(path.textContent).toContain('/home/ann/.local/state/another-im/log.txt');
        path.click();
        expect(copied).toEqual([['/home/ann/.local/state/another-im/log.txt', 'Path copied']]);
        await r.stop();
    });
});
