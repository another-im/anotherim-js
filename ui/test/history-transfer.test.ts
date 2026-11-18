// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { HistoryTransfer, transferFailure } from '../src/state/history-transfer.js';
import type { Store } from '../src/state/store.js';
import '../src/views/history-transfer.js';
import type { AimHistoryTransfer } from '../src/views/history-transfer.js';
import { fakeBackend, flush } from './fake-transport.js';
import { androidCallbacks, confirmPresence, type AndroidShell } from '../src/state/android-shell.js';

/*
 * The encrypted history handed between two devices of an account
 * (libtacky's `historytransfer`): the state both devices keep of the one
 * transfer on screen, and the sheet that draws it.
 */

const PEER = `${ACCOUNT}/laptop`;
const SAS = ['🐶', '🐱', '🦁', '🐎', '🦄', '🐷', '🐘'];
const NAMES = ['Dog', 'Cat', 'Lion', 'Horse', 'Unicorn', 'Pig', 'Elephant'];

const code = (id: string, extra: Record<string, JsonValue> = {}) => ({
    acc: ACCOUNT,
    id,
    jid: PEER,
    device: 777,
    fingerprint: 'ab'.repeat(32),
    own_fingerprint: 'cd'.repeat(32),
    verified: false,
    sas: [0, 1, 2, 3, 4, 5, 6],
    sas_emoji: SAS,
    sas_names: NAMES,
    ...extra,
});

async function world(presence: (title: string, subtitle: string) => Promise<boolean> = async () => true) {
    const { transport, backend } = await fakeBackend();
    let made: HistoryTransfer | undefined;
    const store = {
        backend,
        feature: (_key: string, make: (s: Store) => HistoryTransfer) => (made ??= make(store as unknown as Store)),
    };
    const puts: Array<{ url: string; body: Uint8Array; headers: Record<string, string> }> = [];
    const http = {
        put: async (url: string, body: XMLHttpRequestBodyInit, o: { headers?: Record<string, string> } = {}) => {
            if (url.includes('refused')) throw new Error('403');
            puts.push({ url, body: body as Uint8Array, headers: o.headers ?? {} });
        },
        get: async (url: string) => {
            if (url.includes('missing')) throw new Error('404');
            return new Uint8Array([1, 2, 3]).buffer;
        },
    };
    const transfer = store.feature('history-transfer', (s) => new HistoryTransfer(s, http, presence));
    return { transport, store: store as unknown as Store, transfer, puts };
}

afterEach(() => {
    document.body.replaceChildren();
});

