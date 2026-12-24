// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'lit';
import type { ChatEntry } from '../src/protocol/model.js';
import { composerGate } from '../src/views/composer-gates.js';
import { menuItems } from '../src/views/menus.js';
import { openSecretDetails, type AimE2eGate } from '../src/views/e2e-bar.js';
import '../src/views/e2e-bar.js';
import { flush } from './fake-transport.js';
import { chatRow, seededStore } from './seeded-store.js';

/*
 * A Telegram secret chat around its composer and header (`e2e-bar.ts`):
 * the gate that stands in for the composer until the chat is ready, the
 * request of ours it lets us take back, the header's timer entry, and the
 * header's Details… going to the contact behind the chat.
 */

const ACC = 'ann@another.im';
const PEER = '100200300@telegram.example.org';
const READY = `${PEER.replace('@', '+e2e-1001@')}`;
const ASKED = `${PEER.replace('@', '+e2e-3003@')}`;
const ENDED = `${PEER.replace('@', '+e2e-4004@')}`;

function secretRow(jid: string, state: string): ChatEntry {
    return chatRow({ jid, kind: 'mtproto', peer: PEER, name: 'Mari Kask', source: 'mtproto', mtproto_state: state, mtproto_owner: 'desktop' });
}

async function world() {
    return seededStore({
        [ACC]: [chatRow({ jid: PEER, name: 'Mari Kask', source: 'roster' }), secretRow(READY, 'ready'), secretRow(ASKED, 'requested'), secretRow(ENDED, 'ended')],
    });
}

const row = (store: Awaited<ReturnType<typeof world>>['store'], jid: string) => store.state.chats.find((c) => c.jid === jid)!;

afterEach(() => {
    document.body.replaceChildren();
});

describe('the composer of a secret chat', () => {
    it('is the gate while ours waits for an answer, and the composer once the chat is ready or for any other chat', async () => {
        const { store } = await world();
        expect(composerGate({ store, acc: ACC, chat: row(store, READY), messages: [] })).toBeNull();
        expect(composerGate({ store, acc: ACC, chat: row(store, PEER), messages: [] })).toBeNull();

        const gate = composerGate({ store, acc: ACC, chat: row(store, ASKED), messages: [] })!;
        expect(gate).not.toBeNull();
        const host = document.createElement('div');
        document.body.appendChild(host);
        render(gate, host);
        const el = host.querySelector('aim-e2e-gate') as AimE2eGate;
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.why')!.textContent).toBe('Waiting for Mari Kask to accept. They get the request when they open Telegram.');
    });

    it('takes our request back with Cancel, after asking', async () => {
        const { store, transport } = await world();
        const el = document.createElement('aim-e2e-gate') as AimE2eGate;
        el.store = store;
        el.acc = ACC;
        el.chat = row(store, ASKED);
        document.body.appendChild(el);
        await el.updateComplete;
        el.shadowRoot!.querySelector<HTMLButtonElement>('.cancel')!.click();
        await flush();
        const dialog = store.ui.state.dialog!;
        expect(dialog.title).toBe('End the secret chat with Mari Kask?');
        if (dialog.type === 'confirm') dialog.resolve(true);
        await flush();
        expect(transport.calls('mtproto', 'end').map(([a]) => a)).toEqual([{ acc: ACC, chat: ASKED }]);
    });

    it('offers to delete a chat that ended, after asking', async () => {
        const { store } = await world();
        const el = document.createElement('aim-e2e-gate') as AimE2eGate;
        el.store = store;
        el.acc = ACC;
        el.chat = row(store, ENDED);
        document.body.appendChild(el);
        await el.updateComplete;
        expect(el.shadowRoot!.querySelector('.why')!.textContent).toBe('This secret chat has ended.');
        el.shadowRoot!.querySelector<HTMLButtonElement>('.forget')!.click();
        await flush();
        expect(store.ui.state.dialog!.title).toBe('Delete the secret chat with Mari Kask?');
    });
});

describe('the secret chat’s header', () => {
    it('opens the timer menu from its entry, on the timer in force', async () => {
        const { store } = await world();
        const entry = menuItems('chat-header', { acc: ACC, chat: row(store, READY) }, store).find((i) => i.label === 'Self-destruct timer: Off')!;
        entry.run!();
        const menu = store.ui.state.menu!;
        expect(menu.title).toBe('Self-destruct timer');
        expect(menu.items.find((i) => i.checked)!.label).toBe('Off');
    });

    it('shows the contact behind the chat as its details', async () => {
        const { store } = await world();
        openSecretDetails(store, ACC, row(store, READY));
        expect(store.ui.state.sheets.map((s) => [s.kind, s.props])).toEqual([['contact-info', { acc: ACC, jid: PEER }]]);
    });
});
