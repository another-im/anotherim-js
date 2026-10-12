// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../src/views/welcome.js';
import type { AimWelcome } from '../src/views/welcome.js';
import type { AimSignInCard } from '../src/views/signin-card.js';
import type { AimSignInQr } from '../src/views/signin-qr.js';
import type { AimSignInRestore } from '../src/views/signin-restore.js';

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

/** The welcome screen's sign-in card, rendered. */
async function cardOf(el: AimWelcome): Promise<AimSignInCard> {
    const card = root(el).querySelector('aim-signin-card')!;
    await card.updateComplete;
    return card;
}

/** Open one of the card's ways in by its button, and answer the screen's own element. */
async function openWay<T extends HTMLElement>(el: AimWelcome, button: string, tag: string): Promise<T & { updateComplete: Promise<boolean> }> {
    const card = await cardOf(el);
    card.shadowRoot!.querySelector<HTMLButtonElement>(button)!.click();
    await card.updateComplete;
    const screen = card.shadowRoot!.querySelector(tag) as T & { updateComplete: Promise<boolean> };
    await screen.updateComplete;
    return screen;
}

const openScan = (el: AimWelcome) => openWay<AimSignInQr>(el, 'button.qr', 'aim-signin-qr');
const openRestore = (el: AimWelcome) => openWay<AimSignInRestore>(el, 'button.restore', 'aim-signin-restore');

/** Open the QR screen and paste `value`, submitting the form. */
async function paste(el: AimWelcome, value: string): Promise<AimSignInQr> {
    const card = await cardOf(el);
    const qr = card.stage === 'qr' ? card.shadowRoot!.querySelector('aim-signin-qr')! : await openScan(el);
    const input = qr.shadowRoot!.querySelector<HTMLInputElement>('#scan-paste')!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
    await qr.updateComplete;
    qr.shadowRoot!.querySelector<HTMLFormElement>('form.paste')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await qr.updateComplete;
    return qr;
}

afterEach(() => {
    document.body.replaceChildren();
    delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
});

const words = (n: Element) => n.textContent!.replace(/\s+/g, ' ').trim();