describe('HistoryTransfer, on the device that asks', () => {
    it('lists the devices, asks the one picked, shows the code and confirms', async () => {
        const { transport, transfer } = await world();
        transfer.open(ACCOUNT);
        expect(transfer.view).toMatchObject({ stage: 'pick', role: 'receiver', devices: null });
        transport.answer('historytransfer', 'devices', [{ jid: PEER, resource: 'laptop', name: 'another.im', form: 'pc', device: 0, label: '' }]);
        await flush();
        expect(transfer.view!.devices).toHaveLength(1);

        transfer.ask(PEER);
        expect(transport.calls('historytransfer', 'request')[0]![0]).toEqual({ acc: ACCOUNT, jid: PEER });
        expect(transfer.view!.stage).toBe('asking');
        transport.answer('historytransfer', 'request', 'S1');
        await flush();
        transport.event('historytransfer', 'Accepted', code('S1'));
        expect(transfer.view).toMatchObject({
            stage: 'compare',
            id: 'S1',
            device: 777,
            sas: [{ emoji: '🐶', name: 'Dog' }, ...SAS.slice(1).map((e, i) => ({ emoji: e, name: NAMES[i + 1] }))],
            sasIndex: [0, 1, 2, 3, 4, 5, 6],
        });

        transfer.confirm();
        expect(transport.calls('historytransfer', 'confirm')[0]![0]).toEqual({ acc: ACCOUNT, id: 'S1' });
        expect(transfer.view!.stage).toBe('working');
        transport.event('historytransfer', 'Progress', { acc: ACCOUNT, id: 'S1', role: 'receiver', phase: 'import', done: 3, total: 9 });
        expect(transfer.view).toMatchObject({ phase: 'import', done: 3, total: 9 });
        transport.event('historytransfer', 'Done', { acc: ACCOUNT, id: 'S1', role: 'receiver', count: 9, skipped: 2, chats: ['bob@another.im'] });
        expect(transfer.view).toMatchObject({ stage: 'done', count: 9, skipped: 2 });
        transfer.dismiss();
        expect(transfer.view).toBeNull();
    });

    it('takes the id from the code when it comes before the request is answered', async () => {
        const { transport, transfer } = await world();
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.event('historytransfer', 'Accepted', code('S2'));
        expect(transfer.view).toMatchObject({ stage: 'compare', id: 'S2' });
        transport.answer('historytransfer', 'request', 'S2');
        await flush();
        expect(transfer.view!.stage).toBe('compare');
    });

    it('shows a refused request and a failed transfer, and ignores another transfer', async () => {
        const { transport, transfer } = await world();
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.fail('historytransfer', 'request', 'A history transfer is already under way');
        await flush();
        expect(transfer.view).toMatchObject({ stage: 'failed', reason: 'A history transfer is already under way' });

        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.answer('historytransfer', 'request', 'S3');
        await flush();
        transport.event('historytransfer', 'Failed', { acc: ACCOUNT, id: 'other', role: 'receiver', reason: 'busy' });
        expect(transfer.view!.stage).toBe('asking');
        transport.event('historytransfer', 'Failed', { acc: ACCOUNT, id: 'S3', role: 'receiver', reason: 'busy' });
        expect(transfer.view).toMatchObject({ stage: 'failed', reason: 'busy' });
    });

    // review13 APP-10: Cancel before the request's id is back must still end the request at libtacky.
    it('cancels a request whose id comes after Cancel', async () => {
        const { transport, transfer } = await world();
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transfer.cancel();
        expect(transfer.view).toBeNull();
        expect(transport.calls('historytransfer', 'cancel')).toEqual([]);
        transport.answer('historytransfer', 'request', 'S7');
        await flush();
        expect(transport.calls('historytransfer', 'cancel')[0]![0]).toEqual({ acc: ACCOUNT, id: 'S7' });
        expect(transfer.view).toBeNull();
    });

    it('cancels a transfer under way and puts the picker away', async () => {
        const { transport, transfer } = await world();
        transfer.open(ACCOUNT);
        transfer.cancel();
        expect(transfer.view).toBeNull();
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.event('historytransfer', 'Accepted', code('S4'));
        transfer.cancel();
        expect(transport.calls('historytransfer', 'cancel')[0]![0]).toEqual({ acc: ACCOUNT, id: 'S4' });
        expect(transfer.view!.stage).toBe('compare');
    });
});

describe('HistoryTransfer, closed while it works', () => {
    it('only hides: nothing is cancelled, the sheet comes back on Import and with the end', async () => {
        const { transport, transfer } = await world();
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.event('historytransfer', 'Accepted', code('H1'));
        transfer.confirm();
        expect(transfer.view!.stage).toBe('working');
        transfer.hide();
        expect(transfer.view).toMatchObject({ stage: 'working', hidden: true });
        expect(transport.calls('historytransfer', 'cancel')).toHaveLength(0);
        transfer.open(ACCOUNT);
        expect(transfer.view).toMatchObject({ stage: 'working', hidden: false });
        transfer.hide();
        transport.event('historytransfer', 'Done', { acc: ACCOUNT, id: 'H1', role: 'receiver', count: 2, skipped: 0, chats: [] });
        expect(transfer.view).toMatchObject({ stage: 'done', hidden: false });
        expect(transport.calls('historytransfer', 'cancel')).toHaveLength(0);
    });

    it('does not hide before the transfer works', async () => {
        const { transport, transfer } = await world();
        transport.event('historytransfer', 'Requested', code('H2'));
        transfer.hide();
        expect(transfer.view).toMatchObject({ stage: 'compare', hidden: false });
    });
});

