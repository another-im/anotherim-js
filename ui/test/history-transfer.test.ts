// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import type { JsonValue } from '../src/protocol/frames.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { HistoryTransfer, transferFailure } from '../src/state/history-transfer.js';
import type { Store } from '../src/state/store.js';
import '../src/views/history-transfer.js';
import type { AimHistoryTransfer } from '../src/views/history-transfer.js';
import { fakeBackend, flush } from './fake-transport.js';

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
    verified: false,
    sas: SAS,
    sas_names: NAMES,
    ...extra,
});

async function world() {
    const { transport, backend } = await fakeBackend();
    let made: HistoryTransfer | undefined;
    const store = {
        backend,
        feature: (_key: string, make: (s: Store) => HistoryTransfer) => (made ??= make(store as unknown as Store)),
    };
    const transfer = store.feature('history-transfer', (s) => new HistoryTransfer(s));
    return { transport, store: store as unknown as Store, transfer };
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
        expect(transfer.view).toMatchObject({ stage: 'compare', id: 'S1', device: 777, sas: [{ emoji: '🐶', name: 'Dog' }, ...SAS.slice(1).map((e, i) => ({ emoji: e, name: NAMES[i + 1] }))] });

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

describe('HistoryTransfer, offered after a sign-in', () => {
    it('shows the picker once a device is there, asking again while there is none', async () => {
        const { transport, transfer } = await world();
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
        expect(transfer.view).toMatchObject({ stage: 'compare', role: 'sender', id: 'R1', jid: PEER, verified: true });
        transfer.confirm();
        expect(transport.calls('historytransfer', 'confirm')[0]![0]).toEqual({ acc: ACCOUNT, id: 'R1' });
        transport.event('historytransfer', 'Done', { acc: ACCOUNT, id: 'R1', role: 'sender', count: 4, skipped: 0, chats: [] });
        expect(transfer.view).toMatchObject({ stage: 'done', count: 4 });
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

describe('transferFailure', () => {
    it('words every reason, and passes a sentence through', () => {
        for (const why of ['cancelled', 'expired', 'busy', 'unsupported', 'offline', 'unknown_device', 'key_changed', 'no_seal_key', 'upload', 'download', 'bad_ticket', 'bad_part', 'refused']) {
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

    it('shows the seven emoji on both devices, and each answer does its part', async () => {
        const { transport, q, redraw, el } = await sheet();
        transport.event('historytransfer', 'Requested', code('R1'));
        await redraw();
        expect(q('aim-sheet')!.dataset.role).toBe('sender');
        expect(q('aim-sheet')!.getAttribute('heading')).toBe('Send encrypted history?');
        expect([...q('.emoji')!.querySelectorAll('.glyph')].map((g) => g.textContent)).toEqual(SAS);
        expect([...q('.emoji')!.querySelectorAll('.name')].map((g) => g.textContent)).toEqual(NAMES);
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
