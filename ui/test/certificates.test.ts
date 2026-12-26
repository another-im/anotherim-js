// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { certificates, certificatesByBrowser } from '../src/state/certificates.js';
import { AimCertificatePrompt, leadText, reasonText } from '../src/views/certificate-prompt.js';
import { certificateSummary } from '../src/views/account-fields.js';
import { Registration } from '../src/state/registration.js';
import { fakeBackend, flush } from './fake-transport.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { expireLayerGuards, holdLayer, topLayerElement } from '../src/views/modal-layer.js';

const ACC = 'me@example.org';
const SHA = Array(32).fill('AB').join(':');
const OLD = Array(32).fill('CD').join(':');

function report(extra: Record<string, string | number | boolean> = {}) {
    return {
        acc: ACC,
        source: 'xmpp',
        host: 'example.org',
        reason: 'self_signed',
        sha256: SHA,
        subject: 'CN=example.org',
        issuer: 'CN=example.org',
        not_before: 1_700_000_000,
        not_after: 1_800_000_000,
        detail: 'invalid peer certificate: UnknownIssuer',
        changed: false,
        previous_sha256: '',
        exception_ended: false,
        ...extra,
    };
}

async function setup() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const certs = certificates(store);
    return { transport, store, certs };
}

async function mount(store: Store): Promise<AimCertificatePrompt> {
    const el = new AimCertificatePrompt();
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    return el;
}

/** The prompt's sheet, rendered, and the text in it. */
async function sheetOf(el: AimCertificatePrompt) {
    await el.updateComplete;
    const sheet = el.shadowRoot!.querySelector('aim-sheet') as (HTMLElement & { updateComplete: Promise<unknown> }) | null;
    if (sheet) await sheet.updateComplete;
    return sheet;
}

afterEach(() => {
    document.body.replaceChildren();
    delete (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('Certificates', () => {
    it('queues a refused certificate with its facts, one question per host', async () => {
        const { transport, certs } = await setup();
        expect(certs.pending).toBeNull();
        transport.event('account', 'CertificateUntrusted', report());
        expect(certs.pending).toMatchObject({ acc: ACC, host: 'example.org', reason: 'self_signed', sha256: SHA, notAfter: 1_800_000_000, changed: false });
        // A transfer asking about the same server replaces the question, not adds one.
        transport.event('account', 'CertificateUntrusted', report({ source: 'https', reason: 'expired' }));
        expect(certs.pending).toMatchObject({ source: 'https', reason: 'expired' });
        certs.dismiss();
        expect(certs.pending).toBeNull();
    });

    it('trusts the exact certificate for its host and lets the question go when the backend agrees', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report());
        const done = certs.trust();
        expect(transport.calls('account', 'trust_certificate').at(-1)![0]).toEqual({ acc: ACC, host: 'example.org', sha256: SHA });
        transport.answer('account', 'trust_certificate', { host: 'example.org', sha256: SHA });
        await done;
        expect(certs.pending).toBeNull();
    });

    it('lets only the answered question go: a report that came while the answer was in flight stays', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report());
        const done = certs.trust();
        // The reconnect the answer causes finds another certificate on the same host.
        transport.event('account', 'CertificateUntrusted', report({ sha256: OLD, changed: true, previous_sha256: SHA }));
        transport.answer('account', 'trust_certificate', { host: 'example.org', sha256: SHA });
        await done;
        expect(certs.pending).toMatchObject({ host: 'example.org', sha256: OLD, changed: true });
        // And one for another host, asked while the first was being answered, is not dropped for it.
        // (Trusted, as a changed pin has no week's exception: UI3-5.)
        const again = certs.trust();
        transport.event('account', 'CertificateUntrusted', report({ host: 'upload.example.org', source: 'https' }));
        transport.answer('account', 'trust_certificate', { host: 'example.org', sha256: OLD });
        await again;
        expect(certs.pending).toMatchObject({ host: 'upload.example.org' });
    });

    it('ignores the certificate shown on the host for seven days (bound by its sha256), and a refusal keeps the question with the backend’s words', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report());
        let done = certs.ignore();
        expect(transport.calls('account', 'ignore_certificate_errors').at(-1)![0]).toEqual({ acc: ACC, host: 'example.org', sha256: SHA });
        transport.fail('account', 'ignore_certificate_errors', "Account doesn't exist: me@example.org");
        await done;
        expect(certs.pending?.host).toBe('example.org');
        expect(certs.error).toContain("Account doesn't exist");
        done = certs.ignore();
        transport.answer('account', 'ignore_certificate_errors', 1_900_000_000);
        await done;
        expect(certs.pending).toBeNull();
        expect(certs.error).toBe('');
    });

    it('forgets the questions of a removed account', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report());
        transport.event('account', 'Removed', { acc: ACC });
        expect(certs.pending).toBeNull();
    });

    it('lists and removes what the account holds', async () => {
        const { transport, certs } = await setup();
        const listed = certs.list(ACC);
        expect(transport.calls('account', 'certificates').at(-1)![0]).toEqual({ acc: ACC });
        transport.answer('account', 'certificates', [{ host: 'example.org', sha256: SHA, trusted_at: 1, ignore_until: 0, ignored_at: 0, ignore_sha256: '', expired: false }]);
        expect((await listed)[0]!.host).toBe('example.org');
        const removed = certs.remove(ACC, 'example.org');
        expect(transport.calls('account', 'untrust_certificate').at(-1)![0]).toEqual({ acc: ACC, host: 'example.org' });
        transport.answer('account', 'untrust_certificate', '');
        await removed;
    });

    it('knows the browser tab decides for itself and a Tauri shell does not', () => {
        expect(certificatesByBrowser({})).toBe(true);
        expect(certificatesByBrowser({ __TAURI_INTERNALS__: {} })).toBe(false);
    });
});