describe('<aim-welcome>', () => {
    it('shows the brand, the tagline and the sign-in card: the address first, then the other ways', async () => {
        const el = await mount();
        expect(text(el)).toContain('another.im');
        expect(text(el)).toContain('Messaging with the people you know, on servers no one owns.');
        const card = await cardOf(el);
        const sr = card.shadowRoot!;
        expect(words(sr.querySelector('h2')!)).toBe('Sign in');
        expect(sr.querySelector('#address')).not.toBeNull();
        expect(words(sr.querySelector('.oauth-go')!)).toBe('Continue');
        expect(words(sr.querySelector('.provider-name')!)).toBe('another.im');
        const ways = [...sr.querySelectorAll<HTMLButtonElement>('button.way')].map(words);
        // The SSO broker is the dev server's in a test build (edition.brokerNamed); without one it is hidden.
        expect(ways.filter((w) => w !== 'Sign in through your organisation')).toEqual([
            'Sign in with a QR code',
            'Restore a backup',
            'Sign in with options',
        ]);
        expect(sr.querySelector('.register')!.textContent!.trim()).toBe('Create an account');
        // The footer's three pages, and the version line under them, as WelcomeScreen.qml has it.
        expect([...root(el).querySelectorAll('footer nav a')].map((a) => a.textContent!.trim())).toEqual(['About', 'Source code', 'Privacy policy']);
        expect(root(el).querySelector('footer .version')!.textContent!.replace(/\s+/g, ' ').trim()).toMatch(/^another\.im \S+ · another\.im$/);
    });

    it('draws in the theme in force: no colour of its own, the logo on an accent tile', async () => {
        const el = await mount();
        const css = (el.constructor as typeof AimWelcome).styles;
        const text = (Array.isArray(css) ? css : [css]).map((c) => String((c as { cssText?: string }).cssText ?? '')).join('\n');
        expect(text).not.toMatch(/#014c8a|#00294c|--welcome-ink/);
        expect(text).toContain('var(--background)');
        expect(text).toContain('var(--text-primary)');
        expect(root(el).querySelector('.tile img')).not.toBeNull();
    });

    it('opens a way in as a process screen inside the card, with Back to the menu', async () => {
        const el = await mount();
        const card = await cardOf(el);
        const stages = collect<{ stage: string }>(el, 'stage-change');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.jabber')!.click();
        await card.updateComplete;
        expect(card.shadowRoot!.querySelector('h2')!.textContent!.trim()).toBe('Sign in with options');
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
        const card = await cardOf(el);
        const seen = collect<{ stage: string }>(document.body, 'stage-change');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.jabber')!.click();
        expect(seen).toEqual([{ stage: 'jabber' }]);
    });

    describe('the QR code screen', () => {
        it('says the browser cannot scan where there is no BarcodeDetector, and still offers the paste field', async () => {
            const el = await mount();
            const qr = await openScan(el);
            expect(qr.canScan).toBe(false);
            expect(qr.shadowRoot!.querySelector('.no-scanner')?.textContent).toContain('This browser cannot scan codes');
            expect(qr.shadowRoot!.querySelector('.how')?.textContent).toContain('Link a device');
            expect(qr.shadowRoot!.querySelector('video')).toBeNull();
            expect(qr.shadowRoot!.querySelector('#scan-paste')).not.toBeNull();
        });

        it('turns a pasted device-link URI into qr-login, the text as it came', async () => {
            const el = await mount();
            const logins = collect<Record<string, string>>(el, 'qr-login');
            const uri = 'xmpp:ann@Another.im?login;token=T%2F1;ua=abc;mech=HT-SHA-256-NONE;ws=wss%3A%2F%2Fanother.im%2Fws';
            const qr = await paste(el, uri);
            // The text goes along as it came: that is what the backend parses,
            // with whatever else a newer link carries.
            expect(logins).toEqual([
                { jid: 'ann@another.im', token: 'T/1', ua: 'abc', mech: 'HT-SHA-256-NONE', ws: 'wss://another.im/ws', uri },
            ]);
            expect(qr.shadowRoot!.querySelector('.error')).toBeNull();
            expect(qr.shadowRoot!.querySelector<HTMLInputElement>('#scan-paste')!.value).toBe('');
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
            let qr = await paste(el, 'https://example.org/not-a-code');
            expect(qr.shadowRoot!.querySelector('.error')?.textContent).toContain('not a sign-in code or an invitation link');
            expect(logins).toEqual([]);
            expect(invites).toEqual([]);
            qr = await paste(el, 'xmpp:bob@example.org?roster');
            expect(invites).toEqual([]);
            expect(qr.shadowRoot!.querySelector('.error')).not.toBeNull();
        });

        function camera(getUserMedia: () => Promise<MediaStream>) {
            Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia }, configurable: true });
            (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = class {
                detect() {
                    return Promise.resolve([]);
                }
            };
        }

        it('opens the camera with the screen, and stops every track when Back leaves it', async () => {
            const stopped: string[] = [];
            const stream = { getTracks: () => [{ kind: 'video', stop: () => stopped.push('video') }] } as unknown as MediaStream;
            const getUserMedia = vi.fn(async () => stream);
            camera(getUserMedia);
            const el = await mount();
            const qr = await openScan(el);
            expect(qr.canScan).toBe(true);
            await Promise.resolve();
            await qr.updateComplete;
            expect(getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment' }, audio: false });
            expect(qr.shadowRoot!.querySelector('video')).not.toBeNull();
            expect(qr.shadowRoot!.querySelector('.no-scanner')).toBeNull();

            const card = await cardOf(el);
            card.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
            await card.updateComplete;
            expect(stopped).toEqual(['video']);
            expect(card.shadowRoot!.querySelector('aim-signin-qr')).toBeNull();
        });

        it('stops the camera when the welcome screen leaves the page', async () => {
            const stopped: string[] = [];
            const stream = { getTracks: () => [{ kind: 'video', stop: () => stopped.push('video') }] } as unknown as MediaStream;
            camera(async () => stream);
            const el = await mount();
            await openScan(el);
            await Promise.resolve();
            el.remove();
            expect(stopped).toEqual(['video']);
        });

        it('falls back to the paste field when the camera is refused', async () => {
            camera(async () => Promise.reject(new DOMException('denied', 'NotAllowedError')));
            const el = await mount();
            const qr = await openScan(el);
            await Promise.resolve();
            await Promise.resolve();
            await qr.updateComplete;
            expect(qr.shadowRoot!.querySelector('.error')?.textContent).toContain('camera could not be opened');
            expect(qr.shadowRoot!.querySelector('video')).toBeNull();
            expect(qr.shadowRoot!.querySelector('#scan-paste')).not.toBeNull();
        });
    });

    describe('the restore screen', () => {
        it('wants both a file and a passphrase before it fires restore-backup', async () => {
            const el = await mount();
            const restores = collect<{ file: File; passphrase: string }>(el, 'restore-backup');
            const r = await openRestore(el);
            const sr = r.shadowRoot!;
            const go = () => sr.querySelector<HTMLButtonElement>('.restore-go')!;
            const form = sr.querySelector<HTMLFormElement>('form')!;
            expect(go().disabled).toBe(true);

            const pw = sr.querySelector<HTMLInputElement>('#backup-passphrase')!;
            pw.value = 'correct horse';
            pw.dispatchEvent(new Event('input'));
            await r.updateComplete;
            expect(go().disabled).toBe(true);
            form.dispatchEvent(new Event('submit', { cancelable: true }));
            await r.updateComplete;
            expect(sr.querySelector('.error')?.textContent).toContain('Choose the backup file');
            expect(restores).toEqual([]);

            const file = new File(['sealed'], 'phone.aimbak');
            const picker = sr.querySelector<HTMLInputElement>('#backup-file')!;
            expect(picker.getAttribute('accept')).toBe('.aimbak,.xml');
            Object.defineProperty(picker, 'files', { value: [file], configurable: true });
            picker.dispatchEvent(new Event('change'));
            await r.updateComplete;
            expect(go().disabled).toBe(false);
            expect(sr.querySelector('.error')).toBeNull();

            form.dispatchEvent(new Event('submit', { cancelable: true }));
            expect(restores).toHaveLength(1);
            expect(restores[0]!.file).toBe(file);
            expect(restores[0]!.passphrase).toBe('correct horse');
        });

        it('shows the owner’s refusal and its busy state', async () => {
            const el = await mount();
            const r = await openRestore(el);
            el.restoreError = 'incorrect passphrase';
            el.busy = true;
            await el.updateComplete;
            const card = await cardOf(el);
            await card.updateComplete;
            await r.updateComplete;
            expect(r.shadowRoot!.querySelector('.error')?.textContent).toContain('incorrect passphrase');
            expect(words(r.shadowRoot!.querySelector('.restore-go')!)).toBe('Restoring…');
        });
    });
});
