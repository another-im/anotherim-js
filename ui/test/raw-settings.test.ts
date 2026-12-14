// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { DENYLIST, denied, filterRaw, installationSpecs, rawEntries, setRaw, validRaw, type RawEntry } from '../src/state/raw-settings.js';
import { chooseScale, currentScale, defaultScale, SCALE_KEY } from '../src/state/scale.js';
import { Store } from '../src/state/store.js';
import { fakeBackend } from './fake-transport.js';

const zoom = () => (document.documentElement.style as CSSStyleDeclaration & { zoom?: string }).zoom ?? '';

async function setup() {
    const { transport, backend } = await fakeBackend();
    return { transport, store: new Store(backend) };
}

const entry = (store: Store, id: string): RawEntry => rawEntries(store).find((e) => e.id === id)!;
const sets = (t: Awaited<ReturnType<typeof setup>>['transport']) => t.sent.filter((f) => f[0] === 'setting' && f[1] === 'set').map((f) => f[2]);

describe('the raw settings editor', () => {
    afterEach(() => chooseScale(defaultScale()));

    it("lists the app's and libtacky's installation keys with type, default and bounds, and this device's", async () => {
        const { store } = await setup();
        const keys = installationSpecs().map((s) => s.key);
        expect(keys).toContain('use_threads');
        expect(keys).toContain('offer_timeout');
        expect(installationSpecs().find((s) => s.key === 'offer_timeout')).toMatchObject({ type: 'number', def: '60', min: 10, max: 600 });
        expect(installationSpecs().find((s) => s.key === 'link_previews')).toMatchObject({ type: 'enum', def: 'sender', options: ['never', 'sender', 'always'] });
        const ids = rawEntries(store).map((e) => e.id);
        expect(ids.slice(0, 2)).toEqual(['scale', 'theme']);
        expect(entry(store, 'scale')).toMatchObject({ type: 'number', min: 50, max: 200, value: '100', def: '100', modified: false });
        expect(filterRaw(rawEntries(store), 'THREAD').map((e) => e.id)).toEqual(['thread_auto_open', 'use_threads']);
    });

    it('leaves the denylist and anything named like a secret out, and never writes one', async () => {
        const { store, transport } = await setup();
        const ids = rawEntries(store).map((e) => e.key);
        for (const k of DENYLIST) expect(ids).not.toContain(k);
        for (const k of ['store_plain', 'preserve_history', 'keep_attachments_decrypted', 'api_token', 'db_key', 'store_path', 'account_password']) expect(denied(k)).toBe(true);
        expect(denied('file_direct_fallback')).toBe(false);
        expect(setRaw(store, { key: 'preserve_history', type: 'bool', def: '1', scope: 'installation', id: 'preserve_history', value: '1', modified: false }, '0')).toBe(false);
        expect(sets(transport)).toEqual([]);
    });

    it('validates by type and hard bounds', () => {
        const num = { key: 'offer_timeout', type: 'number' as const, def: '60', min: 10, max: 600 };
        expect(validRaw(num, ' 30 ')).toBe('30');
        expect(validRaw(num, '5')).toBeNull();
        expect(validRaw(num, '601')).toBeNull();
        expect(validRaw(num, '3.5')).toBeNull();
        expect(validRaw({ key: 'x', type: 'bool', def: '0' }, '1')).toBe('1');
        expect(validRaw({ key: 'x', type: 'bool', def: '0' }, 'yes')).toBeNull();
        expect(validRaw({ key: 'x', type: 'enum', def: 'a', options: ['a', 'b'] }, 'c')).toBeNull();
        expect(validRaw({ key: 'scale', type: 'number', def: '100', min: 50, max: 200 }, '82')).toBe('82');
        expect(validRaw({ key: 'scale', type: 'number', def: '100', min: 50, max: 200 }, '201')).toBeNull();
    });

    it('writes through the regular setter, marks it modified, and Reset clears the key', async () => {
        const { store, transport } = await setup();
        expect(setRaw(store, entry(store, 'offer_timeout'), '900')).toBe(false);
        expect(setRaw(store, entry(store, 'offer_timeout'), '120')).toBe(true);
        expect(entry(store, 'offer_timeout')).toMatchObject({ value: '120', modified: true });
        expect(setRaw(store, entry(store, 'use_threads'), '1')).toBe(true);
        expect(store.settings.get('use_threads')).toBe('1');
        expect(setRaw(store, entry(store, 'offer_timeout'), null)).toBe(true);
        expect(entry(store, 'offer_timeout')).toMatchObject({ value: '60', modified: false });
        expect(sets(transport)).toEqual([
            { key: 'offer_timeout', value: '120' },
            { key: 'use_threads', value: '1' },
            { key: 'offer_timeout', value: '' },
        ]);
    });

    it('sets the interface scale to 82 and the page is zoomed by it; Reset puts the default back', async () => {
        const { store } = await setup();
        expect(setRaw(store, entry(store, 'scale'), '82')).toBe(true);
        expect(currentScale()).toBe(82);
        expect(zoom()).toBe('0.82');
        expect(localStorage.getItem(SCALE_KEY)).toBe('82');
        expect(entry(store, 'scale')).toMatchObject({ value: '82', modified: true });
        expect(setRaw(store, entry(store, 'scale'), null)).toBe(true);
        expect(zoom()).toBe('');
        expect(localStorage.getItem(SCALE_KEY)).toBeNull();
    });
});
