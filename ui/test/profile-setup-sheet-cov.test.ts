// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { profileSetup } from '../src/state/profile-setup.js';
import type { AimProfileSetup } from '../src/views/profile-setup-sheet.js';
import '../src/views/profile-setup-sheet.js';
import { calls, overlaysFor, rig, sheetEl, until } from './views2-cov-helpers.js';

/*
 * "This is you", the profile screen after a broker sign-in: the picture
 * chosen through the file chooser (read and published as PNG, or said to be
 * unreadable), and Save closing the sheet once every write has answered.
 */

const MARI = { display_name: 'Mari Maasikas', given_name: 'Mari', family_name: 'Maasikas' };

afterEach(() => {
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function opened() {
    const r = await rig();
    const p = profileSetup(r.store);
    await p.begin(r.acc, MARI);
    const overlays = await overlaysFor(r.store);
    r.store.ui.open('profile-setup');
    const el = await sheetEl<AimProfileSetup>(overlays, 'aim-profile-setup');
    const root = el.shadowRoot!;
    const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
    const pick = (files: File[]) => {
        Object.defineProperty(input, 'files', { value: files, configurable: true });
        input.dispatchEvent(new Event('change'));
    };
    return { r, p, el, root, input, pick };
}

describe('the profile screen', () => {
    it('opens the file chooser from the picture and its button', async () => {
        const { r, root, input } = await opened();
        const chose = vi.spyOn(input, 'click').mockImplementation(() => undefined);
        root.querySelector<HTMLButtonElement>('button.photo')!.click();
        root.querySelector<HTMLButtonElement>('button.pick')!.click();
        expect(chose).toHaveBeenCalledTimes(2);
        await r.stop();
    });

    it('a picture it cannot read is said, and nothing picked changes nothing', async () => {
        const { r, el, root, pick } = await opened();
        vi.stubGlobal('createImageBitmap', async () => {
            throw new Error('not an image');
        });
        pick([]);
        await el.updateComplete;
        expect(root.querySelector('.error')).toBeNull();
        pick([new File(['x'], 'a.txt', { type: 'text/plain' })]);
        await until(() => !!root.querySelector('.error'));
        expect(root.querySelector('[role=alert]')!.textContent).toBe('That picture could not be read.');
        await r.stop();
    });

    it('a picture chosen is shown, and Save publishes it with the name, then the sheet closes', async () => {
        const { r, p, el, root, pick } = await opened();
        vi.stubGlobal('createImageBitmap', async () => ({ width: 40, height: 30, close() {} }));
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,iVBORw0KGgo=');
        pick([new File(['x'], 'me.png', { type: 'image/png' })]);
        await until(() => p.photoOrigin === 'picked');
        await el.updateComplete;
        expect(root.querySelector('button.photo img')!.getAttribute('src')).toContain('iVBORw0KGgo=');
        expect(root.querySelector('button.pick')!.textContent!.trim()).toBe('Change picture');
        root.querySelector<HTMLButtonElement>('button.save')!.click();
        await until(() => r.store.ui.state.sheets.length === 0);
        expect(r.store.ui.state.sheets).toEqual([]);
        expect(calls(r, 'avatar', 'publish')[0]!.a).toMatchObject({ acc: r.acc, data: 'iVBORw0KGgo=', type: 'image/png' });
        expect(calls(r, 'nick', 'publish')[0]!.a).toMatchObject({ nick: 'Mari Maasikas' });
        await r.stop();
    });
});
