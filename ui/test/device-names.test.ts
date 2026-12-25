// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import type { Message } from '../src/protocol/model.js';
import type { Store } from '../src/state/store.js';
import type { OmemoDevice } from '../src/state/omemo.js';
import { clientOf, clientWords, deviceId, deviceName, DeviceNames, keyName } from '../src/state/device-names.js';
import { senderDevice, type DeviceList } from '../src/views/shield.js';
import '../src/views/message-row.js';
import type { AimMessageRow } from '../src/views/message-row.js';
import '../src/views/secret-chats.js';
import type { AimSecretStart } from '../src/views/secret-chats.js';
import { HISTORY } from '../src/protocol/mock/fixtures.js';

/*
 * Issue #219 (discuss@, 2026-12-11): a contact's device is named for
 * people wherever the app names one -- its OMEMO 2 label, else its client
 * as its presence says it, else its resource -- the raw id small or on
 * hover.
 */

const ACC = 'ann@another.im';
const PEER = 'romeo@example.net';

/** A store with just what DeviceNames uses: presence resources answered from `resources`, Changed handlers kept. */
function fakeStore(resources: Record<string, Record<string, JsonValue>>) {
    const handlers: Array<(args: Record<string, JsonValue>) => void> = [];
    const asked: string[] = [];
    const features = new Map<string, unknown>();
    const store = {
        backend: {
            on: (_m: string, _e: string, fn: (args: Record<string, JsonValue>) => void) => {
                handlers.push(fn);
                return () => undefined;
            },
            request: async (_m: string, _x: string, args: { jid: string }) => {
                asked.push(args.jid);
                return (resources[args.jid] ?? {}) as JsonValue;
            },
        },
        hasFeature: () => false,
        feature<T>(key: string, make: (s: Store) => T): T {
            if (!features.has(key)) features.set(key, make(store as unknown as Store));
            return features.get(key) as T;
        },
    };
    return { store: store as unknown as Store, asked, changed: (args: Record<string, JsonValue>) => handlers.forEach((h) => h(args)) };
}

const GAJIM = { show: 'available', client: { name: 'Gajim', software: 'Gajim', os: 'Linux', features: [] } };
const CONVERSATIONS = { show: 'away', client: { name: 'Conversations', features: [] } };

afterEach(() => document.body.replaceChildren());

describe('deviceName', () => {
    it('takes the OMEMO label first, then the client, then the resource, then the id', () => {
        const client = { name: 'Gajim', software: '', os: 'Linux' };
        expect(deviceName({ label: 'Work laptop', client, resource: 'gajim.X1', device: 7 })).toBe('Work laptop');
        expect(deviceName({ label: ' ', client, resource: 'gajim.X1', device: 7 })).toBe('Gajim · Linux');
        expect(deviceName({ client: null, resource: `${PEER}/gajim.X1`, device: 7 })).toBe('gajim.X1');
        expect(deviceName({ device: 7 })).toBe('Device 7');
        expect(deviceName({})).toBe('');
    });

    it('words a client by its XEP-0232 software over its caps name, and does not say the system twice', () => {
        expect(clientWords({ name: 'Gajim', software: 'Gajim', os: 'Windows' })).toBe('Gajim · Windows');
        expect(clientWords({ name: 'another.im (Js)', software: '', os: '' })).toBe('another.im (Js)');
        expect(clientWords({ name: '', software: '', os: 'Android' })).toBe('Android');
        expect(clientWords({ name: 'Monal for iOS', software: '', os: 'iOS' })).toBe('Monal for iOS');
        expect(clientOf({ client: {} })).toBeNull();
        expect(clientOf(GAJIM)).toEqual({ name: 'Gajim', software: 'Gajim', os: 'Linux' });
    });

    it('gives the raw ids the name does not say', () => {
        const client = { name: 'Gajim', software: '', os: '' };
        expect(deviceId({ client, resource: `${PEER}/gajim.X1`, device: 7 })).toBe('gajim.X1 · #7');
        expect(deviceId({ resource: 'phone', device: 7 })).toBe('#7');
        expect(deviceId({ resource: 'phone' })).toBe('');
    });
});