describe('HistoryTransfer, offered after a sign-in', () => {
    it('offers nothing while the account has no messages this device cannot read', async () => {
        const { transport, transfer } = await world();
        transfer.offer(ACCOUNT, 2, 1, 50);
        await new Promise((r) => setTimeout(r, 10));
        expect(transport.calls('historytransfer', 'devices')).toHaveLength(0);
        // A run of another account's does not count; one past the wait neither.
        transport.event('message', 'New', { acc: 'other@another.im', jid: 'bob@another.im', message: { unreadable: 'run' } });
        await new Promise((r) => setTimeout(r, 60));
        transport.event('message', 'New', { acc: ACCOUNT, jid: 'bob@another.im', message: { unreadable: 'run' } });
        await flush();
        expect(transport.calls('historytransfer', 'devices')).toHaveLength(0);
        expect(transfer.view).toBeNull();
    });

    it('asks once the catch-up brought a run of unreadable messages', async () => {
        const { transport, transfer } = await world();
        transfer.offer(ACCOUNT, 0, 1);
        transport.event('message', 'New', { acc: ACCOUNT, jid: 'bob@another.im', message: { body: 'hi' } });
        expect(transport.calls('historytransfer', 'devices')).toHaveLength(0);
        transport.event('message', 'New', { acc: ACCOUNT, jid: 'bob@another.im', message: { unreadable: 'run', content: { type: 'unreadable' } } });
        expect(transport.calls('historytransfer', 'devices')).toHaveLength(1);
        transport.answer('historytransfer', 'devices', [{ jid: PEER, resource: 'laptop', name: '', form: 'pc', device: 777, label: '' }]);
        await flush();
        expect(transfer.view).toMatchObject({ stage: 'pick', offered: true });
    });

    it('shows the picker once a device is there, asking again while there is none', async () => {
        const { transport, transfer } = await world();
        transport.event('message', 'New', { acc: ACCOUNT, jid: 'bob@another.im', message: { unreadable: 'run' } });
        transfer.offer(ACCOUNT, 2, 1);
        transport.answer('historytransfer', 'devices', []);
        await flush();
        expect(transfer.view).toBeNull();
        await new Promise((r) => setTimeout(r, 10));
        expect(transport.calls('historytransfer', 'devices')).toHaveLength(2);
        transport.answer('historytransfer', 'devices', [{ jid: PEER, resource: 'laptop', name: '', form: 'pc', device: 777, label: 'Old phone' }]);
        await flush();
        expect(transfer.view).toMatchObject({ stage: 'pick', offered: true, devices: [{ label: 'Old phone' }] });
        transfer.ask(PEER);
        expect(transfer.view).toMatchObject({ stage: 'asking', label: 'Old phone' });
    });

    it('gives up quietly with no device, and never covers what is on screen', async () => {
        const { transport, transfer } = await world();
        transport.event('message', 'Edited', { acc: ACCOUNT, jid: 'bob@another.im', message: { unreadable: 'run' } });
        transfer.offer(ACCOUNT, 1, 1);
        transport.answer('historytransfer', 'devices', []);
        await new Promise((r) => setTimeout(r, 10));
        transport.fail('historytransfer', 'devices', 'offline');
        await new Promise((r) => setTimeout(r, 10));
        expect(transport.calls('historytransfer', 'devices')).toHaveLength(2);
        expect(transfer.view).toBeNull();

        transfer.offer(ACCOUNT, 0, 1);
        transport.event('historytransfer', 'Requested', code('R9', { label: 'Tablet' }));
        transport.answer('historytransfer', 'devices', [{ jid: PEER, resource: 'laptop', name: '', form: 'pc', device: 0, label: '' }]);
        await flush();
        expect(transfer.view).toMatchObject({ stage: 'compare', role: 'sender', label: 'Tablet' });
    });
});

