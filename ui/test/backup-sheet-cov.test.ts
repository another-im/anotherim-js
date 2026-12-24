// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { Store } from '../src/state/store.js';
import { backupControl, defaultBackupName } from '../src/state/backup.js';
import '../src/views/backup-sheet.js';
import type { AimBackupSheet } from '../src/views/backup-sheet.js';
import { WAIT } from './timing.js';

/*
 * The "Create a backup…" sheet as the reader uses it: the passphrase twice, the plain
 * document with or without the passwords, the summary afterwards.
 */

async function opened(opts: { save?: string | null; files?: boolean } = {}) {
    const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    const files = backend.files as { save?: (name: string, bytes: Uint8Array) => Promise<string> } | undefined;
    if (files && opts.save !== null) files.save = async () => opts.save ?? '/home/ann/Backups/b.aimbak';
    if (opts.files === false) Object.defineProperty(backend, 'files', { value: undefined });
    const el = document.createElement('aim-backup-sheet') as AimBackupSheet;
    el.store = store;
    document.body.replaceChildren(el);
    await el.updateComplete;
    return { backend, store, el, root: el.shadowRoot! };
}

const q = <T extends Element = HTMLElement>(root: ShadowRoot, sel: string) => root.querySelector(sel) as T | null;

async function type(el: AimBackupSheet, input: HTMLInputElement, value: string) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await el.updateComplete;
}

