// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ServerHistory, serverHistory } from '../src/state/server-history.js';
import { Store } from '../src/state/store.js';
import { sectionId } from '../src/views/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * "Keep history on the server" (XEP-0441 MAM preferences, app 0.7.9):
 * Settings, Privacy and security, Per-account settings, a switch for the
 * account picked (since 2026-11-29; one for every account before, which the
 * search still draws); off is the archive's default `never`, on `always`.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';

afterEach(() => {
    document.body.innerHTML = '';
});

/** The controller over a store with these accounts in these states. */
async function controller(conn: Record<string, string>) {
    const { transport, backend } = await fakeBackend();
    const toasts: string[] = [];
    const store = {
        state: { accounts: Object.keys(conn), connState: conn },
        backend,
        ui: { toast: (text: string) => toasts.push(text) },
    } as unknown as Store;
    return { transport, sh: new ServerHistory(store), toasts };
}

describe('the archive preferences', () => {
    it('asks each online account once, and covers those that answered', async () => {
        const { transport, sh } = await controller({ [ANN]: 'connected', [WORK]: 'connected', 'old@x.example': 'disconnected' });
        sh.ensure();
        sh.ensure();
        const asked = transport.calls('mam', 'prefs').map(([a]) => a.acc);
        expect(asked).toEqual([ANN, WORK]);
        // ANN's archive answers; WORK's server cannot be configured.
        transport.deliver(['result', transport.calls('mam', 'prefs')[0]![1]!, { default: 'roster', always: [], never: ['x@y.example'] }]);
        transport.deliver(['error', transport.calls('mam', 'prefs')[1]![1]!, 'feature-not-implemented']);
        await flush();
        expect(sh.accounts()).toEqual([ANN]);
        expect(sh.keeps()).toBe(true);
        sh.ensure();
        expect(transport.calls('mam', 'prefs')).toHaveLength(2);
    });

    it('off sets the default to never with the lists kept; on sets always', async () => {
        const { transport, sh } = await controller({ [ANN]: 'connected' });
        sh.ensure();
        transport.answer('mam', 'prefs', { default: 'roster', always: ['a@b.example'], never: ['x@y.example'] });
        await flush();
        const off = sh.setKeep(false);
        expect(sh.keeps()).toBe(false);
        expect(transport.calls('mam', 'set_prefs')[0]![0]).toEqual({ acc: ANN, default: 'never', always: ['a@b.example'], never: ['x@y.example'] });
        transport.answer('mam', 'set_prefs', { default: 'never', always: ['a@b.example'], never: ['x@y.example'] });
        await off;
        expect(sh.keeps()).toBe(false);
        const on = sh.setKeep(true);
        expect(transport.calls('mam', 'set_prefs')[1]![0]).toEqual({ acc: ANN, default: 'always', always: ['a@b.example'], never: ['x@y.example'] });
        transport.answer('mam', 'set_prefs', { default: 'always', always: ['a@b.example'], never: ['x@y.example'] });
        await on;
        expect(sh.keeps()).toBe(true);
    });

    it('a refusal puts the switch back and says why', async () => {
        const { transport, sh, toasts } = await controller({ [ANN]: 'connected' });
        sh.ensure();
        transport.answer('mam', 'prefs', { default: 'always', always: [], never: [] });
        await flush();
        const off = sh.setKeep(false);
        transport.fail('mam', 'set_prefs', 'not-allowed');
        await off;
        expect(sh.keeps()).toBe(true);
        expect(toasts[0]).toMatch(/^Could not change the server’s history/);
    });

    it('a libtacky without XEP-0441 covers nobody, so the row is not drawn', async () => {
        const { transport, sh } = await controller({ [ANN]: 'connected' });
        sh.ensure();
        transport.fail('mam', 'prefs', 'not implemented: mam prefs (XEP-0441; reserved in the API at 1.1.6)');
        await flush();
        expect(sh.accounts()).toEqual([]);
    });
});

describe("the row on Privacy and security's per-account page", () => {
    it("is the account's own switch, on once its archive answers, and turning it off sets never for that account", async () => {
        const transport = new MockTransport({ autoScript: false });
        const backend = new Backend(transport, { timeoutMs: 2000 });
        await backend.start();
        const store = new Store(backend);
        await store.begin();
        await vi.waitFor(() => expect(store.state.connState[ANN]).toBe('connected'), WAIT);
        const overlays = document.createElement('aim-overlays') as AimOverlays;
        overlays.store = store;
        document.body.replaceChildren(overlays);
        await overlays.updateComplete;
        store.ui.open('preferences');
        await overlays.updateComplete;
        const el = overlays.shadowRoot!.querySelector('aim-preferences') as HTMLElement & { updateComplete: Promise<unknown> };
        await el.updateComplete;
        const root = el.shadowRoot!;
        root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('privacy')}"]`)!.click();
        await el.updateComplete;
        // Not on Privacy and security, the app's: on the account's page under Accounts (2026-12-14).
        expect(root.querySelector('.server-history')).toBeNull();
        root.querySelector<HTMLButtonElement>(`.category[data-section="${sectionId('accounts')}"]`)!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            root.querySelector<HTMLButtonElement>(`.card.accounts .account-row[data-acc="${ANN}"]`)!.click();
            await el.updateComplete;
            expect(root.querySelector('.card.account-privacy')).not.toBeNull();
        }, WAIT);
        const sw = () => root.querySelector<HTMLButtonElement>('.account-privacy .switch.server-history');
        // Held off until the account's archive answers, then on.
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw()).toBeTruthy();
            expect(sw()!.disabled).toBe(false);
            expect(sw()!.getAttribute('aria-checked')).toBe('true');
        }, WAIT);
        expect(sw()!.closest('.row')!.textContent).toContain('Keep history on the server');
        const set = vi.spyOn(serverHistory(store), 'setKeepFor');
        sw()!.click();
        expect(set).toHaveBeenCalledWith(ANN, false);
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw()!.getAttribute('aria-checked')).toBe('false');
            expect(await backend.request('mam', 'prefs', { acc: ANN })).toMatchObject({ default: 'never' });
        }, WAIT);
        // The account's alone: no other account's archive was written.
        const others = store.state.accounts.filter((a) => a !== ANN && store.state.connState[a] === 'connected');
        for (const other of others) expect(await backend.request('mam', 'prefs', { acc: other })).not.toMatchObject({ default: 'never' });
        set.mockRestore();
        await backend.stop();
    });
});