describe('the certificate prompt', () => {
    it('shows the server, the reason, the names, the validity and the fingerprint, with three answers', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        expect(await sheetOf(el)).toBeNull();
        transport.event('account', 'CertificateUntrusted', report());
        const sheet = (await sheetOf(el))!;
        expect(sheet.getAttribute('heading')).toBe('Untrusted certificate');
        const root = el.shadowRoot!;
        expect(root.querySelector('.host')?.textContent).toBe('example.org');
        expect(root.querySelector('.sha256')?.textContent).toBe(SHA);
        expect(root.querySelector('.subject')?.textContent).toBe('CN=example.org');
        expect(root.querySelector('.lead')?.textContent).toContain(reasonText('self_signed'));
        expect(root.querySelector('.validity')?.textContent).toMatch(/2023.*2027/);
        expect(root.querySelector('.alarm')).toBeNull();
        expect([...root.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual([
            'Cancel',
            'Ignore for 7 days',
            'Trust this certificate',
        ]);
        expireLayerGuards(); // past the moment the question's buttons wait (modal-layer.ts GUARD_MS)
        root.querySelector<HTMLButtonElement>('.trust')!.click();
        expect(transport.calls('account', 'trust_certificate')).toHaveLength(1);
    });

    it('warns loudly when the certificate changed under a pin, and trusting is the dangerous button', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        transport.event('account', 'CertificateUntrusted', report({ changed: true, previous_sha256: OLD }));
        const sheet = (await sheetOf(el))!;
        expect(sheet.getAttribute('heading')).toBe('The certificate of example.org has changed');
        const root = el.shadowRoot!;
        expect(root.querySelector('.alarm')?.getAttribute('role')).toBe('alert');
        expect(root.querySelector('.previous')?.textContent).toBe(OLD);
        expect(root.querySelector('.trust')?.classList.contains('btn--danger')).toBe(true);
    });

    it('offers no "Ignore for 7 days" when a pinned certificate changed, only Cancel and the red Trust (audit 2026-11-02 UI3-5)', async () => {
        const { transport, store, certs } = await setup();
        const el = await mount(store);
        transport.event('account', 'CertificateUntrusted', report({ changed: true, previous_sha256: OLD }));
        await sheetOf(el);
        const root = el.shadowRoot!;
        expect([...root.querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Cancel', 'Trust this certificate']);
        expect(root.querySelector('.ignore')).toBeNull();
        // Nor does the store take a week's exception for it by another way.
        await certs.ignore();
        expect(transport.calls('account', 'ignore_certificate_errors')).toHaveLength(0);
        expect(certs.pending).toMatchObject({ changed: true });
    });

    it('says so when a week of ignored errors is over, and Cancel stores nothing', async () => {
        const { transport, store, certs } = await setup();
        const el = await mount(store);
        transport.event('account', 'CertificateUntrusted', report({ exception_ended: true }));
        await sheetOf(el);
        expect(el.shadowRoot!.querySelector('.ended')).not.toBeNull();
        expireLayerGuards(); // past the moment the question's buttons wait (modal-layer.ts GUARD_MS)
        el.shadowRoot!.querySelector<HTMLButtonElement>('.cancel')!.click();
        await flush();
        expect(certs.pending).toBeNull();
        expect(transport.calls('account', 'trust_certificate')).toHaveLength(0);
        expect(transport.calls('account', 'ignore_certificate_errors')).toHaveLength(0);
    });
});

describe('the certificate question of the window the person has open', () => {
    const front = () => topLayerElement() as (HTMLElement & { heading?: string }) | null;
    const settle = async (el: AimCertificatePrompt) => {
        await sheetOf(el);
        await flush();
    };
    /** The window the form is in: a layer of its own, as `<aim-add-account>` is. */
    function form() {
        const win = document.body.appendChild(document.createElement('div'));
        const field = win.appendChild(document.createElement('input'));
        const release = holdLayer(win);
        field.focus();
        return { win, release };
    }

    it('a sign-up’s stands in front of it, says server and reason, and takes no key or click meant for the form', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        const { release } = form();
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: true, token: 't1' }));
        await settle(el);
        const root = el.shadowRoot!;
        const sheet = root.querySelector('aim-sheet')!;
        expect(front()).toBe(sheet);
        expect(root.querySelector('.lead')!.textContent).toContain('Signing up at example.org');
        expect(root.querySelector('.lead')!.textContent).toContain(reasonText('self_signed'));
        expect(root.activeElement).toBe(root.querySelector('.cancel'));
        // What was aimed at the form a moment ago.
        root.querySelector<HTMLButtonElement>('.trust')!.click();
        root.querySelector<HTMLButtonElement>('.cancel')!.click();
        expect(transport.calls('account', 'trust_certificate')).toHaveLength(0);
        expect(certificates(store).pending).not.toBeNull();
        expireLayerGuards();
        root.querySelector<HTMLButtonElement>('.trust')!.click();
        expect(transport.calls('account', 'trust_certificate')).toHaveLength(1);
        release();
    });

    it('its Cancel is on screen when it is given the focus, which nothing hidden can take', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        const { release } = form();
        const shown: boolean[] = [];
        el.shadowRoot!.addEventListener('focusin', () => shown.push(!!el.shadowRoot!.querySelector('aim-sheet')!.shadowRoot!.querySelector('.actions.has')));
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: true, token: 't1' }));
        await settle(el);
        expect(shown[0]).toBe(true);
        release();
    });

    it('one that comes under a dialog takes the focus on Cancel once that is answered', async () => {
        const { transport, store } = await setup();
        const el = await mount(store);
        const { release } = form();
        const dialog = document.body.appendChild(document.createElement('div'));
        dialog.style.zIndex = '40';
        dialog.style.position = 'fixed';
        const ok = dialog.appendChild(document.createElement('button'));
        const answered = holdLayer(dialog);
        ok.focus();
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: true, token: 't1' }));
        await settle(el);
        expect(front()).toBe(dialog);
        dialog.remove();
        answered();
        await settle(el);
        const root = el.shadowRoot!;
        expect(front()).toBe(root.querySelector('aim-sheet'));
        expect(root.activeElement).toBe(root.querySelector('.cancel'));
        root.querySelector<HTMLButtonElement>('.trust')!.click();
        expect(transport.calls('account', 'trust_certificate')).toHaveLength(0);
        release();
    });

    it('a sign-in’s stands in front, before another account’s that came first; that one waits under the window as ever', async () => {
        const { transport, store, certs } = await setup();
        const el = await mount(store);
        const { win, release } = form();
        transport.event('account', 'CertificateUntrusted', report({ acc: 'other@example.com', host: 'example.com' }));
        await settle(el);
        expect(front()).toBe(win);
        const off = certs.attend(() => ACC);
        transport.event('account', 'CertificateUntrusted', report());
        await settle(el);
        expect(certs.pending?.acc).toBe(ACC);
        expect(front()).toBe(el.shadowRoot!.querySelector('aim-sheet'));
        // Its Cancel puts away that question alone, and the other is under the window again.
        certs.dismiss();
        await settle(el);
        expect(certs.pending?.acc).toBe('other@example.com');
        expect(front()).toBe(win);
        off();
        release();
    });
});