describe('HistoryTransfer, on the device that is asked', () => {
    it('shows the request with its code and confirms it', async () => {
        const { transport, transfer } = await world();
        transport.event('historytransfer', 'Requested', code('R1', { verified: true }));
        expect(transfer.view).toMatchObject({
            stage: 'compare',
            role: 'sender',
            id: 'R1',
            jid: PEER,
            verified: true,
            fingerprint: 'ab'.repeat(32),
            ownFingerprint: 'cd'.repeat(32),
        });
        transfer.confirm();
        await flush();
        expect(transport.calls('historytransfer', 'confirm')[0]![0]).toEqual({ acc: ACCOUNT, id: 'R1' });
        transport.event('historytransfer', 'Done', { acc: ACCOUNT, id: 'R1', role: 'sender', count: 4, skipped: 0, chats: [] });
        expect(transfer.view).toMatchObject({ stage: 'done', count: 4 });
    });

    it('asks who holds the device before it sends, and stays put when they back out', async () => {
        const asked: string[][] = [];
        let answer = false;
        const { transport, transfer } = await world(async (title, subtitle) => {
            asked.push([title, subtitle]);
            return answer;
        });
        transport.event('historytransfer', 'Requested', code('R5', { label: 'Work laptop' }));
        transfer.confirm();
        await flush();
        expect(asked).toEqual([['Send encrypted history?', 'To your device Work laptop']]);
        expect(transport.calls('historytransfer', 'confirm')).toHaveLength(0);
        expect(transfer.view!.stage).toBe('compare');
        answer = true;
        transfer.confirm();
        await flush();
        expect(transport.calls('historytransfer', 'confirm')).toHaveLength(1);
        expect(transfer.view!.stage).toBe('working');
    });

    it('a second "They match" while the prompt is up waits for that prompt', async () => {
        let release: (ok: boolean) => void = () => undefined;
        let asked = 0;
        const { transport, transfer } = await world(
            () =>
                new Promise<boolean>((r) => {
                    asked++;
                    release = r;
                }),
        );
        transport.event('historytransfer', 'Requested', code('R6'));
        transfer.confirm();
        transfer.confirm();
        expect(asked).toBe(1);
        release(true);
        await flush();
        expect(transport.calls('historytransfer', 'confirm')).toHaveLength(1);
        expect(transfer.view!.stage).toBe('working');
    });

    it('does not ask on the device that receives', async () => {
        const asked: string[] = [];
        const { transport, transfer } = await world(async (title) => {
            asked.push(title);
            return false;
        });
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.event('historytransfer', 'Accepted', code('S9'));
        transfer.confirm();
        expect(transport.calls('historytransfer', 'confirm')).toHaveLength(1);
        expect(asked).toEqual([]);
    });

    it('refuses a request while a transfer of its own is on screen', async () => {
        const { transport, transfer } = await world();
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.event('historytransfer', 'Requested', code('R2'));
        expect(transport.calls('historytransfer', 'cancel')[0]![0]).toEqual({ acc: ACCOUNT, id: 'R2' });
        expect(transfer.view).toMatchObject({ stage: 'asking', role: 'receiver' });
    });
});

describe('HistoryTransfer, where the page moves the parts', () => {
    it('PUTs a part it is handed to its slot and says so, or says why not', async () => {
        const { transport, puts } = await world();
        transport.event('historytransfer', 'Upload', { acc: ACCOUNT, id: 'S1', index: 2, url: 'https://up/put/a.bin', headers: { Authorization: 'tok' }, data: 'AQID' });
        await flush();
        expect(puts).toHaveLength(1);
        expect(puts[0]!.url).toBe('https://up/put/a.bin');
        expect([...puts[0]!.body]).toEqual([1, 2, 3]);
        expect(puts[0]!.headers).toEqual({ Authorization: 'tok', 'Content-Type': 'application/octet-stream' });
        expect(transport.calls('historytransfer', 'part_uploaded')[0]![0]).toEqual({ acc: ACCOUNT, id: 'S1', index: 2 });

        transport.event('historytransfer', 'Upload', { acc: ACCOUNT, id: 'S1', index: 3, url: 'https://up/refused', headers: {}, data: 'AQID' });
        await flush();
        expect(transport.calls('historytransfer', 'part_failed')[0]![0]).toEqual({ acc: ACCOUNT, id: 'S1', index: 3, reason: '403' });
    });

    it('fetches a part it is asked for and hands its bytes back, or says why not', async () => {
        const { transport } = await world();
        transport.event('historytransfer', 'Download', { acc: ACCOUNT, id: 'S1', index: 0, url: 'https://up/a.bin', max_bytes: 100 });
        await flush();
        expect(transport.calls('historytransfer', 'part_fetched')[0]![0]).toEqual({ acc: ACCOUNT, id: 'S1', index: 0, data: 'AQID' });
        transport.event('historytransfer', 'Download', { acc: ACCOUNT, id: 'S1', index: 1, url: 'https://up/missing', max_bytes: 100 });
        await flush();
        expect(transport.calls('historytransfer', 'part_failed')[0]![0]).toEqual({ acc: ACCOUNT, id: 'S1', index: 1, reason: '404' });
    });
});

