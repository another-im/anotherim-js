// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { fakeAndroidShell } from './android-shell-fake.js';
import { shellAccountNameSync } from '../src/state/shell-account-names.js';
import { seededStore } from './seeded-store.js';
import { flush } from './fake-transport.js';

/*
 * Each account's name told to the Android shell (AccountNames.kt), so a
 * push that names no chat says "New message (Ann)", not the account's JID,
 * which Android took for an e-mail address (issue #282).
 */
const ANN = 'ann@another.im';
const WORK = 'ann@work.example';

describe("the accounts' names told to the shell", () => {
    it('are the name the app shows for each account, empty for none, sent again only when one changes', async () => {
        const sent: [string, string][] = [];
        const shell = fakeAndroidShell({ accountName: (acc: string, name: string) => void sent.push([acc, name]) });
        const { store, transport } = await seededStore({ [ANN]: [], [WORK]: [] });
        shellAccountNameSync(store, shell);
        await flush();
        for (const [args, token] of transport.calls('nick', 'get')) {
            transport.deliver(['result', token!, (args.acc === ANN ? 'Ann' : '') as never]);
        }
        await flush();
        for (const [, token] of transport.calls('vcard', 'fetch')) transport.deliver(['result', token!, { fn: '', nickname: '' } as never]);
        await flush();
        const last = () => Object.fromEntries(sent);
        expect(last()).toEqual({ [ANN]: 'Ann', [WORK]: '' });
        const n = sent.length;
        store.ui.toast('x', 1);
        await flush();
        expect(sent).toHaveLength(n);
        // The nick changed elsewhere: told again.
        transport.event('nick', 'Changed', { acc: ANN, jid: ANN });
        await flush();
        transport.answer('nick', 'get', 'Ann Lee');
        await flush();
        expect(sent.at(-1)).toEqual([ANN, 'Ann Lee']);
    });

    it("says a removed account is gone, so the shell forgets its chats' addresses", async () => {
        const gone: string[] = [];
        const shell = fakeAndroidShell({ accountName: () => undefined, accountGone: (acc: string) => void gone.push(acc) });
        const { store, transport } = await seededStore({ [ANN]: [], [WORK]: [] });
        shellAccountNameSync(store, shell);
        await flush();
        expect(gone).toEqual([]);
        transport.event('account', 'Removed', { acc: WORK });
        await flush();
        // The attachment policy is read again first.
        transport.answerSettings();
        await flush();
        transport.answer('account', 'list', [ANN]);
        await flush();
        expect(gone).toEqual([WORK]);
    });

    it('is nothing on a shell without the call', async () => {
        const { store } = await seededStore({ [ANN]: [] });
        expect(shellAccountNameSync(store, fakeAndroidShell())).toBeNull();
        expect(shellAccountNameSync(store, null)).toBeNull();
    });
});
