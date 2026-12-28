// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { modules } from '../src/build-config.js';
import { clearWallpaperImage, setWallpaperKind } from '../src/state/wallpaper.js';
import { calls, rig, sheetEl, overlaysFor, reply, tick, until, type Rig } from './views2-cov-helpers.js';
import '../src/views/preferences.js';

/*
 * The settings sheet's corners the other tests leave: an account's page
 * opened from the search and stepped back from (a page under Accounts, in
 * the sheet itself), the subtitles of a build without backup or calls,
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

describe("an account's page from the search", () => {
    it("on a phone: a found row opens the account's page under Accounts in the sheet itself, and Back steps to Accounts, then the list, then out", async () => {
        narrowWindow();
        const r = await rig();
        const { el, root, settle } = await prefs(r);
        root.querySelector<HTMLButtonElement>('.search-toggle')!.click();
        await el.updateComplete;
        const field = root.querySelector<HTMLInputElement>('input.search')!;
        field.value = 'blocked';
        field.dispatchEvent(new Event('input'));
        await until(() => !!root.querySelector('.account-results .account-link--blocked'));
        await settle();
        const row = root.querySelector<HTMLButtonElement>('.account-results .account-link--blocked')!;
        expect(row.closest('.search-miss')).toBeNull();
        row.click();
        await settle();
        // No sheet of its own any more: the account is a page of the settings, and the search is over.
        expect(r.store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        expect(root.querySelector('.results')).toBeNull();
        const heading = () => root.querySelector('aim-sheet')!.getAttribute('heading');
        expect((root.querySelector('aim-account-fields') as HTMLElement & { acc: string }).acc).toBe(r.acc);
        expect(root.querySelector<HTMLElement & { acc: string }>('aim-account-head')!.acc).toBe(r.acc);
        expect(heading()).not.toBe('Accounts');
        // The sheet's own Back names the page it leads to, and leads there.
        const back = () => root.querySelector<HTMLButtonElement>('button.back')!;
        expect(back().title).toBe('Accounts');
        back().click();
        await settle();
        expect(heading()).toBe('Accounts');
        expect(root.querySelector('aim-account-fields')).toBeNull();
        expect(root.querySelector(`.account-row[data-acc="${r.acc}"]`)).not.toBeNull();
        expect(r.store.ui.back()).toBe(true);
        await el.updateComplete;
        expect(r.store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        expect(root.querySelector('.category')).not.toBeNull();
        // The search was left for the page it found: the field is away again.
        expect(root.querySelector<HTMLInputElement>('input.search')).toBeNull();
        expect(r.store.ui.back()).toBe(true);
        expect(r.store.ui.state.sheets).toEqual([]);
        await r.stop();
    });

    it("the `account` sheet asked for is the settings at that account's page, at the card", async () => {
        narrowWindow();
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('account', { acc: r.acc, card: 'blocked' });
        await until(() => r.store.ui.state.sheets.some((s) => s.kind === 'preferences'));
        expect(r.store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        expect(r.store.ui.state.sheets[0]!.props).toMatchObject({ section: 'accounts', acc: r.acc, card: 'blocked' });
        const el = await sheetEl<Prefs>(overlays, 'aim-preferences');
        await until(() => !!el.shadowRoot!.querySelector('aim-account-fields'));
        expect((el.shadowRoot!.querySelector('aim-account-fields') as HTMLElement & { acc: string }).acc).toBe(r.acc);
        await r.stop();
    });
});

describe('a build without some modules', () => {
    // One test until 2026-11-29, with the Threads row below. The redesign gave every page one fixed subtitle
    // ("Auto-download, cache, backup"; "Sound, rooms, microphone, camera"), so a build without
    // the backup or the calls still names them in the list: this fails on the source as it is. It asks what
    // the test always asked, without the old words.
    it('names in the subtitles only what the build has', async () => {
        flags.backup = false;
        flags.calls = false;
        flags.threads = false;
        narrowWindow();
        const r = await rig({ hostUploads: true });
        const { root } = await prefs(r);
        const sub = (id: string) => root.querySelector(`.category[data-section="${id}"] .sub`)?.textContent?.trim();
        expect(sub('storage')).toContain('Auto-download');
        expect(sub('storage')).toContain('cache');
        // No backup in this build.
        expect(sub('storage')).not.toContain('backup');
        // No calls: the united page names only the notifications' rows.
        expect(sub('notifications')).toContain('Sound');
        expect(sub('notifications')).not.toMatch(/microphone|camera/);
        await r.stop();
        document.body.innerHTML = '';

        // And no cache where the shell keeps no copies of sent files.
        const plain = await rig();
        const p = await prefs(plain);
        expect(p.root.querySelector('.category[data-section="storage"] .sub')!.textContent!.trim()).not.toContain('cache');
        await plain.stop();
    });

    it('offers no Threads row without threads, on Appearance and chats, where Send while offline is under Advanced', async () => {
        flags.backup = false;
        flags.calls = false;
        flags.threads = false;
        narrowWindow();
        const r = await rig({ hostUploads: true });
        const { el, root } = await prefs(r);
        // The old Behaviour page is part of Appearance and chats.
        expect(root.querySelector('.category[data-section="behaviour"]')).toBeNull();
        root.querySelector<HTMLButtonElement>('.category[data-section="appearance"]')!.click();
        await el.updateComplete;
        expect(root.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Appearance and chats');
        await el.updateComplete;
        expect(root.querySelector('.card.behaviour .send-offline')).not.toBeNull();
        expect(root.querySelector('.use-threads')).toBeNull();
        await r.stop();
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
        // Privacy and security's Certificates card since 2026-12-14 (Advanced settings' before, Accounts' until 2026-11-29).
        const { root, settle } = await prefs(r, { section: 'privacy' });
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
        // With none left the card is gone.
        await until(() => !root.querySelector('.app-certificates'));
        expect(forgot).toEqual(['xmpp.example.org']);
        expect(root.querySelector('.app-certificates')).toBeNull();
        expect(root.querySelector('.cert')).toBeNull();
        await r.stop();
    });

    it('a refusal to forget one says why, and a list that cannot be read shows none', async () => {
        g.__TAURI_INTERNALS__ = {};
        const r = await rig();
        r.answer('setting', 'certificates', () => [CERT]);
        r.answer('setting', 'untrust_certificate', () => {
            throw new Error('the pin store is read-only');
        });
        const { root } = await prefs(r, { section: 'privacy' });
        await until(() => !!root.querySelector('.app-certificates .cert'));
        r.answer('setting', 'certificates', () => {
            throw new Error('unreadable');
        });
        root.querySelector<HTMLButtonElement>('.app-certificates .cert')!.click();
        await until(() => !!r.store.ui.state.dialog);
        reply(r.store, true);
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('the pin store is read-only');
        // The list read again and unreadable: none, so no card.
        await until(() => !root.querySelector('.app-certificates'));
        expect(root.querySelector('.app-certificates')).toBeNull();
        expect(root.querySelector('.cert')).toBeNull();
        await r.stop();
    });
});

describe('an encrypted store', () => {
    // One status row, and its action only when Not encrypted (the review of 2026-10-27).
    // Privacy and security's Encryption card since 2026-11-29 (Data and storage's before).
    it('offers no action, and a removal still pending keeps its Cancel', async () => {
        const r = await rig({ storageStatus: 'unlocked' });
        const { root } = await prefs(r, { section: 'privacy' });
        expect(root.querySelector('.storage-status')!.closest('.card')!.getAttribute('aria-label')).toBe('Encryption');
        expect(root.querySelector('.storage-status')!.textContent).toBe('Encrypted');
        expect(root.querySelector('.storage-action')).toBeNull();
        expect(root.textContent).not.toContain('Remove encryption');
        await r.stop();
        const p = await rig({ storageStatus: 'pending-decrypt' });
        const { root: pr } = await prefs(p, { section: 'privacy' });
        expect(pr.querySelector('.storage-status')!.closest('.row')!.textContent).toContain('Turns off at the next start.');
        expect(pr.querySelector('.storage-action')!.textContent).toContain('Cancel pending removal');
        await p.stop();
    });
});


describe('Data and storage, refused', () => {
    it('a failed Clear cache says why', async () => {
        const r = await rig({ hostUploads: true });
        r.transport.files.outboxTrim = async () => {
            throw new Error('the folder is busy');
        };
        const { root } = await prefs(r, { section: 'storage' });
        root.querySelector<HTMLButtonElement>('.clear-cache')!.click();
        await until(() => !!r.store.ui.state.dialog);
        reply(r.store, true);
        await until(() => r.store.ui.state.toast !== '');
        expect(r.store.ui.state.toast).toBe('the folder is busy');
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
        // Nothing picked: no refusal, and no picture row on the pattern.
        expect(picture()).toBeNull();
        Object.defineProperty(input, 'files', { configurable: true, value: [new File(['not a picture'], 'a.png', { type: 'image/png' })] });
        input.dispatchEvent(new Event('change'));
        await until(() => !!picture()?.classList.contains('refused'));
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

describe('the log, where the backend has a file', () => {
    it("has WebRTC's own log follow the log level, no switch of its own", async () => {
        const r = await rig();
        r.store.settings.set('log_level', 'info');
        const { preferences } = await import('../src/state/preferences.js');
        await preferences(r.store).refresh();
        const { root, settle } = await prefs(r, { section: 'expert' });
        await until(() => !!root.querySelector('.logs [data-group="log-level"]'));
        expect(root.querySelector('.log-native')).toBeNull();
        expect(calls(r, 'log', 'set_native_level').at(-1)!.a).toMatchObject({ level: 'none' });
        preferences(r.store).set('log_level', 'debug');
        await settle();
        expect(calls(r, 'log', 'set_native_level').at(-1)!.a).toMatchObject({ level: 'debug' });
        preferences(r.store).set('log_level', 'warning');
        await settle();
        expect(calls(r, 'log', 'set_native_level').at(-1)!.a).toMatchObject({ level: 'none' });
        await r.stop();
    });

    it("in the apps: today's file named by the date beside the backend's own, with Open and Send; Send puts it in a picked chat's tray", async () => {
        g.__TAURI_INTERNALS__ = {};
        const r = await rig();
        // The mock keeps the file as libtacky does: set_enabled names its own, set_file another.
        r.answer('log', 'read', () => ({ text: 'one\ntwo', truncated: false, path: '' }));
        r.store.settings.set('log_to_file', '1');
        const { preferences } = await import('../src/state/preferences.js');
        await preferences(r.store).refresh();
        const { root } = await prefs(r, { section: 'expert' });
        await until(() => !!root.querySelector('.logs .log-file'));
        const { dailyLogName } = await import('../src/state/log-days.js');
        expect(calls(r, 'log', 'set_file').at(-1)!.a).toMatchObject({ path: `/mock/cache/libtacky/${dailyLogName()}` });
        expect(root.querySelector('.log-path')!.textContent).toBe(`/mock/cache/libtacky/${dailyLogName()}`);
        expect([...root.querySelectorAll('.log-file .trail button')].map((b) => b.textContent!.trim())).toEqual(['Open', 'Send', 'Anonymous report']);
        root.querySelector<HTMLButtonElement>('.log-send')!.click();
        await until(() => r.store.ui.state.sheets.some((x) => x.kind === 'share-to'));
        const share = r.store.ui.state.sheets.find((x) => x.kind === 'share-to')!;
        const files = share.props.files as File[];
        expect(files.map((f) => f.name)).toEqual([dailyLogName()]);
        expect(await files[0]!.text()).toBe('one\ntwo\n');
        // The report opens with the build's lines, which name no one.
        root.querySelector<HTMLButtonElement>('.log-report')!.click();
        const report = r.store.ui.state.sheets.find((x) => x.kind === 'log-report')!;
        expect(report.props.path).toBe(`/mock/cache/libtacky/${dailyLogName()}`);
        expect((report.props.build as string[])[0]).toMatch(/^anotherim-js \d\S* \(\w+\), commit /);
        expect((report.props.build as string[])[1]).toMatch(/^libtacky .+, commit /);
        await r.stop();
    });
});