describe('the certificates card', () => {
    it('sums a pin and an exception up in one line', () => {
        const pinned = certificateSummary({ host: 'h', sha256: SHA, trusted_at: 1, ignore_until: 0, ignored_at: 0, pin_use: '', ignore_sha256: '', expired: false });
        expect(pinned).toBe(`Trusted certificate ${SHA}`);
        const both = certificateSummary({ host: 'h', sha256: SHA, trusted_at: 1, ignore_until: 1_900_000_000, ignored_at: 1, pin_use: '', ignore_sha256: SHA, expired: false });
        expect(both).toMatch(/^Trusted certificate .* · Errors ignored until /);
        const ended = certificateSummary({ host: 'h', sha256: '', trusted_at: 0, ignore_until: 1_700_000_000, ignored_at: 1, pin_use: '', ignore_sha256: '', expired: true });
        expect(ended).toMatch(/^Ignoring errors ended /);
    });
});

describe('a sign-up’s and the app’s certificates', () => {
    it('asks about a sign-up’s certificate as the domain’s, and answers with the account methods for it', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: true, token: 'another-im-js-x-1' }));
        expect(certs.pending).toMatchObject({ scope: 'registration', acc: 'example.org', token: 'another-im-js-x-1', host: 'example.org' });
        expect(leadText(certs.pending!)).toBe('Signing up at example.org could not connect securely to example.org.');
        const done = certs.trust();
        expect(transport.calls('account', 'trust_certificate').at(-1)![0]).toEqual({ acc: 'example.org', host: 'example.org', sha256: SHA });
        transport.answer('account', 'trust_certificate', { host: 'example.org', sha256: SHA });
        await done;
        expect(certs.pending).toBeNull();
    });

    it('a sign-up’s question outlives an account removed with the same name, an account’s does not', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: 1, token: 't' }));
        transport.event('account', 'Removed', { acc: 'example.org' });
        expect(certs.pending?.scope).toBe('registration');
    });

    it('drops a sign-up’s question when the sign-up is cancelled, and no other', async () => {
        const { transport, store, certs } = await setup();
        const reg = new Registration(store);
        reg.start('example.org');
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: true, token: reg.token }));
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: true, token: 'another' }));
        transport.event('account', 'CertificateUntrusted', report());
        reg.cancel();
        const left: string[] = [];
        while (certs.pending) {
            left.push(`${certs.pending.scope}:${certs.pending.token}`);
            certs.dismiss();
        }
        expect(left).toEqual(['registration:another', 'account:']);
        reg.dispose();
    });

    it('asks about the app’s own request with no account, and answers with the setting methods', async () => {
        const { transport, certs } = await setup();
        const { acc: _acc, ...noAcc } = report({ source: 'https', host: 'sso.example.org' });
        transport.event('setting', 'CertificateUntrusted', noAcc);
        expect(certs.pending).toMatchObject({ scope: 'app', acc: '', host: 'sso.example.org', source: 'https' });
        expect(leadText(certs.pending!)).toBe('another.im could not verify the certificate of sso.example.org.');
        let done = certs.ignore();
        expect(transport.calls('setting', 'ignore_certificate_errors').at(-1)![0]).toEqual({ host: 'sso.example.org', sha256: SHA });
        transport.answer('setting', 'ignore_certificate_errors', 1_900_000_000);
        await done;
        expect(certs.pending).toBeNull();
        transport.event('setting', 'CertificateUntrusted', noAcc);
        done = certs.trust();
        expect(transport.calls('setting', 'trust_certificate').at(-1)![0]).toEqual({ host: 'sso.example.org', sha256: SHA });
        transport.answer('setting', 'trust_certificate', { host: 'sso.example.org', sha256: SHA });
        await done;
        expect(transport.calls('account', 'trust_certificate')).toEqual([]);
    });

    it('lists and removes what the app holds', async () => {
        const { transport, certs } = await setup();
        const listed = certs.listApp();
        expect(transport.calls('setting', 'certificates').at(-1)![0]).toEqual({});
        transport.answer('setting', 'certificates', [{ host: 'sso.example.org', sha256: SHA, trusted_at: 1, ignore_until: 0, ignored_at: 0, ignore_sha256: '', expired: false }]);
        expect((await listed)[0]!.host).toBe('sso.example.org');
        const removed = certs.removeApp('sso.example.org');
        expect(transport.calls('setting', 'untrust_certificate').at(-1)![0]).toEqual({ host: 'sso.example.org' });
        transport.answer('setting', 'untrust_certificate', '');
        await removed;
    });

    it('keeps an account’s, a sign-up’s and the app’s questions about one host apart', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report());
        transport.event('account', 'CertificateUntrusted', report({ acc: 'example.org', registration: true, token: 't' }));
        const { acc: _acc, ...noAcc } = report();
        transport.event('setting', 'CertificateUntrusted', noAcc);
        const seen: string[] = [];
        while (certs.pending) {
            seen.push(certs.pending.scope);
            certs.dismiss();
        }
        // The sign-up's first: it is of the window that is open.
        expect(seen).toEqual(['registration', 'account', 'app']);
    });
});

