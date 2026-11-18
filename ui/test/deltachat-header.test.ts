// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import type { InboundFrame, JsonValue } from '../src/protocol/frames.js';
import { DELTA_BOB, DELTA_GATEWAY } from '../src/protocol/mock/deltachat.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import type { ChatEntry } from '../src/protocol/model.js';
import { deltaChat } from '../src/state/deltachat.js';
import { Store } from '../src/state/store.js';
import '../src/views/features.js';
import '../src/views/chat-view.js';
import type { AimChatView } from '../src/views/chat-view.js';

/*
 * A Delta Chat chat's header (review13 APP-2): libtacky encrypts the mail
 * with OpenPGP on this device, the gateway only passing it on, so the
 * padlock follows the rows' OpenPGP state -- never the gateway's "Not end-to-end
 * encrypted" with its plaintext card, which said the opposite of the
 * rows' "Verified (OpenPGP)" below it.
 */

const ACC = 'ann@another.im';
const GROUP = `abcDEF12345@${DELTA_GATEWAY}`;

const settle = () => new Promise((r) => setTimeout(r, 20));

async function until<T>(ok: () => T | null | undefined | false): Promise<T> {
    for (let i = 0; i < 500; i++) {
        const v = ok();
        if (v) return v;
        await settle();
    }
    throw new Error('timed out');
}

async function open(jid: string, groupchat = false) {
    const transport = new MockTransport({ autoScript: false });
    let inject: (f: InboundFrame) => void = () => undefined;
    const start = transport.start.bind(transport);
    transport.start = (fn) => {
        inject = fn;
        return start(fn);
    };
    const backend = new Backend(transport, { timeoutMs: 2000 });
    await backend.start();
    const store = new Store(backend);
    await store.begin();
    backend.notify('mock', 'deltachat', {});
    await deltaChat(store).load(ACC);
    const view = document.createElement('aim-chat-view') as AimChatView;
    view.store = store;
    view.acc = ACC;
    view.chat = { jid, name: 'Bob', groupchat } as unknown as ChatEntry;
    view.messages = [];
    document.body.appendChild(view);
    await settle();
    await view.updateComplete;
    const lock = () => view.shadowRoot!.querySelector<HTMLButtonElement>('header .tools .lock');
    const event = (module: string, name: string, args: Record<string, JsonValue>) => inject(['event', module, name, args]);
    const done = async () => {
        await backend.stop();
        view.remove();
    };
    return { store, view, lock, event, done };
}

describe("a Delta Chat chat's padlock", () => {
    it('says no gateway plaintext, and the shield follows SecureJoin', async () => {
        const { view, lock, event, done } = await open(DELTA_BOB);
        await until(() => lock());
        const text = () => view.shadowRoot!.textContent ?? '';
        expect(text()).not.toContain('not end-to-end encrypted');
        expect(view.shadowRoot!.querySelector('.plain-notice')).toBeNull();
        // No key known yet: the first mail goes in the clear, said so plainly, not as the gateway's.
        expect(lock()!.dataset.pgpTrust).toBe('none');
        event('chatmail', 'Verified', { acc: ACC, jid: DELTA_BOB, fpr: 'F00' });
        await until(() => lock()?.dataset.pgpTrust === 'verified');
        expect(lock()!.getAttribute('title')).toBe('Verified (OpenPGP)');
        expect(lock()!.querySelector('svg.shield')!.getAttribute('data-trust')).toBe('verified');
        expect(text()).not.toContain('not end-to-end encrypted');
        await done();
    });

    it('is closed for a Delta Chat group, never switchable', async () => {
        const { store, lock, done } = await open(GROUP, true);
        const l = await until(() => lock());
        expect(l.dataset.pgpTrust).toBe('unverified');
        expect(l.getAttribute('title')).toBe('Encrypted, not verified (OpenPGP)');
        l.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true, cancelable: true }));
        // The line alone: no OMEMO/No encryption selector.
        expect(store.ui.state.menu?.items ?? []).toEqual([]);
        expect(store.ui.state.menu?.title).toBe('Encrypted, not verified (OpenPGP)');
        await done();
    });
});
