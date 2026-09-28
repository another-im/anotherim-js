// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/views/welcome.js';
import type { AimWelcome } from '../src/views/welcome.js';

/** A fresh <aim-welcome>, rendered. */
async function mount(): Promise<AimWelcome> {
    const el = document.createElement('aim-welcome');
    document.body.replaceChildren(el);
    await el.updateComplete;
    return el;
}

const root = (el: AimWelcome) => el.shadowRoot!;
const text = (el: AimWelcome) => root(el).textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** Collect one event kind's details as they fire. */
function collect<T>(el: HTMLElement, name: string): T[] {
    const got: T[] = [];
    el.addEventListener(name, (e) => got.push((e as CustomEvent<T>).detail));
    return got;
}

/** Open the scan panel and paste `value`, submitting the form. */
async function paste(el: AimWelcome, value: string) {
    // The button toggles, so a panel already up is left alone.
    if (!root(el).querySelector('#scan-panel')) root(el).querySelector<HTMLButtonElement>('.scan')!.click();
    await el.updateComplete;
    const input = root(el).querySelector<HTMLInputElement>('#scan-paste')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await el.updateComplete;
    root(el).querySelector<HTMLFormElement>('form.paste')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await el.updateComplete;
}

afterEach(() => {
    document.body.replaceChildren();
    delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
});

