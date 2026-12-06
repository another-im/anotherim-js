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

/** The welcome screen's sign-in card, rendered: through I have an account when the welcome is up. */
async function cardOf(el: AimWelcome, button = '.have'): Promise<AimSignInCard> {
    if (!root(el).querySelector('aim-signin-card')) {
        root(el).querySelector<HTMLButtonElement>(button)!.click();
        await el.updateComplete;
    }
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
/** Restore a backup is the welcome's own quiet button, opening the card on the restore. */
async function openRestore(el: AimWelcome): Promise<AimSignInRestore> {
    const card = await cardOf(el, '.restore');
    const screen = card.shadowRoot!.querySelector('aim-signin-restore')!;
    await screen.updateComplete;
    return screen;
}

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
    it('shows the logo, the name, the slogan and three ways in: I have an account, Create an account, Restore a backup', async () => {
        const el = await mount();
        expect(text(el)).toContain('another.im');
        expect(words(root(el).querySelector('.slogan')!)).toMatch(/^Nobody runs this network\.\s?Everybody does\.$/);
        expect(root(el).querySelector('aim-signin-card')).toBeNull();
        expect(words(root(el).querySelector('.have')!)).toBe('I have an account');
        expect(words(root(el).querySelector('.create')!)).toBe('Create an account');
        expect(words(root(el).querySelector('.restore')!)).toBe('Restore a backup');
        expect(words(root(el).querySelector('footer .source')!)).toBe('Don’t trust the words, read the code');
        expect(root(el).querySelector('footer .version')!.textContent!.replace(/\s+/g, ' ').trim()).toMatch(/^another\.im \S+$/);
    });

    it('I have an account opens Sign in: the provider, the address, Continue, the QR code, the import from Conversations', async () => {
        const el = await mount();
        const card = await cardOf(el);
        const sr = card.shadowRoot!;
        expect(words(sr.querySelector('h2')!)).toBe('Sign in');
        expect(words(sr.querySelector('.provider-name')!)).toBe('another.im');
        expect(sr.querySelector('#address')).not.toBeNull();
        const ways = [...sr.querySelectorAll<HTMLButtonElement>('button.way')].map(words);
        // The SSO broker is the dev server's in a test build (buildConfig.brokerNamed); without one it is hidden.
        expect(ways.filter((w) => w !== 'Sign in through your organisation')).toEqual(['Sign in with a QR code', 'Import from Conversations…']);
        // The restore and the sign-up are the welcome's buttons.
        expect(sr.querySelector('.register')).toBeNull();
    });

    it('Create an account opens the card on the sign-up', async () => {
        const el = await mount();
        const card = await cardOf(el, '.create');
        expect(card.stage).toBe('register');
        expect(words(card.shadowRoot!.querySelector('h2')!)).toBe('Create an account');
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

    it('opens a way in inside the card, Back to Sign in, and Back again to the welcome', async () => {
        const el = await mount();
        const card = await cardOf(el);
        const stages = collect<{ stage: string }>(el, 'stage-change');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await card.updateComplete;
        expect(card.shadowRoot!.querySelector('h2')!.textContent!.trim()).toBe('Provider');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
        await card.updateComplete;
        expect(stages).toEqual([{ stage: 'provider' }, { stage: 'menu' }]);
        card.shadowRoot!.querySelector<HTMLButtonElement>('.back')!.click();
        await el.updateComplete;
        expect(root(el).querySelector('aim-signin-card')).toBeNull();
        expect(root(el).querySelector('.have')).not.toBeNull();
    });

    it('the back gesture walks the same way: the card’s screen, then the welcome, then nothing', async () => {
        const el = await mount();
        const card = await cardOf(el);
        card.shadowRoot!.querySelector<HTMLButtonElement>('.change-provider')!.click();
        await card.updateComplete;
        expect(el.back()).toBe(true);
        await card.updateComplete;
        expect(card.stage).toBe('menu');
        expect(el.back()).toBe(true);
        await el.updateComplete;
        expect(root(el).querySelector('.have')).not.toBeNull();
        expect(el.back()).toBe(false);
    });

    it('shows the brand alone while booting', async () => {
        const el = document.createElement('aim-welcome');
        el.phase = 'boot';
        document.body.replaceChildren(el);
        await el.updateComplete;
        expect(root(el).querySelector('aim-signin-card')).toBeNull();
        expect(root(el).querySelector('.have')).toBeNull();
        expect(root(el).querySelector('.tile img')).not.toBeNull();
    });

    it('bubbles the card’s events out through both shadow roots', async () => {
        const el = await mount();
        const card = await cardOf(el);
        const seen = collect<{ stage: string }>(document.body, 'stage-change');
        card.shadowRoot!.querySelector<HTMLButtonElement>('.change-provider')!.click();
        expect(seen).toEqual([{ stage: 'provider' }]);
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
