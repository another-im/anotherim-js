// @vitest-environment happy-dom
import { render } from 'lit';
import { afterEach, describe, expect, it } from 'vitest';
import { blocking } from '../src/state/blocking.js';
import { composerGate } from '../src/views/composer-gates.js';
import '../src/views/quiet-actions.js';
import { calls, rig, until } from './views2-cov-helpers.js';

/*
 * A blocked contact's chat: the Unblock bar stands where the composer was,
 * says why, and its button unblocks; a contact not blocked and a room keep
 * their composer.
 */

const PAVEL = 'pavel@another.im';
const ROOM = 'tacky@conference.another.im';

afterEach(() => {
    document.body.innerHTML = '';
});

describe("a blocked contact's composer", () => {
    it('is the Unblock bar, whose button unblocks them; a contact not blocked and a room keep the composer', async () => {
        const r = await rig();
        const chat = r.store.state.chats.find((c) => c.jid === PAVEL)!;
        const room = r.store.state.chats.find((c) => c.jid === ROOM)!;
        expect(composerGate({ store: r.store, acc: r.acc, chat, messages: [] })).toBeNull();
        blocking(r.store).block(r.acc, PAVEL);
        expect(composerGate({ store: r.store, acc: r.acc, chat: room, messages: [] })).toBeNull();
        const gate = composerGate({ store: r.store, acc: r.acc, chat, messages: [] })!;
        expect(gate).not.toBeNull();
        const host = document.createElement('div');
        document.body.appendChild(host);
        render(gate, host);
        const bar = host.querySelector('aim-blocked-gate') as HTMLElement & { updateComplete: Promise<unknown> };
        await bar.updateComplete;
        expect(bar.shadowRoot!.querySelector('.why')!.textContent).toBe('You blocked this contact. They cannot message you.');
        bar.shadowRoot!.querySelector<HTMLButtonElement>('.unblock')!.click();
        await until(() => !blocking(r.store).isBlocked(r.acc, PAVEL));
        expect(blocking(r.store).isBlocked(r.acc, PAVEL)).toBe(false);
        expect(calls(r, 'blocking', 'unblock')[0]!.a).toEqual({ acc: r.acc, jid: [PAVEL] });
        await r.stop();
    });
});
