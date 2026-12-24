// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import '../src/views/overlays.js';
import '../src/views/e2e-key-sheet.js';
import type { AimE2eKeySheet } from '../src/views/e2e-key-sheet.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * The Telegram secret chat's key sheet opened as the app opens it (its
 * sheet kind, `mtproto-key`): named by the props, else by the chat's row,
 * else by the address; the backend's refusal said in its place; Close.
 */

const ACC = 'ann@another.im';
const CHAT = 'secret-77@telegram.example.org';

async function opened(props: Record<string, string>) {
    const seeded = await seededStore({ [ACC]: [chatRow({ jid: CHAT, name: 'Mari Kask' })] });
    const overlays = document.createElement('aim-overlays') as HTMLElement & { store: unknown; updateComplete: Promise<unknown> };
    overlays.store = seeded.store;
    document.body.appendChild(overlays);
    seeded.store.ui.open('mtproto-key', props);
    await overlays.updateComplete;
    const sheet = overlays.shadowRoot!.querySelector('aim-e2e-key-sheet') as AimE2eKeySheet;
    await sheet.updateComplete;
    return { ...seeded, sheet };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('the key sheet opened by its kind', () => {
    it('takes the name from the chat’s row when the props give none, and the account in front when they name none', async () => {
        const { sheet, transport } = await opened({ chat: CHAT });
        expect(sheet.acc).toBe(ACC);
        expect(sheet.name).toBe('Mari Kask');
        expect(transport.calls('mtproto', 'fingerprint').map(([a]) => a)).toEqual([{ acc: ACC, chat: CHAT }]);
        expect(sheet.shadowRoot!.querySelector('.words')!.textContent).toBe('Working…');
    });

    it('takes the name the props give, and the address’s user part for a chat it has no row for', async () => {
        expect((await opened({ acc: ACC, chat: CHAT, name: 'Mari' })).sheet.name).toBe('Mari');
        document.body.replaceChildren();
        expect((await opened({ acc: ACC, chat: 'other-1@telegram.example.org' })).sheet.name).toBe('other-1');
    });

    it('says why the key could not be read, and closes on Close', async () => {
        const { sheet, store, transport } = await opened({ acc: ACC, chat: CHAT });
        transport.fail('mtproto', 'fingerprint', 'no secret chat');
        await flush();
        await sheet.updateComplete;
        expect(sheet.shadowRoot!.querySelector('.error')!.textContent).toBe('no secret chat');
        expect(sheet.shadowRoot!.querySelector('.key')).toBeNull();
        expect(store.ui.state.sheets).toHaveLength(1);
        sheet.shadowRoot!.querySelector<HTMLButtonElement>('.dismiss')!.click();
        expect(store.ui.state.sheets).toEqual([]);
    });
});
