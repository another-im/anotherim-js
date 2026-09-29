// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { certificates, certificatesByBrowser } from '../src/state/certificates.js';
import { AimCertificatePrompt, reasonText } from '../src/views/certificate-prompt.js';
import { certificateSummary } from '../src/views/account-settings.js';
import { fakeBackend, flush } from './fake-transport.js';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';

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

    it('ignores the host for seven days, and a refusal keeps the question with the backend’s words', async () => {
        const { transport, certs } = await setup();
        transport.event('account', 'CertificateUntrusted', report());
        let done = certs.ignore();
        expect(transport.calls('account', 'ignore_certificate_errors').at(-1)![0]).toEqual({ acc: ACC, host: 'example.org' });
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
        transport.answer('account', 'certificates', [{ host: 'example.org', sha256: SHA, trusted_at: 1, ignore_until: 0, ignored_at: 0, expired: false }]);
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

    it('says so when a week of ignored errors is over, and Cancel stores nothing', async () => {
        const { transport, store, certs } = await setup();
        const el = await mount(store);
        transport.event('account', 'CertificateUntrusted', report({ exception_ended: true }));
        await sheetOf(el);
        expect(el.shadowRoot!.querySelector('.ended')).not.toBeNull();
        el.shadowRoot!.querySelector<HTMLButtonElement>('.cancel')!.click();
        await flush();
        expect(certs.pending).toBeNull();
        expect(transport.calls('account', 'trust_certificate')).toHaveLength(0);
        expect(transport.calls('account', 'ignore_certificate_errors')).toHaveLength(0);
    });
});

describe('the certificates card', () => {
    it('sums a pin and an exception up in one line', () => {
        const pinned = certificateSummary({ host: 'h', sha256: SHA, trusted_at: 1, ignore_until: 0, ignored_at: 0, expired: false });
        expect(pinned).toBe(`Trusted certificate ${SHA}`);
        const both = certificateSummary({ host: 'h', sha256: SHA, trusted_at: 1, ignore_until: 1_900_000_000, ignored_at: 1, expired: false });
        expect(both).toMatch(/^Trusted certificate .* · Errors ignored until /);
        const ended = certificateSummary({ host: 'h', sha256: '', trusted_at: 0, ignore_until: 1_700_000_000, ignored_at: 1, expired: true });
        expect(ended).toMatch(/^Ignoring errors ended /);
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
        store.ui.open('account-settings', { acc: ACCOUNT });
        await wait(50);
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-account-settings') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        return { backend, root: el.shadowRoot! };
    }

    it('says in a browser tab that the browser decides, and offers nothing to trust', async () => {
        const { backend, root } = await card(false);
        expect(root.querySelector('.certificates .certs-browser')?.textContent).toContain('the browser checks the server’s certificate');
        expect(root.querySelector('.certificates .cert')).toBeNull();
        await backend.stop();
    });

    it('in a Tauri shell lists what the account holds, none at first', async () => {
        const { backend, root } = await card(true);
        expect(root.querySelector('.certificates .certs-browser')).toBeNull();
        expect(root.querySelector('.certificates .certs-none')).not.toBeNull();
        await backend.stop();
    });
});
