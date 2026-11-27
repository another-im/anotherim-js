// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { Backend } from '../src/protocol/backend.js';
import type { JsonValue, OutboundFrame } from '../src/protocol/frames.js';
import { Store } from '../src/state/store.js';
import { CallNotices, tauriCallNotices, useCallNotices, type CallNoticeShell } from '../src/state/call-notices.js';
import { ringingAtUs } from '../src/state/calls.js';
import { FakeTransport, flush } from './fake-transport.js';

/*
 * An incoming call's own desktop notice (state/call-notices.ts, linux-11):
 * up while a call rings at us, Answer and Decline in the page's words, gone
 * the moment it stops ringing however it stopped. The buttons are the
 * shell's (call_notice.rs), so the page only says which calls ring.
 */

const ACC = 'ann@example.test';
const PEER = 'pavel@example.test';

class BootTransport extends FakeTransport {
    override send(frame: OutboundFrame) {
        super.send(frame);
        const [module, method, , token] = frame as [string, string, Record<string, JsonValue>, number | undefined];
        if (token === undefined) return;
        const answers: Record<string, JsonValue> = {
            'storage.status': 'plaintext',
            'audio.engine': 'native',
            'account.list': [ACC],
            'audio.get_volume': 1,
            'chatlist.get': [{ jid: PEER, name: 'Pavel', source: 'roster', last_activity: 1, callable: true }],
        };
        const key = `${module}.${method}`;
        const value = key in answers ? answers[key]! : key.endsWith('.list') || key.endsWith('.get') ? [] : '';
        queueMicrotask(() => this.deliver(['result', token, value]));
    }
}

async function booted() {
    const transport = new BootTransport();
    const backend = new Backend(transport, { timeoutMs: 1000 });
    const store = new Store(backend);
    await backend.start();
    await store.begin();
    await flush();
    return { transport, store };
}

function recording() {
    const log: string[] = [];
    const shown: Array<Parameters<CallNoticeShell['show']>> = [];
    const shell: CallNoticeShell = {
        show(key, n) {
            log.push(`show ${key}`);
            shown.push([key, n]);
        },
        withdraw(key) {
            log.push(`withdraw ${key}`);
        },
    };
    return { shell, log, shown };
}

describe('the call notices', () => {
    it('ring only for a call ringing at us', () => {
        expect(ringingAtUs({ direction: 'incoming', state: 'ringing' })).toBe(true);
        expect(ringingAtUs({ direction: 'outgoing', state: 'ringing' })).toBe(false);
        expect(ringingAtUs({ direction: 'incoming', state: 'connecting' })).toBe(false);
        expect(ringingAtUs({ direction: 'incoming', state: 'ended' })).toBe(false);
    });

    it('go up once for a call ringing at us, in its words, and come down as it is answered', async () => {
        const { transport, store } = await booted();
        const r = recording();
        useCallNotices(store, r.shell);
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in', from: PEER, video: true });
        await flush();
        transport.event('calls', 'Warning', { acc: ACC, sid: 'in', text: 'x' });
        await flush();
        expect(r.log).toEqual(['show in']);
        expect(r.shown[0]).toEqual(['in', { title: 'Pavel', body: 'Incoming video call', answer: 'Answer', decline: 'Decline', icon: null }]);
        // Answered here (the notice's own Answer comes back as this).
        store.callAction('in', 'accept');
        await flush();
        expect(r.log).toEqual(['show in', 'withdraw in']);
        transport.event('calls', 'Active', { acc: ACC, sid: 'in' });
        await flush();
        expect(r.log).toHaveLength(2);
    });

    it('come down when the call ends elsewhere, and a call of ours never has one', async () => {
        const { transport, store } = await booted();
        const r = recording();
        useCallNotices(store, r.shell);
        // The same once more: one notice for the store.
        useCallNotices(store, r.shell);
        transport.event('calls', 'Outgoing', { acc: ACC, sid: 'out', to: PEER });
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'in', from: 'stranger@example.test' });
        await flush();
        expect(r.log).toEqual(['show in']);
        expect(r.shown[0]![1]).toMatchObject({ title: 'stranger@example.test', body: 'Incoming call' });
        // Answered on another device: the backend says it ended here.
        transport.event('calls', 'Ended', { acc: ACC, sid: 'in', reason: 'answered elsewhere' });
        await flush();
        expect(r.log).toEqual(['show in', 'withdraw in']);
        store.callAction('in', 'dismiss');
        await flush();
        expect(r.log).toHaveLength(2);
    });

    it('come down when a call is put away while still ringing, and show one found ringing at start', async () => {
        const { transport, store } = await booted();
        transport.event('calls', 'Incoming', { acc: ACC, sid: 'early', from: PEER });
        await flush();
        const r = recording();
        new CallNotices(store, r.shell);
        expect(r.log).toEqual(['show early']);
        store.callAction('early', 'reject');
        await flush();
        expect(r.log).toEqual(['show early', 'withdraw early']);
    });

    it("go to the desktop shell's two commands", async () => {
        const calls: Array<[string, unknown]> = [];
        mockIPC((cmd, args) => {
            calls.push([cmd, args]);
            if (cmd === 'notify_call_withdraw') throw new Error('refused');
            return true;
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            tauriCallNotices.show('k', { title: 'Pavel', body: 'Incoming call', answer: 'Answer', decline: 'Decline', icon: null });
            await vi.waitFor(() => expect(calls).toHaveLength(1), { timeout: 5000 });
            tauriCallNotices.withdraw('k');
            await vi.waitFor(() => expect(calls).toHaveLength(2), { timeout: 5000 });
            expect(calls).toEqual([
                ['notify_call', { key: 'k', title: 'Pavel', body: 'Incoming call', answer: 'Answer', decline: 'Decline', icon: null }],
                ['notify_call_withdraw', { key: 'k' }],
            ]);
            await vi.waitFor(() => expect(warn).toHaveBeenCalled(), { timeout: 5000 });
        } finally {
            warn.mockRestore();
            clearMocks();
        }
    });
});