describe('<aim-welcome>', () => {
    it('shows the brand, the tagline, the sign-in card and the two other ways', async () => {
        const el = await mount();
        expect(text(el)).toContain('another.im');
        expect(text(el)).toContain('Messaging with the people you know, on servers no one owns.');
        const card = root(el).querySelector('aim-signin-card')!;
        expect(card).not.toBeNull();
        await card.updateComplete;
        const ways = [...card.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.way')].map((b) =>
            b.textContent!.replace(/\s+/g, ' ').trim(),
        );
        expect(ways[0]).toBe('Log in with Jabber');
        expect(card.shadowRoot!.querySelector('.register')!.textContent!.trim()).toBe('Create an account');
        const others = [...root(el).querySelectorAll<HTMLButtonElement>('.others .way')].map((b) => b.textContent!.replace(/\s+/g, ' ').trim());
        expect(others).toEqual(['Scan a QR code', 'Restore from a backup']);
        // Panels are folded until asked for.
        expect(root(el).querySelector('.panel')).toBeNull();
        // The footer's three pages, and the version line under them, as WelcomeScreen.qml has it.
        expect([...root(el).querySelectorAll('footer nav a')].map((a) => a.textContent!.trim())).toEqual(['About', 'Source code', 'Privacy policy']);
        expect(root(el).querySelector('footer .version')!.textContent!.replace(/\s+/g, ' ').trim()).toMatch(/^another\.im \S+ · another\.im$/);
    });

    it('opens a way in as a process screen inside the card, with Back to the menu', async () => {
        const el = await mount();
        const card = root(el).querySelector('aim-signin-card')!;
        await card.updateComplete;
        const stages = collect<{ stage: string }>(el, 'stage-change');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.jabber')!.click();
        await card.updateComplete;
        expect(card.shadowRoot!.querySelector('h2')!.textContent!.trim()).toBe('Log in with Jabber');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
        await card.updateComplete;
        expect(stages).toEqual([{ stage: 'jabber' }, { stage: 'menu' }]);
    });

    it('shows the brand alone while booting', async () => {
        const el = document.createElement('aim-welcome');
        el.phase = 'boot';
        document.body.replaceChildren(el);
        await el.updateComplete;
        expect(root(el).querySelector('aim-signin-card')).toBeNull();
        expect(root(el).querySelector('.brand')).not.toBeNull();
    });

    it('bubbles the card’s events out through both shadow roots', async () => {
        const el = await mount();
        const card = root(el).querySelector('aim-signin-card')!;
        await card.updateComplete;
        const seen = collect<{ stage: string }>(document.body, 'stage-change');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.jabber')!.click();
        expect(seen).toEqual([{ stage: 'jabber' }]);
    });

    describe('the scan panel', () => {
        it('says the browser cannot scan where there is no BarcodeDetector, and still offers the paste field', async () => {
            const el = await mount();
            expect(el.canScan).toBe(false);
            root(el).querySelector<HTMLButtonElement>('.scan')!.click();
            await el.updateComplete;
            expect(root(el).querySelector('.no-scanner')?.textContent).toContain('This browser cannot scan codes');
            expect(root(el).querySelector('video')).toBeNull();
            expect(root(el).querySelector('#scan-paste')).not.toBeNull();
            expect(root(el).querySelector('.scan')?.getAttribute('aria-expanded')).toBe('true');
        });

        it('turns a pasted device-link URI into qr-login', async () => {
            const el = await mount();
            const logins = collect<Record<string, string>>(el, 'qr-login');
            const uri = 'xmpp:ann@Another.im?login;token=T%2F1;ua=abc;mech=HT-SHA-256-NONE;ws=wss%3A%2F%2Fanother.im%2Fws';
            await paste(el, uri);
            // The text goes along as it came: that is what the backend parses.
            expect(logins).toEqual([
                { jid: 'ann@another.im', token: 'T/1', ua: 'abc', mech: 'HT-SHA-256-NONE', ws: 'wss://another.im/ws', uri },
            ]);
            expect(root(el).querySelector('.error')).toBeNull();
            // The field is cleared once its contents went out.
            expect(root(el).querySelector<HTMLInputElement>('#scan-paste')!.value).toBe('');
        });

        it('turns a pasted invitation into invite, with the URI kept for later', async () => {
            const el = await mount();
            const invites = collect<Record<string, string>>(el, 'invite');
            await paste(el, 'xmpp:bob@example.org?roster;preauth=Q3k');
            expect(invites).toEqual([{ jid: 'bob@example.org', token: 'Q3k', uri: 'xmpp:bob@example.org?roster;preauth=Q3k' }]);
        });

        it('shows an inline error for anything else and fires nothing', async () => {
            const el = await mount();
            const logins = collect(el, 'qr-login');
            const invites = collect(el, 'invite');
            await paste(el, 'https://example.org/not-a-code');
            expect(root(el).querySelector('.error')?.textContent).toContain('not a sign-in code or an invitation link');
            expect(logins).toEqual([]);
            expect(invites).toEqual([]);
            // A roster URI without its token is not an invitation either.
            await paste(el, 'xmpp:bob@example.org?roster');
            expect(invites).toEqual([]);
            expect(root(el).querySelector('.error')).not.toBeNull();
        });

        it('opens the camera when it can, and stops every track when the panel folds', async () => {
            const stopped: string[] = [];
            const track = (kind: string) => ({ kind, stop: () => stopped.push(kind) });
            const stream = { getTracks: () => [track('video')] } as unknown as MediaStream;
            const getUserMedia = vi.fn(async () => stream);
            Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
            (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
                detect() {
                    return Promise.resolve([]);
                }
            };
            const el = await mount();
            expect(el.canScan).toBe(true);
            root(el).querySelector<HTMLButtonElement>('.scan')!.click();
            await el.updateComplete;
            await Promise.resolve();
            await el.updateComplete;
            expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment' }, audio: false });
            expect(root(el).querySelector('video')).not.toBeNull();
            expect(root(el).querySelector('.no-scanner')).toBeNull();

            root(el).querySelector<HTMLButtonElement>('.scan')!.click();
            await el.updateComplete;
            expect(stopped).toEqual(['video']);
            expect(root(el).querySelector('video')).toBeNull();
        });

        it('stops the camera when the element leaves the page', async () => {
            const stopped: string[] = [];
            const stream = { getTracks: () => [{ kind: 'video', stop: () => stopped.push('video') }] } as unknown as MediaStream;
            Object.defineProperty(navigator, 'mediaDevices', {
                value: { getUserMedia: async () => stream },
                configurable: true,
            });
            (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
                detect() {
                    return Promise.resolve([]);
                }
            };
            const el = await mount();
            root(el).querySelector<HTMLButtonElement>('.scan')!.click();
            await el.updateComplete;
            await Promise.resolve();
            el.remove();
            expect(stopped).toEqual(['video']);
        });

        it('falls back to the paste field when the camera is refused', async () => {
            Object.defineProperty(navigator, 'mediaDevices', {
                value: { getUserMedia: async () => Promise.reject(new DOMException('denied', 'NotAllowedError')) },
                configurable: true,
            });
            (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
                detect() {
                    return Promise.resolve([]);
                }
            };
            const el = await mount();
            root(el).querySelector<HTMLButtonElement>('.scan')!.click();
            await el.updateComplete;
            await Promise.resolve();
            await Promise.resolve();
            await el.updateComplete;
            expect(root(el).querySelector('.error')?.textContent).toContain('camera could not be opened');
            expect(root(el).querySelector('video')).toBeNull();
            expect(root(el).querySelector('#scan-paste')).not.toBeNull();
        });
    });

    describe('the restore panel', () => {
        it('wants both a file and a passphrase before it fires restore-backup', async () => {
            const el = await mount();
            const restores = collect<{ file: File; passphrase: string }>(el, 'restore-backup');
            root(el).querySelector<HTMLButtonElement>('.restore')!.click();
            await el.updateComplete;
            const go = () => root(el).querySelector<HTMLButtonElement>('.restore-go')!;
            const form = root(el).querySelector<HTMLFormElement>('#restore-panel form')!;
            expect(go().disabled).toBe(true);

            // Enter in the passphrase field with no file chosen: an error, no event.
            const pw = root(el).querySelector<HTMLInputElement>('#backup-passphrase')!;
            pw.value = 'correct horse';
            pw.dispatchEvent(new Event('input'));
            await el.updateComplete;
            expect(go().disabled).toBe(true);
            form.dispatchEvent(new Event('submit', { cancelable: true }));
            await el.updateComplete;
            expect(root(el).querySelector('.error')?.textContent).toContain('Choose the backup file');
            expect(restores).toEqual([]);

            const file = new File(['sealed'], 'phone.aimbak');
            const picker = root(el).querySelector<HTMLInputElement>('#backup-file')!;
            expect(picker.getAttribute('accept')).toBe('.aimbak,.xml');
            Object.defineProperty(picker, 'files', { value: [file], configurable: true });
            picker.dispatchEvent(new Event('change'));
            await el.updateComplete;
            expect(go().disabled).toBe(false);
            expect(root(el).querySelector('.error')).toBeNull();

            form.dispatchEvent(new Event('submit', { cancelable: true }));
            expect(restores).toHaveLength(1);
            expect(restores[0]!.file).toBe(file);
            expect(restores[0]!.passphrase).toBe('correct horse');
        });

        it('folds the scan panel when it opens, so only one is up at a time', async () => {
            const el = await mount();
            root(el).querySelector<HTMLButtonElement>('.scan')!.click();
            await el.updateComplete;
            expect(root(el).querySelector('#scan-panel')).not.toBeNull();
            root(el).querySelector<HTMLButtonElement>('.restore')!.click();
            await el.updateComplete;
            expect(root(el).querySelector('#scan-panel')).toBeNull();
            expect(root(el).querySelector('#restore-panel')).not.toBeNull();
        });
    });
});
