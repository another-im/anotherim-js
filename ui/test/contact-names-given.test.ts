// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TELEGRAM_PEER } from '../src/protocol/mock/fixtures.js';
import type { Message } from '../src/protocol/model.js';
import { cardAction } from '../src/state/content.js';
import { profileSetup } from '../src/state/profile-setup.js';
import '../src/views/add-contact-sheet.js';
import '../src/views/profile-setup-sheet.js';
import { calls, overlaysFor, rig, sheetEl, type, until } from './views2-cov-helpers.js';

/*
 * Names given by a card or a sign-in, and the address beside them
 * (issue #261).
 */

afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
});

describe('Add contact (issue #261)', () => {
    it("from a shared card brings the card's name, to change before the add", async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        await cardAction(r.store, r.acc, TELEGRAM_PEER, {} as Message, { action: 'add-contact', text: 'jaan@example.org', name: 'Jaan Tamm' });
        const el = await sheetEl(overlays, 'aim-add-contact-sheet');
        const root = el.shadowRoot!;
        const name = root.querySelector<HTMLInputElement>('#add-name')!;
        expect(name.value).toBe('Jaan Tamm');
        type(name, 'Jaan');
        await until(() => !!root.querySelector('.hit .add'));
        root.querySelector<HTMLButtonElement>('.hit .add')!.click();
        await until(() => calls(r, 'roster', 'add').length > 0);
        expect(calls(r, 'roster', 'add')[0]!.a).toMatchObject({ jid: 'jaan@example.org', name: 'Jaan' });
        await r.stop();
    });

    it('typed by hand has no name field', async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('add-contact', { acc: r.acc });
        const el = await sheetEl(overlays, 'aim-add-contact-sheet');
        expect(el.shadowRoot!.querySelector('#add-name')).toBeNull();
        await r.stop();
    });
});

describe('the profile screen (issue #261)', () => {
    it("says the name is the sign-in's only when the sign-in gave one", async () => {
        const r = await rig();
        const overlays = await overlaysFor(r.store);
        r.store.ui.open('profile-setup');
        const el = await sheetEl(overlays, 'aim-profile-setup');
        const said = () => el.shadowRoot!.textContent!.includes("As the state's sign-in stated it.");
        expect(said()).toBe(false);
        await profileSetup(r.store).begin(r.acc, { display_name: 'Mari Maasikas', given_name: 'Mari', family_name: 'Maasikas' });
        await until(said);
        expect(said()).toBe(true);
        await r.stop();
    });
});
