// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import { AimCertificatePrompt } from '../src/views/certificate-prompt.js';
import { expireLayerGuards } from '../src/views/modal-layer.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The untrusted-certificate question (`certificate-prompt.ts`) for each way
 * a certificate is refused, for a file transfer's connection, and its
 * Ignore answer, which a second press cannot send twice.
 */

const ACC = 'me@example.org';
const SHA = Array(32).fill('AB').join(':');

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
        detail: '',
        changed: false,
        previous_sha256: '',
        exception_ended: false,
        ...extra,
    };
}

async function prompt() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const el = new AimCertificatePrompt();
    el.store = store;
    document.body.appendChild(el);
    await el.updateComplete;
    const lead = async () => {
        await el.updateComplete;
        return el.shadowRoot!.querySelector('.lead')!.textContent!.replace(/\s+/g, ' ').trim();
    };
    return { transport, el, lead };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('the reason, in words', () => {
    const cases: Array<[string, string]> = [
        ['unknown_issuer', 'The certificate was issued by an authority your system does not trust.'],
        ['expired', 'The certificate has expired.'],
        ['not_yet_valid', 'The certificate is not valid yet.'],
        ['hostname_mismatch', 'The certificate is for a different server name.'],
        ['revoked', 'The certificate has been revoked.'],
        ['bad_signature', 'The certificate could not be verified.'],
    ];
    for (const [reason, words] of cases) {
        it(`says why for ${reason}`, async () => {
            const { transport, lead } = await prompt();
            transport.event('account', 'CertificateUntrusted', report({ reason, host: `${reason}.example.org` }));
            expect(await lead()).toContain(words);
        });
    }
});

describe('a file transfer’s connection', () => {
    it('names the transfer of the account as what was refused', async () => {
        const { transport, lead } = await prompt();
        transport.event('account', 'CertificateUntrusted', report({ source: 'https', host: 'upload.example.org' }));
        expect(await lead()).toContain(`A file transfer of ${ACC} could not verify the certificate of upload.example.org.`);
    });
});

describe('Ignore for 7 days', () => {
    it('asks the backend once however often it is pressed while the answer is out', async () => {
        const { transport, el } = await prompt();
        transport.event('account', 'CertificateUntrusted', report());
        await el.updateComplete;
        const ignore = el.shadowRoot!.querySelector<HTMLButtonElement>('.ignore')!;
        expireLayerGuards();
        ignore.click();
        ignore.click();
        expect(transport.calls('account', 'ignore_certificate_errors').map(([a]) => a)).toEqual([{ acc: ACC, host: 'example.org', sha256: SHA }]);
        transport.answer('account', 'ignore_certificate_errors', 1_900_000_000);
        await flush();
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('aim-sheet')).toBeNull();
    });
});
