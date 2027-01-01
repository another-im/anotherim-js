// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { mockRig, type MockRig } from './mock-cov-helpers.js';
import { ACCOUNT } from '../src/protocol/mock/fixtures.js';
import { ROW_SETS } from '../src/protocol/mock/row-states.js';
import { mockDesktopKeyShell } from '../src/state/desktop-key.js';
import { stateText } from '../src/state/accounts.js';
import { routeKind, routeOf } from '../src/state/route.js';
import { failReasonText, tooLargeText } from '../src/views/message-row.js';
import type { Message } from '../src/protocol/model.js';

/*
 * The states the mock-coverage scenes put the mock in (crawler
 * scenes.json in ui-map): rows of every kind (mock/row-states.ts), an
 * account held in a connection phase (mock.connPhase), the events that
 * only toast (mock/notices.ts), the keyrings that never or slowly answer.
 */

const acc = ACCOUNT;
let rig: MockRig;
afterEach(async () => {
    await rig?.stop();
});

function rows(jid: string): Message[] {
    return rig.seen('message', 'New').filter((a) => a.jid === jid).map((a) => a.message as unknown as Message);
}

describe('rows in every state', () => {
    it('puts each set in its chat, a minute apart, oldest first', async () => {
        rig = await mockRig();
        for (const set of ROW_SETS) expect(await rig.call<number>('mock', 'rowStates', { acc, set })).toBeGreaterThan(0);
        const pavel = rows('pavel@another.im');
        expect(pavel.length).toBeGreaterThan(40);
        expect(rows('tacky@conference.another.im').length).toBeGreaterThan(10);
        expect(await rig.refused('mock', 'rowStates', { acc, set: 'nonsense' })).toContain('no set nonsense');
    });

    it('fails our sends with every reason the row words apart', async () => {
        rig = await mockRig();
        await rig.call('mock', 'rowStates', { acc, set: 'failed' });
        const failed = rows('pavel@another.im').filter((m) => m.server_status === 'failed');
        const words = failed.map((m) => (m.error ? tooLargeText(m.error) || m.error : failReasonText(m.fail_reason)));
        for (const w of ['Could not deliver', 'Could not encrypt', 'Declined by the contact', 'Upload failed', 'the chat is not encrypted: nothing was sent', 'Too large for the gateway', 'Too large for your server']) expect(words).toContain(w);
        expect(words.some((w) => /^Too large: .+, the server allows .+$/.test(w))).toBe(true);
        expect(words.some((w) => /^Too large: the server allows .+$/.test(w))).toBe(true);
    });

    it('lets a set go into another chat', async () => {
        rig = await mockRig();
        await rig.call('mock', 'rowStates', { acc, set: 'service', jid: 'mari@another.im' });
        expect(rows('mari@another.im').some((m) => m.content?.type === 'service')).toBe(true);
    });
});

describe('a connection held in one phase', () => {
    it('adds the account with its route and leaves it in the phase, which a pull says again', async () => {
        rig = await mockRig();
        await rig.call('mock', 'connPhase', { acc: 'tor@another.im', state: 'authenticating', route: 'tor' });
        expect(rig.seen('account', 'Added').at(-1)).toEqual({ acc: 'tor@another.im' });
        expect(rig.seen('conn', 'State').at(-1)).toEqual({ acc: 'tor@another.im', state: 'authenticating' });
        const row = await rig.call<Record<string, unknown>>('account', 'get', { acc: 'tor@another.im' });
        const route = routeKind(routeOf(row as never));
        expect(stateText('authenticating', true, true, route)).toBe('signing in via Tor…');
        await rig.after(2000);
        await rig.call('conn', 'pull', { acc: 'tor@another.im', event: 'State' });
        expect(rig.seen('conn', 'State').at(-1)).toEqual({ acc: 'tor@another.im', state: 'authenticating' });
    });

    it('tells a failed connection with its words', async () => {
        rig = await mockRig();
        await rig.call('mock', 'connPhase', { acc, state: 'conn-error', route: 'proxy' });
        expect(rig.seen('conn', 'ConnError').at(-1)).toMatchObject({ acc });
        const row = await rig.call<Record<string, unknown>>('account', 'get', { acc });
        expect(row.proxy).toMatch(/^socks5:\/\//);
    });
});

describe('events that only toast', () => {
    it("tells a voice channel's warning, a moderator's mute, a bounced invitation, a secret chat's error", async () => {
        rig = await mockRig();
        await rig.call('mock', 'voiceWarning', { acc, code: 'channel-full' });
        expect(rig.seen('groupcall', 'Warning').at(-1)).toMatchObject({ kind: 'muxvoice', code: 'channel-full', jid: 'another.voice@mux.another.im' });
        await rig.call('mock', 'voiceServerMute', { acc, on: 1 });
        expect(rig.seen('groupcall', 'State').at(-1)).toMatchObject({ phase: 'live', voice: { server_mute: true } });
        await rig.call('mock', 'inviteFailed', { acc, error: 'item-not-found' });
        expect(rig.seen('muc', 'InviteFailed').at(-1)).toMatchObject({ jid: 'tacky@conference.another.im', to: 'pavel@another.im', error: 'item-not-found', text: '' });
        await rig.call('mock', 'mtprotoError', { acc, text: 'gone' });
        expect(rig.seen('mtproto', 'Error').at(-1)).toMatchObject({ text: 'gone' });
    });

    it('cancels the last SAS verification with a code, and refuses with none held', async () => {
        rig = await mockRig();
        expect(await rig.refused('mock', 'matrixSasCancel', { acc })).toContain('no SAS verification');
        await rig.call('mock', 'matrixRequest', { acc });
        const txn = rig.seen('matrix', 'Sas').at(-1)!.txn;
        await rig.call('mock', 'matrixSasCancel', { acc, code: 'm.key_mismatch' });
        expect(rig.seen('matrix', 'Sas').at(-1)).toMatchObject({ txn, stage: 'cancelled', reason: 'm.key_mismatch' });
    });
});

describe('keyrings that do not answer', () => {
    it('refuses as the shell does when no keyring answers, and keeps a slow one waiting', async () => {
        const silent = await mockDesktopKeyShell('noanswer').load();
        await expect(silent('device_key_read')).rejects.toThrow('keyring-no-answer');
        expect(await silent('device_key_probe')).toBe(true);
        rig = await mockRig();
        const slow = await mockDesktopKeyShell('slow').load();
        let read: unknown = 'pending';
        void slow('device_key_create').then((k) => (read = k));
        await rig.after(2000);
        expect(read).toBe('pending');
        await rig.after(600);
        expect(typeof read).toBe('string');
    });
});