describe('the app-wide certificates card in preferences, Advanced settings', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    async function prefs(tauri: boolean, held: Array<{ host: string; sha256: string }> = []) {
        if (tauri) (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        if (held.length) vi.spyOn(certificates(store), 'listApp').mockResolvedValue(held as never);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        // One page per category since 2026-10-05: straight to the one this
        // looks at, Advanced settings since 2026-11-29 (Accounts before,
        // Advanced before that, Security first).
        store.ui.open('preferences', { section: 'privacy' });
        await wait(50);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown>; section: string };
        await el.updateComplete;
        return { backend, el, root: el.shadowRoot! };
    }

    // Only while there are any (the review of 2026-10-27): the certificate
    // prompt explains acceptance when it happens.
    it('has no card in a browser tab, where the browser decides', async () => {
        const { backend, root } = await prefs(false);
        expect(root.querySelector('.app-certificates')).toBeNull();
        await backend.stop();
    });

    it('in a Tauri shell has no card while the app holds none, and lists what it holds', async () => {
        const none = await prefs(true);
        expect(none.root.querySelector('.app-certificates')).toBeNull();
        await none.backend.stop();
        const { backend, el, root } = await prefs(true, [{ host: 'sso.example.org', sha256: SHA }]);
        // Privacy and security's card since 2026-12-14 (the owner: Advanced has three sections), its grey heading, after the database.
        const card = root.querySelector('.card.app-certificates')!;
        expect(card.querySelector('header h3')!.textContent!.trim()).toMatch(/^Certificates/);
        expect([...root.querySelectorAll('.app-certificates .cert')].map((r) => r.querySelector('.title')?.textContent)).toEqual(['sso.example.org']);
        const cards = [...root.querySelectorAll('.settings > .card')];
        expect(cards.indexOf(card)).toBeGreaterThan(cards.findIndex((c) => c.classList.contains('database')));
        // And no longer on the Accounts page.
        el.section = 'accounts';
        await el.updateComplete;
        expect(root.querySelector('.card.accounts')).toBeTruthy();
        expect(root.querySelector('.app-certificates')).toBeNull();
        await backend.stop();
    });
});

describe('the certificates card in account settings', () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

    async function card(tauri: boolean) {
        if (tauri) (globalThis as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
        const backend = new Backend(new MockTransport({ autoScript: false }), { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        // The account's page, asked for as the `account` sheet: Settings opened at the account, under Accounts.
        store.ui.open('account', { acc: ACCOUNT });
        await wait(50);
        await overlays.updateComplete;
        expect(store.ui.state.sheets.map((s) => s.kind)).toEqual(['preferences']);
        const prefs = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await prefs.updateComplete;
        const el = prefs.shadowRoot!.querySelector('aim-account-fields') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        // The other cards are drawn: the one looked for is not missing with the whole page.
        expect(el.shadowRoot!.querySelector('.card.account')).toBeTruthy();
        return { backend, root: el.shadowRoot! };
    }

    it('has no card in a browser tab, where the browser decides', async () => {
        const { backend, root } = await card(false);
        expect(root.querySelector('.certificates')).toBeNull();
        await backend.stop();
    });

    it('in a Tauri shell has no card while the account holds none', async () => {
        const { backend, root } = await card(true);
        expect(root.querySelector('.certificates')).toBeNull();
        await backend.stop();
    });
});
