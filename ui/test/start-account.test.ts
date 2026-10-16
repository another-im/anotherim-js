// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Store } from '../src/state/store.js';
import { fakeBackend, flush } from './fake-transport.js';

/*
 * The app opens on the account that was in front when it last ran (the
 * user, 2026-10-16: "Can I switch default account then application starts?
 * For me it is always asx@another.im"): the main window keeps it, a window
 * beside it opened on another account does not, and one removed since falls
 * back to the first, as before.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';
const THIRD = 'ann@third.example';

/** A store begun (on `front`, as a window beside the main one is) over these accounts. */
async function begun(accounts: string[], front = '') {
    const { transport, backend } = await fakeBackend();
    const store = new Store(backend);
    const done = store.begin(front);
    transport.answer('storage', 'status', 'plaintext');
    await flush();
    for (const [, token] of transport.calls('setting', 'get')) transport.deliver(['result', token!, '']);
    await flush();
    transport.answer('audio', 'engine', 'native');
    await flush();
    transport.answer('account', 'list', accounts);
    await flush();
    for (const [, token] of transport.calls('chatlist', 'get')) transport.deliver(['result', token!, []]);
    for (const [, token] of transport.calls('roster', 'get')) transport.deliver(['result', token!, []]);
    await flush();
    transport.answer('calls', 'list', []);
    await done;
    return store;
}

afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
});

describe('the account a start opens on', () => {
    it('is the first, the first time', async () => {
        const store = await begun([ANN, WORK, THIRD]);
        expect(store.state.activeAccount).toBe(ANN);
    });

    it('is the one in front when the app last ran', async () => {
        const first = await begun([ANN, WORK, THIRD]);
        first.selectAccount(WORK);
        const next = await begun([ANN, WORK, THIRD]);
        expect(next.state.activeAccount).toBe(WORK);
    });

    it('is the first again when that one was removed since', async () => {
        const first = await begun([ANN, WORK, THIRD]);
        first.selectAccount(THIRD);
        const next = await begun([ANN, WORK]);
        expect(next.state.activeAccount).toBe(ANN);
        // And that is what is kept now.
        expect(localStorage.getItem('anotherim.front')).toBe(ANN);
    });

    it('is not changed by a window beside the main one, opened on another account', async () => {
        const main = await begun([ANN, WORK, THIRD]);
        main.selectAccount(WORK);
        const beside = await begun([ANN, WORK, THIRD], THIRD);
        expect(beside.state.activeAccount).toBe(THIRD);
        beside.selectAccount(ANN);
        const next = await begun([ANN, WORK, THIRD]);
        expect(next.state.activeAccount).toBe(WORK);
    });

    it('is the first where the storage cannot be read', async () => {
        const first = await begun([ANN, WORK]);
        first.selectAccount(WORK);
        vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
            throw new Error('blocked');
        });
        const next = await begun([ANN, WORK]);
        expect(next.state.activeAccount).toBe(ANN);
    });
});
