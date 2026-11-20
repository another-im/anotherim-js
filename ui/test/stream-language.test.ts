// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '../src/i18n/index.js';
import { STREAM_LANGUAGE, Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The stream's xml:lang (RFC 6120 §4.7.4): libtacky 1.2.26 takes it from the
 * installation setting `language`, a BCP 47 tag, at every connect; the page
 * writes the language it speaks there when the store opens, so a server's
 * error texts and a gateway's words come in the reader's language.
 */

async function opened(stored: string) {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    void store.begin();
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    transport.answerSettings((key) => (key === STREAM_LANGUAGE ? stored : ''));
    await flush();
    const writes = transport.calls('setting', 'set').filter(([a]) => a.key === STREAM_LANGUAGE);
    return { writes: writes.map(([a]) => a.value) };
}

afterEach(async () => {
    await setLanguage('en');
});

describe('the installation setting `language`', () => {
    it('is written with the language the page speaks when the store opens', async () => {
        expect((await opened('')).writes).toEqual(['en']);
        await setLanguage('et');
        expect((await opened('en')).writes).toEqual(['et']);
    });

    it('is left alone when it says that already', async () => {
        expect((await opened('en')).writes).toEqual([]);
    });
});