async function submit(el: AimBackupSheet) {
    q<HTMLFormElement>(el.shadowRoot!, 'form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(backupControl(el.store).busy).toBe(false), WAIT);
    await el.updateComplete;
}

afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the Back up sheet', () => {
    it('wants the passphrase twice, says when they differ, and shows what went in afterwards', async () => {
        const { backend, el, root } = await opened();
        const exportBtn = () => q<HTMLButtonElement>(root, '.export')!;
        expect(exportBtn().disabled).toBe(true);
        await type(el, q<HTMLInputElement>(root, '#backup-passphrase')!, 'correct horse');
        await type(el, q<HTMLInputElement>(root, '#backup-confirm')!, 'correct hors');
        expect(q(root, '.mismatch')?.textContent).toContain('The two do not match yet.');
        expect(q(root, '#backup-confirm')!.getAttribute('aria-invalid')).toBe('true');
        expect(exportBtn().disabled).toBe(true);
        // A submit by Enter while they differ writes nothing.
        const exp = vi.spyOn(backupControl(el.store), 'exportBackup');
        await submit(el);
        expect(exp).not.toHaveBeenCalled();

        await type(el, q<HTMLInputElement>(root, '#backup-confirm')!, 'correct horse');
        expect(q(root, '.mismatch')).toBeNull();
        expect(exportBtn().disabled).toBe(false);
        await submit(el);
        expect(exp).toHaveBeenCalledWith('correct horse', { format: 'sealed', passwords: true });
        const result = q(root, '.result')!;
        expect(result.textContent).toContain(defaultBackupName(new Date(), 'sealed'));
        expect(result.textContent).toContain('Saved to /home/ann/Backups/b.aimbak.');
        expect([...root.querySelectorAll('.accounts li')].map((li) => li.textContent)).toEqual(['ann@another.im']);

        const closed = vi.fn();
        el.addEventListener('close', closed);
        q<HTMLButtonElement>(root, 'button.btn')!.click();
        expect(closed).toHaveBeenCalledTimes(1);
        await backend.stop();
    });

    it('writes the plain document without a passphrase, the passwords left out when unticked, to the downloads', async () => {
        const { backend, el, root } = await opened({ save: null });
        const savedCreate = URL.createObjectURL;
        URL.createObjectURL = () => 'blob:1';
        const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        try {
            const plain = q<HTMLInputElement>(root, '#backup-plain')!;
            plain.checked = true;
            plain.dispatchEvent(new Event('change'));
            await el.updateComplete;
            expect(q(root, '#backup-passphrase')).toBeNull();
            expect(q(root, '.caption')!.textContent).toContain('Not encrypted');
            const pw = q<HTMLInputElement>(root, '#backup-passwords')!;
            expect(pw.checked).toBe(true);
            pw.checked = false;
            pw.dispatchEvent(new Event('change'));
            await el.updateComplete;
            expect(q<HTMLButtonElement>(root, '.export')!.disabled).toBe(false);
            const exp = vi.spyOn(backupControl(el.store), 'exportBackup');
            await submit(el);
            expect(exp).toHaveBeenCalledWith('', { format: 'plain', passwords: false });
            expect(click).toHaveBeenCalled();
            expect(q(root, '.result')!.textContent).toContain('Saved to your downloads.');
            expect(q(root, '.result strong')!.textContent).toBe(defaultBackupName(new Date(), 'plain'));
        } finally {
            URL.createObjectURL = savedCreate;
        }
        await backend.stop();
    });

    it('keeps the format while a backup is being written, says what it writes, and names a backup with no account', async () => {
        const { backend, el, root, store } = await opened();
        const b = backupControl(store);
        let release!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const real = store.api.storageExport.bind(store.api);
        vi.spyOn(store.api, 'storageExport').mockImplementation(async (...args: Parameters<typeof real>) => {
            await gate;
            return { ...(await real(...args)), accounts: [] };
        });
        await type(el, q<HTMLInputElement>(root, '#backup-passphrase')!, 'pp');
        await type(el, q<HTMLInputElement>(root, '#backup-confirm')!, 'pp');
        q<HTMLFormElement>(root, 'form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(b.busy).toBe(true), WAIT);
        await el.updateComplete;
        expect(q(root, '.progress')!.textContent).toContain(`Writing ${defaultBackupName(new Date(), 'sealed')}`);
        expect(q<HTMLInputElement>(root, '#backup-plain')!.disabled).toBe(true);
        // A change event slipping through while busy does not switch the format.
        q<HTMLInputElement>(root, '#backup-plain')!.dispatchEvent(new Event('change'));
        await el.updateComplete;
        expect(q(root, '#backup-passphrase')).toBeTruthy();
        // A second submit while busy writes nothing more.
        q<HTMLFormElement>(root, 'form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        release();
        await vi.waitFor(() => expect(b.busy).toBe(false), WAIT);
        await el.updateComplete;
        expect(store.api.storageExport).toHaveBeenCalledTimes(1);
        expect(q(root, '.result')!.textContent).toContain('No account is in it.');
        await backend.stop();
    });

    it('says the backend refused, and stays on the form', async () => {
        const { backend, el, root, store } = await opened();
        vi.spyOn(store.api, 'storageExport').mockRejectedValue(new Error('disk full'));
        await type(el, q<HTMLInputElement>(root, '#backup-passphrase')!, 'pp');
        await type(el, q<HTMLInputElement>(root, '#backup-confirm')!, 'pp');
        await submit(el);
        expect(q(root, '.error[role=alert]')!.textContent).toContain('disk full');
        expect(q(root, '.result')).toBeNull();
        await backend.stop();
    });

    it('says backups are not in a build with no file bridge, and offers no way to start one', async () => {
        const { backend, root } = await opened({ files: false });
        expect(q(root, '.error')!.textContent).toContain('Backups are not available in this version.');
        expect(q<HTMLButtonElement>(root, '.export')!.disabled).toBe(true);
        await backend.stop();
    });

    it('is the sheet the Preferences open as "backup"', async () => {
        const { backend, store } = await opened();
        const { render } = await import('lit');
        const { sheetRenderer } = await import('../src/views/sheets/registry.js');
        const host = document.createElement('div');
        document.body.replaceChildren(host);
        render(sheetRenderer('backup')!({}, { store } as never), host);
        const el = host.querySelector('aim-backup-sheet')!;
        expect(el.store).toBe(store);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-sheet')!.getAttribute('heading')).toBe('Back up');
        await backend.stop();
    });
});