describe('confirmPresence on Android', () => {
    it('answers yes, no and no lock, and a second prompt settles the first as backed out', async () => {
        const asked: string[] = [];
        const shell = { confirmPresence: (title: string) => asked.push(title) } as unknown as AndroidShell;
        const first = confirmPresence('one', '', shell);
        const second = confirmPresence('two', '', shell);
        expect(await first).toBe(false);
        androidCallbacks().__anotherPresence!('');
        expect(await second).toBe(true);
        const third = confirmPresence('three', '', shell);
        androidCallbacks().__anotherPresence!('no-lock');
        expect(await third).toBe(true);
        expect(asked).toEqual(['one', 'two', 'three']);
        expect(androidCallbacks().__anotherPresence).toBeUndefined();
        expect(await confirmPresence('x', '', null)).toBe(true);
    });
});

describe('transferFailure', () => {
    it('words every reason, and passes a sentence through', () => {
        for (const why of ['cancelled', 'expired', 'busy', 'unsupported', 'offline', 'unknown_device', 'key_changed', 'bad_commit', 'no_seal_key', 'upload', 'download', 'bad_ticket', 'bad_part', 'refused']) {
            expect(transferFailure(why)).not.toBe('The transfer failed.');
        }
        expect(transferFailure('import')).toBe('The transfer failed.');
        expect(transferFailure('This device has no OMEMO identity yet')).toBe('This device has no OMEMO identity yet');
    });
});

