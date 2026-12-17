// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '../src/state/store.js';
import type { AimOverlays } from '../src/views/overlays.js';
import '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * Issue #252: a prompt that needs an answer (an address, a group's name, a
 * link) keeps its confirm button disabled, and Enter does nothing, while its
 * field is empty -- instead of taking "" and answering with a toast or
 * nothing at all. Opt-in (`required`): a prompt that takes "" on purpose
 * (clearing a name) still does.
 */

afterEach(() => document.body.replaceChildren());

async function drawn() {
    const { backend } = await fakeBackend();
    const store = new Store(backend);
    const overlays = document.createElement('aim-overlays') as AimOverlays;
    overlays.store = store;
    document.body.appendChild(overlays);
    return { store, overlays, root: overlays.shadowRoot! };
}

describe('a required prompt', () => {
    it('keeps Add disabled and Enter inert while the field is empty', async () => {
        const { store, overlays, root } = await drawn();
        let answer: string | null | undefined;
        void store.ui.prompt({ title: 'Invite by address', label: 'Address', confirm: 'Add', required: true }).then((v) => (answer = v));
        await flush();
        await overlays.updateComplete;
        const button = () => root.querySelector<HTMLButtonElement>('.dialog button[type=submit]')!;
        const input = () => root.querySelector<HTMLInputElement>('#dlg-in')!;
        const form = () => root.querySelector<HTMLFormElement>('form.dialog')!;
        const type = async (v: string) => {
            input().value = v;
            input().dispatchEvent(new Event('input'));
            await flush();
            await overlays.updateComplete;
        };
        expect(button().disabled).toBe(true);
        form().dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(answer).toBeUndefined();
        await type('   ');
        expect(button().disabled).toBe(true);
        await type('bob@example.org');
        expect(button().disabled).toBe(false);
        // Enter right after typing, before a redraw: the field decides, not the last drawing.
        input().value = '';
        form().dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(answer).toBeUndefined();
        await type('bob@example.org');
        form().dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(answer).toBe('bob@example.org');
    });

    it('a prompt without it still answers ""', async () => {
        const { store, overlays, root } = await drawn();
        let answer: string | null | undefined;
        void store.ui.prompt({ title: 'Rename', label: 'Name', value: '' }).then((v) => (answer = v));
        await flush();
        await overlays.updateComplete;
        expect(root.querySelector<HTMLButtonElement>('.dialog button[type=submit]')!.disabled).toBe(false);
        root.querySelector<HTMLFormElement>('form.dialog')!.dispatchEvent(new Event('submit', { cancelable: true }));
        await flush();
        expect(answer).toBe('');
    });
});
