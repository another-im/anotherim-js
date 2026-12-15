// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { SETTINGS, type SettingMeta } from '../src/protocol/generated/api.js';
import { filterRaw, installationSpecs, rawEntries, setRaw, validRaw, type RawEntry } from '../src/state/raw-settings.js';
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

    it("lists libtacky's keys as its SETTINGS types them, the app's own, and this device's", async () => {
        const { store } = await setup();
        const keys = installationSpecs().map((s) => s.key);
        expect(keys).toContain('use_threads');
        expect(keys).toContain('offer_timeout');
        expect(installationSpecs().find((s) => s.key === 'offer_timeout')).toMatchObject({ type: 'int', def: '60', min: 10, max: 600 });
        expect(installationSpecs().find((s) => s.key === 'link_previews')).toMatchObject({ type: 'enum', def: 'sender', options: ['never', 'sender', 'always'] });
        // Folded into file_never_plain ("Always encrypt files before sending", 2026-12-15): no key of its own.
        expect(installationSpecs().find((s) => s.key === 'confirm_plain_send')).toBeUndefined();
        const ids = rawEntries(store).map((e) => e.id);
        expect(ids.slice(0, 4)).toEqual(['scale', 'theme', 'language', 'system_font']);
        expect(entry(store, 'language')).toMatchObject({ type: 'enum', def: 'system', value: 'system' });
        expect(entry(store, 'scale')).toMatchObject({ type: 'int', min: 50, max: 200, value: '100', def: '100', modified: false });
        expect(filterRaw(rawEntries(store), 'THREAD').map((e) => e.id)).toEqual(['thread_auto_open', 'use_threads']);
    });

    it('writes Use system fonts on this device: on by default (data-font="system" on <html>), 0 for the bundled Fira Sans, the default putting the system face back', async () => {
        const { store, transport } = await setup();
        expect(entry(store, 'system_font')).toMatchObject({ scope: 'device', type: 'bool', def: '1', value: '1', modified: false });
        expect(setRaw(store, entry(store, 'system_font'), '2')).toBe(false);
        expect(setRaw(store, entry(store, 'system_font'), '0')).toBe(true);
        expect(document.documentElement.dataset.font).toBeUndefined();
        expect(localStorage.getItem('anotherim.system-font')).toBe('0');
        expect(entry(store, 'system_font')).toMatchObject({ value: '0', modified: true });
        expect(setRaw(store, entry(store, 'system_font'), null)).toBe(true);
        expect(document.documentElement.dataset.font).toBe('system');
        expect(localStorage.getItem('anotherim.system-font')).toBeNull();
        // An explicit on kept from before the default changed stays on.
        localStorage.setItem('anotherim.system-font', '1');
        expect(entry(store, 'system_font')).toMatchObject({ value: '1', modified: false });
        localStorage.removeItem('anotherim.system-font');
        expect(sets(transport)).toEqual([]);
    });

    it('shows the read-only keys with value and default and never writes one', async () => {
        const { store, transport } = await setup();
        for (const k of ['store_plain', 'attachments_held_plain', 'preserve_history', 'keep_attachments_decrypted', 'offline', 'tls_ca_file', 'file_never_plain'])
            expect(entry(store, k)).toMatchObject({ readonly: true });
        expect(entry(store, 'preserve_history')).toMatchObject({ value: '1', def: '1', modified: false });
        expect(setRaw(store, entry(store, 'preserve_history'), '0')).toBe(false);
        expect(setRaw(store, entry(store, 'store_plain'), null)).toBe(false);
        expect(entry(store, 'file_direct_fallback').readonly).toBeUndefined();
        expect(sets(transport)).toEqual([]);
    });

    it('shows a secret only as set or not set: its value is in no row, and it is never written', async () => {
        const { store, transport } = await setup();
        const table: SettingMeta[] = [...SETTINGS, { key: 'relay_token', type: 'string', default: '', scope: 'installation', secret: true, doc: 'A token.' }];
        const row = () => rawEntries(store, table).find((e) => e.id === 'relay_token')!;
        expect(row()).toMatchObject({ secret: true, value: '', isSet: false });
        store.settings.set('relay_token', 'hunter2');
        expect(row()).toMatchObject({ value: '', isSet: true });
        expect(JSON.stringify(rawEntries(store, table))).not.toContain('hunter2');
        const before = sets(transport).length;
        expect(setRaw(store, row(), 'other')).toBe(false);
        expect(setRaw(store, row(), null)).toBe(false);
        expect(sets(transport).length).toBe(before);
    });

    it('lists a setting libtacky adds to SETTINGS, typed and bounded, with no change to the app', async () => {
        const { store, transport } = await setup();
        const table: SettingMeta[] = [...SETTINGS, { key: 'brand_new_knob', type: 'int', default: '5', min: 1, max: 9, scope: 'installation', doc: 'New.' }];
        const row = rawEntries(store, table).find((e) => e.id === 'brand_new_knob')!;
        expect(row).toMatchObject({ scope: 'installation', type: 'int', def: '5', min: 1, max: 9, value: '5', modified: false });
        expect(setRaw(store, row, '10')).toBe(false);
        expect(setRaw(store, row, '7')).toBe(true);
        expect(sets(transport)).toEqual([{ key: 'brand_new_knob', value: '7' }]);
    });

    it('validates by type and hard bounds', () => {
        const num = { key: 'offer_timeout', type: 'int' as const, def: '60', min: 10, max: 600 };
        expect(validRaw(num, ' 30 ')).toBe('30');
        expect(validRaw(num, '5')).toBeNull();
        expect(validRaw(num, '601')).toBeNull();
        expect(validRaw(num, '3.5')).toBeNull();
        expect(validRaw({ key: 'x', type: 'bool', def: '0' }, '1')).toBe('1');
        expect(validRaw({ key: 'x', type: 'bool', def: '0' }, 'yes')).toBeNull();
        expect(validRaw({ key: 'x', type: 'enum', def: 'a', options: ['a', 'b'] }, 'c')).toBeNull();
        expect(validRaw({ key: 'scale', type: 'int', def: '100', min: 50, max: 200 }, '82')).toBe('82');
        expect(validRaw({ key: 'scale', type: 'int', def: '100', min: 50, max: 200 }, '201')).toBeNull();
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