describe('DeviceNames', () => {
    it('reads a person’s resources once, names a resource by its client, and keeps a client gone offline', async () => {
        const resources: Record<string, Record<string, JsonValue>> = { [PEER]: { 'gajim.X1': GAJIM, phone: CONVERSATIONS } };
        const { store, asked, changed } = fakeStore(resources);
        const names = new DeviceNames(store);
        const told = vi.fn();
        names.subscribe(told);
        expect(names.name(ACC, `${PEER}/gajim.X1`)).toBe('gajim.X1');
        await vi.waitFor(() => expect(told).toHaveBeenCalled());
        expect(names.name(ACC, `${PEER}/gajim.X1`)).toBe('Gajim · Linux');
        expect(names.name(ACC, `${PEER}/phone`)).toBe('Conversations');
        expect(names.name(ACC, `${PEER}/phone`, 'Pixel 7')).toBe('Pixel 7');
        expect(asked).toEqual([PEER]);
        // Gajim goes offline; its key's row is still named by it.
        resources[PEER] = { phone: CONVERSATIONS };
        changed({ acc: ACC, jid: `${PEER}/gajim.X1` });
        await vi.waitFor(() => expect(asked).toEqual([PEER, PEER]));
        expect(names.name(ACC, `${PEER}/gajim.X1`)).toBe('Gajim · Linux');
    });

    it('names an OMEMO key by the client of the resource it last wrote from', async () => {
        const { store } = fakeStore({ [PEER]: { 'gajim.X1': GAJIM } });
        const key = { label: '', resource: 'gajim.X1', device: 4242 };
        expect(keyName(store, ACC, PEER, key)).toBe('gajim.X1');
        await vi.waitFor(() => expect(keyName(store, ACC, PEER, key)).toBe('Gajim · Linux'));
        expect(keyName(null, '', '', { device: 4242 })).toBe('Device 4242');
        expect(keyName(store, ACC, PEER, { label: 'Desk', resource: 'gajim.X1', device: 4242 })).toBe('Desk');
    });

    it('lets a row’s shield name the device it came from the same way', () => {
        const fp = 'aaaaaaaa11111111222222223333333344444444555555556666666677777777';
        const rows: OmemoDevice[] = [
            { device: 9, trust: 'trusted', fingerprint: fp, active: true, label: '', profiles: ['v2'], lastActive: 0, verified: false, newFingerprint: '', resource: 'tab' },
        ];
        const theirs: DeviceList = { rows, byFingerprint: (f) => rows.find((d) => d.fingerprint === f) };
        const m = { timestamp: 1, is_outgoing: false, encryption: 'omemo', sender_fp: fp, content: { type: 'text', body: 'hi' } } as Message;
        expect(senderDevice(m, theirs, null)).toBe('tab');
        expect(senderDevice(m, theirs, null, (d) => `named ${d.device}`)).toBe('named 9');
    });
});

describe('where a device is named', () => {
    it('a direct file offer says which device it comes from, its resource on hover', async () => {
        const el = document.createElement('aim-message-row') as AimMessageRow;
        document.body.appendChild(el);
        el.message = {
            ...HISTORY['pavel@another.im']![0]!,
            id: 'r1',
            timestamp: 4242,
            is_outgoing: false,
            content: {
                type: 'media',
                attachments: [{ url: '', path: '', type: 'file', name: 'report.pdf', size: 10, mime: 'application/pdf', thumb: '', thumb_width: 0, thumb_height: 0, p2p: true }],
            },
        } as Message;
        el.direct = { id: 1, message: 'r1', acc: ACC, direction: 'download', state: 'offered', loaded: 0, total: 10, transport: 'p2p', peer: `${PEER}/gajim.X1`, url: '', error: '' };
        el.directDevice = 'Gajim · Linux';
        await el.updateComplete;
        const offer = el.shadowRoot!.querySelector('.attachment--offer .dim[title]')!;
        expect(offer.textContent!.trim()).toBe('Gajim · Linux wants to send you a file');
        expect(offer.getAttribute('title')).toBe('gajim.X1');
    });

    it('the secret chat picker names each device by its client, its resource under it, and again once the clients are in', async () => {
        const { store } = fakeStore({ [PEER]: { laptop: GAJIM } });
        (store as unknown as { state: unknown }).state = { chats: [] };
        const sheet = document.createElement('aim-secret-start') as AimSecretStart;
        sheet.store = store;
        sheet.acc = ACC;
        sheet.jid = PEER;
        sheet.devices = [`${PEER}/phone`, `${PEER}/laptop`];
        document.body.appendChild(sheet);
        await sheet.updateComplete;
        const rows = () =>
            [...sheet.shadowRoot!.querySelectorAll<HTMLButtonElement>('button.device')].map((b) => [
                b.querySelector('strong')!.textContent,
                b.querySelector('small')?.textContent ?? '',
            ]);
        expect(rows()).toEqual([
            ['phone', ''],
            ['laptop', ''],
        ]);
        await vi.waitFor(() =>
            expect(rows()).toEqual([
                ['phone', ''],
                ['Gajim · Linux', 'laptop'],
            ]),
        );
    });
});