describe('the history transfer sheet', () => {
    async function sheet() {
        const w = await world();
        const el = document.createElement('aim-history-transfer') as AimHistoryTransfer;
        el.store = w.store;
        document.body.append(el);
        await el.updateComplete;
        const q = (sel: string) => el.shadowRoot!.querySelector<HTMLElement>(sel);
        const redraw = async () => {
            await flush();
            await el.updateComplete;
        };
        return { ...w, el, q, redraw };
    }

    it('draws nothing until there is a transfer, then the picker and its devices', async () => {
        const { transport, transfer, q, redraw } = await sheet();
        expect(q('aim-sheet')).toBeNull();
        transfer.open(ACCOUNT);
        await redraw();
        expect(q('aim-sheet')!.dataset.stage).toBe('pick');
        transport.answer('historytransfer', 'devices', []);
        await redraw();
        expect(q('.none')).not.toBeNull();
        q('.cancel')!.click();
        await redraw();
        expect(q('aim-sheet')).toBeNull();

        transfer.open(ACCOUNT);
        transport.answer('historytransfer', 'devices', [
            { jid: PEER, resource: 'laptop', name: 'another.im', form: 'pc', device: 0, label: '' },
            { jid: `${ACCOUNT}/phone`, resource: 'phone', name: '', form: 'phone', device: 0, label: '' },
            { jid: `${ACCOUNT}/x7`, resource: 'x7', name: 'another.im', form: 'pc', device: 777, label: 'Work laptop' },
        ]);
        await redraw();
        const rows = [...q('.devices')!.querySelectorAll<HTMLElement>('.device')];
        expect(rows.map((r) => r.textContent!.trim())).toEqual(['another.im · laptop', 'phone', 'Work laptop']);
        expect(q('.offer')).toBeNull();
        rows[2]!.click();
        await redraw();
        expect(q('aim-sheet')!.dataset.stage).toBe('asking');
        expect(q('.waiting')!.textContent).toContain('Work laptop');
    });

    // review13 APP-11: a code with no emoji (a backend that sent none) can be confirmed by nobody.
    it('offers no "They match" while there is no code to compare', async () => {
        const { transport, transfer, q, redraw } = await sheet();
        transport.event('historytransfer', 'Requested', code('R0', { sas: [], sas_emoji: [], sas_names: [] }));
        await redraw();
        expect(q('aim-sheet')!.dataset.stage).toBe('compare');
        expect((q('.match') as HTMLButtonElement).disabled).toBe(true);
        transfer.confirm();
        expect(transport.calls('historytransfer', 'confirm')).toEqual([]);
    });

    it('shows the seven emoji on both devices, and each answer does its part', async () => {
        const { transport, q, redraw, el } = await sheet();
        transport.event('historytransfer', 'Requested', code('R1'));
        await redraw();
        expect(q('aim-sheet')!.dataset.role).toBe('sender');
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Send encrypted history?');
        expect([...q('.emoji')!.querySelectorAll('.glyph')].map((g) => g.textContent)).toEqual(SAS);
        expect([...q('.emoji')!.querySelectorAll('.name')].map((g) => g.textContent)).toEqual(NAMES);
        // Both keys in hex under the emoji: this device's and the other's.
        expect((q('.own-key') as unknown as { value: string }).value).toBe('cd'.repeat(32));
        expect((q('.other-key') as unknown as { value: string }).value).toBe('ab'.repeat(32));
        q('.mismatch')!.click();
        expect(transport.calls('historytransfer', 'cancel')).toHaveLength(1);
        transport.event('historytransfer', 'Failed', { acc: ACCOUNT, id: 'R1', role: 'sender', reason: 'cancelled' });
        await redraw();
        expect(q('.why')!.textContent).toBe('The transfer was cancelled.');
        q('.finish')!.click();
        await redraw();
        expect(q('aim-sheet')).toBeNull();

        transport.event('historytransfer', 'Requested', code('R2'));
        await redraw();
        q('.match')!.click();
        await redraw();
        expect(q('.waiting')!.textContent).toBe('Waiting for the other device to confirm…');
        transport.event('historytransfer', 'Progress', { acc: ACCOUNT, id: 'R2', role: 'sender', phase: 'upload', done: 1, total: 2 });
        await redraw();
        expect(q('.waiting')!.textContent).toBe('Uploading…');
        expect(q('progress')!.getAttribute('max')).toBe('2');
        transport.event('historytransfer', 'Done', { acc: ACCOUNT, id: 'R2', role: 'sender', count: 1, skipped: 0, chats: [] });
        await redraw();
        expect(q('.summary')!.textContent!.trim()).toBe('1 message was sent to your other device.');
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('History sent');
        // Closing the sheet puts an ended transfer away.
        q('aim-sheet')!.dispatchEvent(new CustomEvent('close'));
        await redraw();
        expect(el.shadowRoot!.querySelector('aim-sheet')).toBeNull();
    });

    it('closed while the transfer works hides itself and cancels nothing', async () => {
        const { transport, transfer, q, redraw } = await sheet();
        transport.event('historytransfer', 'Requested', code('W1'));
        await redraw();
        q('.match')!.click();
        await redraw();
        q('aim-sheet')!.dispatchEvent(new CustomEvent('close'));
        await redraw();
        expect(q('aim-sheet')).toBeNull();
        expect(transport.calls('historytransfer', 'cancel')).toHaveLength(0);
        transport.event('historytransfer', 'Done', { acc: ACCOUNT, id: 'W1', role: 'sender', count: 3, skipped: 0, chats: [] });
        await redraw();
        expect(q('aim-sheet')!.dataset.stage).toBe('done');
        expect(transfer.view!.hidden).toBe(false);
    });

    it('words each phase on the device that asked, and counts what came', async () => {
        const { transport, transfer, q, redraw } = await sheet();
        transfer.open(ACCOUNT);
        transfer.ask(PEER);
        transport.event('historytransfer', 'Accepted', code('S1'));
        await redraw();
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Import encrypted history');
        q('.match')!.click();
        const said: string[] = [];
        for (const phase of ['export', 'download', 'import']) {
            transport.event('historytransfer', 'Progress', { acc: ACCOUNT, id: 'S1', role: 'receiver', phase, done: 0, total: 0 });
            await redraw();
            said.push(q('.waiting')!.textContent!);
        }
        expect(said).toEqual(['Collecting the messages…', 'Downloading…', 'Adding the messages to your chats…']);
        expect(q('progress')).toBeNull();
        transport.event('historytransfer', 'Done', { acc: ACCOUNT, id: 'S1', role: 'receiver', count: 12, skipped: 0, chats: [] });
        await redraw();
        expect(q('.summary')!.textContent!.trim()).toBe('12 messages were added to your chats.');
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('History imported');
    });
});
