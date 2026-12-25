// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { profileSetup } from '../src/state/profile-setup.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The first-run profile screen as the app has it (`profileSetup(store)`):
 * the broker's JPEG published with a PNG the canvas made beside it, a
 * picture that could not be read, and the screen reset for the next sign-in.
 */

const ACC = 'k7v2m9q4x1zp@another.im';

afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function begun() {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const p = profileSetup(store);
    if (!('createImageBitmap' in globalThis)) vi.stubGlobal('createImageBitmap', async () => ({ width: 64, height: 64, close() {} }));
    const going = p.begin(ACC, { display_name: 'Mari', given_name: 'Mari', family_name: 'M', photo: { type: 'image/jpeg', data: btoa('jpegbytes') } });
    transport.answer('setting', 'get', '');
    transport.answer('vcard', 'get', { fetched: true, fn: 'Mari' });
    await going;
    transport.sent = [];
    return { transport, store, p };
}

describe('the profile screen in the app', () => {
    it("publishes the broker's JPEG with the canvas's 128 PNG beside it", async () => {
        const bitmap = { width: 64, height: 64, close: vi.fn() };
        const seen: Blob[] = [];
        vi.stubGlobal('createImageBitmap', async (b: Blob) => (seen.push(b), bitmap));
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage() {} } as never);
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,iVBOR');
        const { transport, p } = await begun();
        expect(p.account).toBe(ACC);
        expect(p.listed).toBe(true);
        p.save();
        for (let i = 0; i < 20 && !transport.calls('avatar', 'publish').length; i++) await flush();
        expect(transport.calls('avatar', 'publish').map(([a]) => a)).toEqual([{ acc: ACC, data: btoa('jpegbytes'), type: 'image/jpeg', png: 'iVBOR' }]);
        expect(seen[0]!.type).toBe('image/jpeg');
        expect(await seen[0]!.text()).toBe('jpegbytes');
    });

    it('leaves out a photo that is no picture, as if the broker had sent none (issue #309)', async () => {
        vi.stubGlobal('createImageBitmap', async () => {
            throw new DOMException('The source image could not be decoded.', 'InvalidStateError');
        });
        const { transport, p } = await begun();
        expect([p.hasPhoto, p.photoOrigin, p.photoSource, p.error]).toEqual([false, '', '', '']);
        p.save();
        await flush();
        expect(transport.sent.map(([m, n]) => `${m}.${n}`)).toEqual(['vcard.set_name', 'nick.publish']);
    });

    it('shows a picture that could not be read, once', async () => {
        const { p } = await begun();
        const changed = vi.fn();
        p.subscribe(changed);
        changed.mockClear();
        p.photoUnreadable('');
        expect(p.error).toBe('Could not read that picture');
        p.photoUnreadable('');
        expect(changed).toHaveBeenCalledTimes(1);
        p.photoUnreadable('Unsupported image format');
        expect(p.error).toBe('Unsupported image format');
    });

    it('forgets everything on reset, and an answer to the old save moves nothing', async () => {
        const { transport, p } = await begun();
        p.pickPhoto({ data: 'PNG' });
        p.save();
        expect(p.busy).toBe(true);
        p.reset();
        expect([p.account, p.displayName, p.givenName, p.familyName, p.hasPhoto, p.photoOrigin, p.listed, p.done, p.error, p.busy]).toEqual([
            '', '', '', '', false, '', false, false, '', false,
        ]);
        transport.answer('vcard', 'set_name', true);
        await flush();
        expect(p.done).toBe(false);
        // With no account, Save says so.
        p.save();
        expect(p.error).toBe('Not connected.');
    });
});
