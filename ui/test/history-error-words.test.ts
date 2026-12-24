// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';
import { Store } from '../src/state/store.js';
import { historyErrorText } from '../src/state/history.js';
import { setLanguage } from '../src/i18n/index.js';
import { AimAppShell } from '../src/views/app-shell.js';
import type { AimChatView } from '../src/views/chat-view.js';
import '../src/views/features.js';
import { WAIT } from './timing.js';

/*
 * #110: the history pill said libtacky's English ("Couldn't reach the
 * message archive") beside a translated Retry. Its archive texts go
 * through the catalogues; any other refusal keeps the backend's words.
 */

const PAVEL = 'pavel@another.im';
const ARCHIVE = [
    "Couldn't reach the message archive",
    'The message archive did not respond',
    'This server keeps no message archive',
    'You do not have access to that archive',
];

afterEach(async () => {
    await setLanguage('en');
    vi.restoreAllMocks();
    document.body.replaceChildren();
});

describe('the history pill’s words', () => {
    it('says each archive text of libtacky’s in every language, and leaves any other as it came', async () => {
        for (const lang of ['ru', 'uk', 'et', 'es'] as const) {
            await setLanguage(lang);
            for (const why of ARCHIVE) expect(historyErrorText(why), `${lang}: ${why}`).not.toBe(why);
        }
        await setLanguage('en');
        // In English too the app's own words, never the archive's.
        for (const why of ARCHIVE) expect(historyErrorText(why)).toMatch(/history/);
        expect(historyErrorText('item-not-found')).toBe('item-not-found');
        expect(historyErrorText('')).toBe('Could not load');
    });

    // The user, 2026-11-20: never the backend's word that its main tier is closed.
    it('never says the main tier is closed, libtacky’s words or the page’s', () => {
        expect(historyErrorText("message history: the main tier is closed (storage `call`): this account's client has no message module until it opens")).toBe('Could not load');
        expect(historyErrorText('message.history: the main tier is closed (storage `call`): this account has no such module until it opens')).toBe('Could not load');
    });

    it('draws the pill in the interface’s language, beside Retry', async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        const store = new Store(backend);
        const shell = new AimAppShell();
        shell.store = store;
        document.body.replaceChildren(shell);
        await backend.start();
        await store.begin();
        await store.openChat(PAVEL);
        await vi.waitFor(() => expect(store.history.state.messages.length).toBe(HISTORY[PAVEL]!.length), WAIT);
        await shell.updateComplete;
        await setLanguage('ru');
        const v = shell.shadowRoot!.querySelector<AimChatView>('aim-chat-view')!;
        const held = v as unknown as { hist: object };
        held.hist = { ...held.hist, loadError: "Couldn't reach the message archive", olderExhausted: false };
        v.requestUpdate();
        await v.updateComplete;
        const pill = v.shadowRoot!.querySelector('.older')!;
        expect(pill.querySelector('.why')!.textContent).toBe('Не удалось получить историю с сервера');
        expect(pill.querySelector('.retry')!.textContent).toBe('Повторить');
        await backend.stop();
    });
});
