// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Backend } from '../src/protocol/backend.js';
import { MockTransport } from '../src/protocol/mock/mock-transport.js';
import { ICE_RELAY_ONLY, RelayAvailability, hasTurn, relayOnly } from '../src/state/relay-only.js';
import { Store } from '../src/state/store.js';
import { sectionId } from '../src/views/preferences.js';
import '../src/views/overlays.js';
import type { AimOverlays } from '../src/views/overlays.js';
import { fakeBackend, flush } from './fake-transport.js';
import { WAIT } from './timing.js';

/*
 * "Hide my IP address from contacts" (libtacky 1.2.13's `ice_relay_only`),
 * Settings, Privacy: calls and direct files only through the server's TURN
 * relay. Whether each online server has one is asked of `extdisco fetch`.
 */

const ANN = 'ann@another.im';
const WORK = 'ann@work.example';

afterEach(() => {
    document.body.innerHTML = '';
});

async function controller(conn: Record<string, string>) {
    const { transport, backend } = await fakeBackend();
    const store = { state: { accounts: Object.keys(conn), connState: conn }, backend } as unknown as Store;
    return { transport, relay: new RelayAvailability(store) };
}

describe('the relay a server offers', () => {
    it('reads a TURN service out of the URL list, as a string or a list', () => {
        expect(hasTurn('stun:s.example:3478 turn:u:p@t.example:3478?transport=udp')).toBe(true);
        expect(hasTurn(['stun:s.example:3478', 'turns:u:p@t.example:5349'])).toBe(true);
        expect(hasTurn('{turn:u:p@t.example:3478}')).toBe(true);
        expect(hasTurn('stun:s.example:3478')).toBe(false);
        expect(hasTurn('')).toBe(false);
        expect(hasTurn(null)).toBe(false);
    });

    it('asks each online account once, and says whether all, some or none have one', async () => {
        const { transport, relay } = await controller({ [ANN]: 'connected', [WORK]: 'connected', 'old@x.example': 'disconnected' });
        relay.ensure();
        relay.ensure();
        expect(transport.calls('extdisco', 'fetch').map(([a]) => a.acc)).toEqual([ANN, WORK]);
        expect(relay.cover()).toBe('unknown');
        transport.deliver(['result', transport.calls('extdisco', 'fetch')[0]![1]!, 'turn:u:p@turn.another.im:3478']);
        transport.deliver(['error', transport.calls('extdisco', 'fetch')[1]![1]!, 'timeout']);
        await flush();
        expect(relay.cover()).toBe('some');
        relay.ensure();
        expect(transport.calls('extdisco', 'fetch')).toHaveLength(2);
    });

    it('none when no online server lists a relay', async () => {
        const { transport, relay } = await controller({ [ANN]: 'connected' });
        relay.ensure();
        transport.answer('extdisco', 'fetch', 'stun:stun.another.im:3478');
        await flush();
        expect(relay.cover()).toBe('none');
    });

    it('the setting is off unless 1', () => {
        const at = (v: string) => ({ get: (_k: string, d = '') => v || d });
        expect(relayOnly(at(''))).toBe(false);
        expect(relayOnly(at('0'))).toBe(false);
        expect(relayOnly(at('1'))).toBe(true);
    });
});

async function privacy() {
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
    return { store, el, sw: () => root.querySelector<HTMLButtonElement>('.privacy .switch.ice-relay-only') };
}

describe('the row in Privacy', () => {
    it('is off by default, says calls go through the server once a relay is known, and turning it on sets ice_relay_only', async () => {
        const { store, el, sw } = await privacy();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw()!.closest('.row')!.textContent).toContain('Calls and direct files go through your server; the other side does not see your IP address');
        }, WAIT);
        expect(sw()!.closest('.row')!.textContent).toContain('Hide my IP address from contacts');
        expect(sw()!.getAttribute('aria-checked')).toBe('false');
        expect(sw()!.disabled).toBe(false);
        sw()!.click();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(store.settings.get(ICE_RELAY_ONLY)).toBe('1');
            expect(sw()!.getAttribute('aria-checked')).toBe('true');
        }, WAIT);
    });

    it('cannot be turned on where no online server has a relay, and says so', async () => {
        vi.spyOn(RelayAvailability.prototype, 'cover').mockReturnValue('none');
        const { el, sw } = await privacy();
        await vi.waitFor(async () => {
            await el.updateComplete;
            expect(sw()!.closest('.row')!.textContent).toContain('Your server has no relay for calls.');
        }, WAIT);
        expect(sw()!.disabled).toBe(true);
        vi.restoreAllMocks();
    });
});
